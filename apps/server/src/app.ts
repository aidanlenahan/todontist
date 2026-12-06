import { existsSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { serveStatic } from '@hono/node-server/serve-static';
import { APP_NAME } from '@todontist/core';
import { accessMiddleware, type AccessEnv, type AccessOptions } from './access.js';
import type { Config } from './config.js';

export const VERSION = process.env.APP_VERSION ?? 'dev';

export function createApp(config: Config, overrides: Partial<AccessOptions> = {}) {
  const app = new Hono<AccessEnv>();

  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    }),
  );

  // Unauthenticated liveness probe for Docker; reveals nothing.
  app.get('/healthz', (c) => c.text('ok'));

  app.use(
    '*',
    accessMiddleware({
      mode: config.AUTH_MODE,
      teamDomain: config.ACCESS_TEAM_DOMAIN,
      aud: config.ACCESS_AUD,
      allowedEmails: config.ACCESS_ALLOWED_EMAILS,
      allowedServiceTokens: config.ACCESS_ALLOWED_SERVICE_TOKENS,
      publicPaths: ['/healthz'],
      ...overrides,
    }),
  );

  const api = new Hono<AccessEnv>();
  api.get('/version', (c) => c.json({ name: APP_NAME, version: VERSION }));
  api.get('/me', (c) => c.json({ identity: c.get('identity') }));
  api.all('*', (c) => c.json({ error: 'not_found' }, 404));
  app.route('/api/v1', api);

  // Static web app with SPA fallback (only when a build is present).
  const staticDir = path.resolve(config.STATIC_DIR);
  if (existsSync(path.join(staticDir, 'index.html'))) {
    const root = path.relative(process.cwd(), staticDir) || '.';
    app.use('*', serveStatic({ root }));
    app.get('*', serveStatic({ root, path: 'index.html' }));
  }

  return app;
}
