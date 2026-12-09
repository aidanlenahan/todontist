/**
 * In-memory token-bucket rate limits (one process, one owner: no need for Redis). Your own
 * signed-in sessions are never limited; scripts, the public feed/email endpoints and failed
 * sign-ins are.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { AccessEnv } from './access.js';

interface Bucket {
  tokens: number;
  at: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  /** `capacity` requests at once, refilled at `perMinute` per minute. */
  constructor(
    readonly capacity: number,
    readonly perMinute: number,
    private now: () => number = Date.now,
  ) {}

  private refill(key: string): Bucket {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= 10_000) this.prune(t);
      b = { tokens: this.capacity, at: t };
      this.buckets.set(key, b);
    } else {
      b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 60_000) * this.perMinute);
      b.at = t;
    }
    return b;
  }

  /** Seconds until one more request is allowed (0 = allowed now). Doesn't use anything up. */
  wait(key: string): number {
    const b = this.refill(key);
    return b.tokens >= 1 ? 0 : Math.ceil(((1 - b.tokens) / this.perMinute) * 60);
  }

  /** Uses one; returns the seconds to wait if there was none left (0 = allowed). */
  take(key: string): number {
    const w = this.wait(key);
    if (w === 0) this.buckets.get(key)!.tokens -= 1;
    return w;
  }

  /** Drops buckets that are full again (they'd behave exactly like new ones). */
  private prune(t: number): void {
    for (const [k, b] of this.buckets)
      if (b.tokens + ((t - b.at) / 60_000) * this.perMinute >= this.capacity) this.buckets.delete(k);
  }
}

/** The visitor's address: Cloudflare sets CF-Connecting-IP; fall back for local use. */
export function clientIp(c: Context): string {
  return (
    c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'
  );
}

function tooMany(c: Context, seconds: number) {
  c.header('Retry-After', String(seconds));
  return c.json({ error: 'Too many requests, slow down' }, 429);
}

export interface Limits {
  /** Failed sign-ins (401/403) per IP. */
  failures: RateLimiter;
  /** Public endpoints (calendar feeds, inbound email) per IP. */
  public: RateLimiter;
  /** API tokens and Access service tokens, per token. */
  scripts: RateLimiter;
}

export function defaultLimits(now?: () => number): Limits {
  return {
    failures: new RateLimiter(20, 10, now),
    public: new RateLimiter(60, 60, now),
    scripts: new RateLimiter(120, 300, now),
  };
}

/**
 * Runs before sign-in: an IP that keeps presenting bad script credentials (API token, Access
 * service token) gets blocked for a while. Browser requests aren't counted or blocked, so an
 * expired session (or someone else on your network) can't lock you out.
 */
export function failureLimit(limits: Limits): MiddlewareHandler {
  return async (c, next) => {
    if (!c.req.header('authorization') && !c.req.header('cf-access-client-id')) return next();
    const ip = clientIp(c);
    const wait = limits.failures.wait(ip);
    if (wait) return tooMany(c, wait);
    await next();
    if (c.res.status === 401 || c.res.status === 403) limits.failures.take(ip);
  };
}

/** Runs after sign-in: limits public paths by IP and scripts by token. */
export function requestLimit(limits: Limits, publicPaths: string[]): MiddlewareHandler<AccessEnv> {
  return async (c, next) => {
    const p = c.req.path;
    if (publicPaths.some((x) => (x.endsWith('/') ? p.startsWith(x) : p === x))) {
      const wait = limits.public.take(`${clientIp(c)} ${p.startsWith('/ical/') ? 'ical' : p}`);
      if (wait) return tooMany(c, wait);
      return next();
    }
    const id = c.get('identity');
    if (id?.kind === 'token' || id?.kind === 'service') {
      const wait = limits.scripts.take(id.kind === 'token' ? `t:${id.tokenId}` : `s:${id.clientId}`);
      if (wait) return tooMany(c, wait);
    }
    return next();
  };
}
