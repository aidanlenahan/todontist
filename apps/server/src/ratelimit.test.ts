import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { createToken } from './db/tokens.js';
import { RateLimiter, type Limits } from './ratelimit.js';

describe('RateLimiter', () => {
  it('allows a burst, then refills over time', () => {
    let t = 0;
    const r = new RateLimiter(3, 60, () => t);
    expect([r.take('a'), r.take('a'), r.take('a')]).toEqual([0, 0, 0]);
    expect(r.take('a')).toBe(1);
    expect(r.take('b')).toBe(0);
    t += 1000;
    expect(r.take('a')).toBe(0);
    expect(r.take('a')).toBe(1);
  });
});

function setup(mode: 'dev' | 'access' = 'dev') {
  let t = 0;
  const limits: Limits = {
    failures: new RateLimiter(3, 1, () => t),
    public: new RateLimiter(2, 1, () => t),
    scripts: new RateLimiter(2, 1, () => t),
  };
  const app = createApp(
    loadConfig({
      AUTH_MODE: mode,
      DATA_DIR: '/tmp',
      STATIC_DIR: '/nonexistent',
      ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
      ACCESS_ALLOWED_EMAILS: 'me@example.com',
    }),
    { db: openDatabase(':memory:'), limits },
  );
  return { app, advance: (ms: number) => (t += ms) };
}

describe('rate limits', () => {
  it('limits API tokens per token, but never your own session', async () => {
    const { app } = setup();
    const owner = (app.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    const { token } = createToken(app.db, owner, 'script');
    const auth = { headers: { authorization: `Bearer ${token}` } };
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await app.request('/api/v1/labels', auth)).status);
    expect(codes).toEqual([200, 200, 429]);
    const r = await app.request('/api/v1/labels', auth);
    expect(r.headers.get('retry-after')).toBe('60');
    for (let i = 0; i < 5; i++) expect((await app.request('/api/v1/labels')).status).toBe(200);
  });

  it('limits public calendar feeds per IP', async () => {
    const { app } = setup();
    const ip = { headers: { 'cf-connecting-ip': '1.2.3.4' } };
    const codes = [];
    for (let i = 0; i < 3; i++)
      codes.push((await app.request('/ical/aaaaaaaaaaaaaaaaaaaaaaaa.ics', ip)).status);
    expect(codes).toEqual([404, 404, 429]);
    expect(
      (
        await app.request('/ical/aaaaaaaaaaaaaaaaaaaaaaaa.ics', {
          headers: { 'cf-connecting-ip': '5.6.7.8' },
        })
      ).status,
    ).toBe(404);
  });

  it('blocks an IP after repeated failed sign-ins, then lets it back', async () => {
    const { app, advance } = setup('access');
    const bad = { headers: { 'cf-connecting-ip': '9.9.9.9', authorization: 'Bearer tdt_nope' } };
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await app.request('/api/v1/labels', bad)).status);
    expect(codes).toEqual([401, 401, 401, 429]);
    expect((await app.request('/healthz', bad)).status).toBe(200);
    // A browser on the same IP (no script credentials) isn't blocked.
    const browser = { headers: { 'cf-connecting-ip': '9.9.9.9' } };
    expect((await app.request('/api/v1/labels', browser)).status).toBe(401);
    advance(60_000);
    expect((await app.request('/api/v1/labels', bad)).status).toBe(401);
  });
});
