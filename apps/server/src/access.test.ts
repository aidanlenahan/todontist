import { beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload, type KeyLike } from 'jose';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';

const TEAM = 'example.cloudflareaccess.com';
const AUD = 'test-aud-tag';

let privateKey: KeyLike;
let otherKey: KeyLike;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

function sign(
  payload: JWTPayload,
  opts: { key?: KeyLike; aud?: string; iss?: string; exp?: string | number } = {},
) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? `https://${TEAM}`)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.key ?? privateKey);
}

function app(dirs: { STATIC_DIR?: string; SITE_DIR?: string } = {}) {
  const config = loadConfig({
    AUTH_MODE: 'access',
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ACCESS_ALLOWED_EMAILS: 'Me@Example.com',
    ACCESS_ALLOWED_SERVICE_TOKENS: 'svc-client-id.access',
    STATIC_DIR: '/nonexistent',
    SITE_DIR: '/nonexistent',
    DATA_DIR: mkdtempSync(path.join(tmpdir(), 'todontist-test-')),
    ...dirs,
  });
  return createApp(config, { access: { jwks }, db: openDatabase(':memory:') });
}

const me = (token?: string) =>
  app().request('/api/v1/me', { headers: token ? { 'cf-access-jwt-assertion': token } : {} });

describe('Cloudflare Access verification', () => {
  it('lets /healthz through without a token', async () => {
    const res = await app().request('/healthz');
    expect(res.status).toBe(200);
  });

  it('rejects requests without a token', async () => {
    expect((await me()).status).toBe(401);
  });

  it('accepts a valid token for an allowed email (case-insensitive)', async () => {
    const res = await me(await sign({ email: 'me@example.com' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ identity: { kind: 'user', email: 'me@example.com' } });
  });

  it('accepts the token from the CF_Authorization cookie', async () => {
    const token = await sign({ email: 'me@example.com' });
    const res = await app().request('/api/v1/me', { headers: { cookie: `CF_Authorization=${token}` } });
    expect(res.status).toBe(200);
  });

  it('forbids other emails', async () => {
    expect((await me(await sign({ email: 'someone@else.com' }))).status).toBe(403);
  });

  it('rejects wrong audience, wrong issuer, wrong key and expired tokens', async () => {
    expect((await me(await sign({ email: 'me@example.com' }, { aud: 'other' }))).status).toBe(401);
    expect((await me(await sign({ email: 'me@example.com' }, { iss: 'https://evil.example' }))).status).toBe(
      401,
    );
    expect((await me(await sign({ email: 'me@example.com' }, { key: otherKey }))).status).toBe(401);
    const expired = await sign({ email: 'me@example.com' }, { exp: Math.floor(Date.now() / 1000) - 60 });
    expect((await me(expired)).status).toBe(401);
  });

  it('accepts allowed service tokens and rejects unknown ones', async () => {
    const ok = await me(await sign({ common_name: 'svc-client-id.access' }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ identity: { kind: 'service', clientId: 'svc-client-id.access' } });
    expect((await me(await sign({ common_name: 'unknown.access' }))).status).toBe(403);
  });
});

describe('config', () => {
  it('requires Access settings in access mode', () => {
    expect(() => loadConfig({ AUTH_MODE: 'access' })).toThrow(/ACCESS_TEAM_DOMAIN/);
  });

  it('refuses dev auth in production', () => {
    expect(() => loadConfig({ AUTH_MODE: 'dev', NODE_ENV: 'production' })).toThrow(/AUTH_MODE/);
  });

  it('parses comma-separated lists', () => {
    const c = loadConfig({ AUTH_MODE: 'dev', ACCESS_ALLOWED_EMAILS: ' a@x.com, b@y.com ,' });
    expect(c.ACCESS_ALLOWED_EMAILS).toEqual(['a@x.com', 'b@y.com']);
  });
});

describe('public site, private app', () => {
  function withBuilds() {
    const web = mkdtempSync(path.join(tmpdir(), 'todontist-web-'));
    mkdirSync(path.join(web, 'assets'));
    writeFileSync(path.join(web, 'index.html'), '<title>app shell</title>');
    writeFileSync(path.join(web, 'assets', 'index-AbCd1234.js'), 'console.log(1)');
    writeFileSync(path.join(web, 'sw.js'), '/* sw */');
    writeFileSync(path.join(web, 'icon-192.png'), 'png');
    const site = mkdtempSync(path.join(tmpdir(), 'todontist-site-'));
    writeFileSync(path.join(site, 'index.html'), '<title>marketing</title>');
    writeFileSync(path.join(site, '404.html'), '<title>not found</title>');
    return app({ STATIC_DIR: web, SITE_DIR: site });
  }

  it('serves the marketing site and the service worker to anyone', async () => {
    const a = withBuilds();
    const home = await a.request('/');
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('marketing');
    const sw = await a.request('/sw.js');
    expect(sw.status).toBe(200);
    expect(sw.headers.get('cache-control')).toBe('no-cache');
    expect((await a.request('/icon-192.png')).status).toBe(200);
    const missing = await a.request('/nope');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('not found');
  });

  it('needs a sign-in for the app and the API', async () => {
    const a = withBuilds();
    for (const p of ['/app', '/app/', '/app/today', '/app/assets/index-AbCd1234.js', '/api/v1/me'])
      expect((await a.request(p)).status, p).toBe(401);
    // Not fooled by look-alike paths.
    expect((await a.request('/application')).status).toBe(404);
  });

  it('serves the app shell under /app once signed in', async () => {
    const a = withBuilds();
    const headers = { 'cf-access-jwt-assertion': await sign({ email: 'me@example.com' }) };
    const shell = await a.request('/app/today', { headers });
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain('app shell');
    const js = await a.request('/app/assets/index-AbCd1234.js', { headers });
    expect(js.headers.get('cache-control')).toContain('immutable');
  });
});
