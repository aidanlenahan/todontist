import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';

/**
 * Cloudflare Access sits in front of the app and injects a signed JWT on every request
 * (`Cf-Access-Jwt-Assertion` header, also the `CF_Authorization` cookie). We verify it here too,
 * so the app stays closed even if the origin is ever reached without going through Access.
 * https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */

export type Identity =
  | { kind: 'user'; email: string }
  | { kind: 'service'; clientId: string }
  | { kind: 'dev'; email: string }
  | { kind: 'token'; tokenId: string };

export type AccessEnv = { Variables: { identity: Identity } };

export interface AccessOptions {
  mode: 'access' | 'dev';
  teamDomain: string;
  aud: string;
  allowedEmails: string[];
  allowedServiceTokens: string[];
  /** Override the key set (tests). Defaults to the team's public certs endpoint. */
  jwks?: JWTVerifyGetKey;
  /** Paths that skip verification entirely (exact match). */
  publicPaths?: string[];
  /**
   * When set, only these path prefixes need a sign-in ("/app" covers "/app" and "/app/…");
   * everything else is public (the marketing site). publicPaths still exempts paths inside them.
   */
  protectedPrefixes?: string[];
  /** Personal API tokens (Authorization: Bearer tdt_…): returns the token id when valid. */
  verifyApiToken?: (token: string) => string | null;
}

export function accessMiddleware(opts: AccessOptions) {
  const publicPaths = new Set(opts.publicPaths ?? []);
  const prefixes = [...publicPaths].filter((p) => p.endsWith('/'));
  const allowedEmails = new Set(opts.allowedEmails.map((e) => e.toLowerCase()));
  const allowedServiceTokens = new Set(opts.allowedServiceTokens);
  const issuer = `https://${opts.teamDomain}`;
  const jwks =
    opts.mode === 'access'
      ? (opts.jwks ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)))
      : undefined;

  return createMiddleware<AccessEnv>(async (c, next) => {
    // Entries ending in "/" are prefixes (e.g. "/ical/": feeds check their own secret).
    if (publicPaths.has(c.req.path) || prefixes.some((p) => c.req.path.startsWith(p))) return next();
    const guarded = opts.protectedPrefixes;
    if (
      guarded &&
      !guarded.some((p) => c.req.path === p || c.req.path.startsWith(p.endsWith('/') ? p : `${p}/`))
    )
      return next();

    // A personal API token, for scripts. (Cloudflare Access still has to let the request through:
    // use an Access service token alongside it, or a bypass rule for /api/v1.)
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    if (bearer && opts.verifyApiToken) {
      const tokenId = opts.verifyApiToken(bearer);
      if (!tokenId) return c.json({ error: 'invalid_token' }, 401);
      c.set('identity', { kind: 'token', tokenId });
      return next();
    }

    if (opts.mode === 'dev' || !jwks) {
      c.set('identity', { kind: 'dev', email: 'dev@localhost' });
      return next();
    }

    const token = c.req.header('cf-access-jwt-assertion') ?? getCookie(c, 'CF_Authorization');
    if (!token) return c.json({ error: 'unauthenticated' }, 401);

    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, { issuer, audience: opts.aud }));
    } catch {
      return c.json({ error: 'invalid_token' }, 401);
    }

    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
    if (email) {
      if (!allowedEmails.has(email)) return c.json({ error: 'forbidden' }, 403);
      c.set('identity', { kind: 'user', email });
      return next();
    }

    // Service tokens carry the client ID in common_name and no email.
    const clientId = typeof payload.common_name === 'string' ? payload.common_name : undefined;
    if (clientId && allowedServiceTokens.has(clientId)) {
      c.set('identity', { kind: 'service', clientId });
      return next();
    }

    return c.json({ error: 'forbidden' }, 403);
  });
}
