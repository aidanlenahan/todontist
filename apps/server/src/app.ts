import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { log, safePath } from './log.js';
import { Metrics } from './metrics.js';
import { opsRoutes } from './routes/ops.js';
import { defaultLimits, failureLimit, requestLimit, type Limits } from './ratelimit.js';
import { serveStatic } from '@hono/node-server/serve-static';
import { APP_NAME } from '@todontist/core';
import { accessMiddleware, type AccessEnv, type AccessOptions } from './access.js';
import type { Config } from './config.js';
import { ensureOwner, openDatabase, type DB } from './db/database.js';
import { createChannels, type Channels } from './notify/channels.js';
import { Notifier } from './notify/service.js';
import { verifyToken } from './db/tokens.js';
import { adminRoutes } from './routes/admin.js';
import { computeKarma, computeProductivity, computeReport } from './productivity.js';
import { icalRoutes, integrationRoutes } from './integrations/routes.js';
import { restRoutes } from './integrations/rest.js';
import { docsRoutes } from './integrations/openapi.js';
import { Webhooks } from './integrations/webhooks.js';
import { notifyRoutes } from './routes/notify.js';
import { searchRoutes } from './routes/search.js';
import { ChangeHub, syncRoutes } from './routes/sync.js';
import { uploadRoutes } from './routes/uploads.js';
import { SyncEngine, type SyncEngineOptions } from './sync/engine.js';

export const VERSION = process.env.APP_VERSION ?? 'dev';

export interface AppOptions {
  access?: Partial<AccessOptions>;
  /** Defaults to DATA_DIR/todontist.db */
  db?: DB;
  engine?: Omit<SyncEngineOptions, 'onChange'>;
  /** Delivery channels (tests pass fakes) */
  channels?: Channels;
  /** Clock for the notifier (ms) */
  clock?: () => number;
  /** fetch for webhook deliveries (tests pass a fake) */
  fetch?: typeof fetch;
  /** Rate limits (tests pass their own) */
  limits?: Limits;
}

/** Files of the web build that are also served at the site root. */
const ROOT_FILES = [
  'sw.js',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
  'badge-96.png',
];

export function createApp(config: Config, opts: AppOptions = {}) {
  const db = opts.db ?? openDatabase(path.join(config.DATA_DIR, 'todontist.db'));
  const ownerId = ensureOwner(db);
  const hub = new ChangeHub();
  const webhooks = new Webhooks(db, ownerId, opts.fetch);
  const engine = new SyncEngine(db, ownerId, {
    ...opts.engine,
    onChange: (seq) => {
      hub.publish(seq);
      webhooks.kick();
    },
  });
  // Retry failed deliveries every minute.
  setInterval(() => void webhooks.run(), 60_000).unref();

  const notifier = new Notifier(db, engine, opts.channels ?? createChannels(config), opts.clock).setAppUrl(
    config.APP_URL,
  );

  const app = new Hono<AccessEnv>();

  // Uploaded files set their own sandboxing CSP; everything else gets the app's policy.
  const uploadHeaders = secureHeaders();
  const appHeaders = secureHeaders({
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
  });
  app.use('*', (c, next) =>
    c.req.path.startsWith('/api/v1/uploads/') ? uploadHeaders(c, next) : appHeaders(c, next),
  );

  // Unauthenticated liveness probe for Docker; reveals nothing.
  app.get('/healthz', (c) => c.text('ok'));

  // Request log + metrics for everything but static files and the health probe.
  const metrics = new Metrics();
  app.use('*', async (c, next) => {
    const p = c.req.path;
    const isApi = p.startsWith('/api/') || p.startsWith('/ical/');
    if (!isApi) return next();
    const t0 = performance.now();
    await next();
    const seconds = (performance.now() - t0) / 1000;
    const status = c.res.status;
    // Long-lived event streams would skew the timings.
    if (!p.endsWith('/events')) metrics.observe(seconds);
    metrics.inc(
      'todontist_http_requests_total',
      { status: `${String(status)[0]}xx` },
      1,
      'API requests by status class',
    );
    if (status === 429) metrics.inc('todontist_rate_limited_total', {}, 1, 'Requests refused by rate limits');
    const entry = {
      method: c.req.method,
      path: safePath(p),
      status,
      ms: Math.round(seconds * 1000),
      who: c.get('identity')?.kind,
    };
    if (status >= 500) log.error(entry, 'request');
    else if (status >= 400) log.warn(entry, 'request');
    else log.debug(entry, 'request');
  });

  // Compress JSON (a full sync of 10,000 tasks is ~5 MB, ~0.5 MB gzipped). Not the live event
  // stream (it must flush as it goes) or uploads (already compressed or binary).
  const gzip = compress();
  app.use('/api/v1/*', (c, next) =>
    c.req.path.endsWith('/events') || c.req.path.startsWith('/api/v1/uploads/') ? next() : gzip(c, next),
  );

  // Everything else is JSON: cap it (uploads, restores and inbound email set their own limits).
  const ownLimits = ['/api/v1/uploads', '/api/v1/backups/restore', '/api/v1/inbound-email'];
  const jsonLimit = bodyLimit({
    maxSize: 10 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  });
  app.use('/api/v1/*', (c, next) =>
    ownLimits.some((p) => c.req.path.startsWith(p)) ? next() : jsonLimit(c, next),
  );

  const publicPaths = ['/healthz', '/ical/', '/api/v1/inbound-email'];
  const limits = opts.limits ?? defaultLimits();
  app.use('*', failureLimit(limits));
  app.use(
    '*',
    accessMiddleware({
      mode: config.AUTH_MODE,
      teamDomain: config.ACCESS_TEAM_DOMAIN,
      aud: config.ACCESS_AUD,
      allowedEmails: config.ACCESS_ALLOWED_EMAILS,
      allowedServiceTokens: config.ACCESS_ALLOWED_SERVICE_TOKENS,
      publicPaths,
      // Sign-in guards the app and its API. The rest (/, the marketing site) is public, matching
      // the Cloudflare Access setup in docs/self-hosting.md; the server checks either way.
      protectedPrefixes: ['/app', '/api'],
      verifyApiToken: (t) => verifyToken(db, t),
      ...opts.access,
    }),
  );
  app.use('*', requestLimit(limits, publicPaths));

  const api = new Hono<AccessEnv>();
  api.get('/version', (c) => c.json({ name: APP_NAME, version: VERSION }));
  api.get('/me', (c) => c.json({ identity: c.get('identity') }));
  api.route('/', syncRoutes(db, engine, hub));
  api.route('/', uploadRoutes(db, ownerId, config.DATA_DIR));
  api.route('/', notifyRoutes(notifier));
  api.route('/', searchRoutes(db, ownerId));
  api.route(
    '/',
    integrationRoutes(
      db,
      ownerId,
      engine,
      webhooks,
      {
        secret: config.INBOUND_EMAIL_SECRET,
        address: config.INBOUND_EMAIL_ADDRESS,
        allowedSenders: config.INBOUND_EMAIL_ALLOWED_SENDERS.split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
        dataDir: config.DATA_DIR,
        clock: opts.clock ? () => new Date(opts.clock!()) : undefined,
      },
      opts.fetch,
    ),
  );
  api.route('/', docsRoutes(config.APP_URL ?? null));
  // REST for scripts and the MCP server (after the sync routes: /tasks/completed is theirs).
  api.route('/', restRoutes(db, ownerId, engine, opts.clock ? () => new Date(opts.clock!()) : undefined));
  const nowOf = () => (opts.clock ? new Date(opts.clock()) : new Date());
  api.get('/productivity', (c) => c.json(computeProductivity(db, ownerId, nowOf())));
  api.get('/karma', (c) => {
    const k = computeKarma(db, ownerId, nowOf());
    return k ? c.json(k) : c.json({ error: 'karma_off' }, 404);
  });
  api.get('/reports', (c) => {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const { from, to } = c.req.query();
    if (!from || !to || !day.test(from) || !day.test(to) || from > to)
      return c.json({ error: 'from and to (YYYY-MM-DD, from ≤ to) are required' }, 400);
    if (Date.parse(to) - Date.parse(from) > 3700 * 86_400_000)
      return c.json({ error: 'range too long' }, 400);
    return c.json(computeReport(db, ownerId, from, to));
  });
  // After a restore or wipe, tell open devices to resync (seq -1 = data replaced).
  api.route(
    '/',
    adminRoutes(db, ownerId, config.DATA_DIR, () => hub.publish(-1)),
  );
  api.route('/', opsRoutes(db, ownerId, metrics, opts.clock ? () => new Date(opts.clock!()) : undefined));
  api.all('*', (c) => c.json({ error: 'not_found' }, 404));
  app.route('/api/v1', api);
  app.route('/', icalRoutes(db, ownerId, config.APP_URL ?? null, opts.clock));

  // Hashed build files never change; pages, the manifest and the service worker must be re-checked.
  app.use('*', async (c, next) => {
    await next();
    if (c.req.method !== 'GET' || c.req.path.startsWith('/api/') || c.res.headers.has('cache-control'))
      return;
    const immutable = /\/assets\/[^/]+-[\w-]{8,}\.\w+$/.test(c.req.path) && c.res.status === 200;
    c.res.headers.set('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  });

  // The web app under /app/ with SPA fallback (only when a build is present).
  const staticDir = path.resolve(config.STATIC_DIR);
  if (existsSync(path.join(staticDir, 'index.html'))) {
    const root = path.relative(process.cwd(), staticDir) || '.';
    // At the root on purpose: the service worker's scope is / (installed apps and push
    // subscriptions were set up there), and the manifest and notifications use these icons.
    for (const file of ROOT_FILES) app.get(`/${file}`, serveStatic({ root, path: file }));
    app.get('/app', serveStatic({ root, path: 'index.html' }));
    app.use('/app/*', serveStatic({ root, rewriteRequestPath: (p) => p.replace(/^\/app/, '') }));
    app.get('/app/*', serveStatic({ root, path: 'index.html' }));
  }

  // The public marketing site at /.
  const siteDir = path.resolve(config.SITE_DIR);
  if (existsSync(path.join(siteDir, 'index.html'))) {
    const root = path.relative(process.cwd(), siteDir) || '.';
    const notFoundFile = path.join(siteDir, '404.html');
    const notFound = existsSync(notFoundFile) ? readFileSync(notFoundFile, 'utf8') : 'Not found';
    app.use('*', serveStatic({ root }));
    app.get('*', (c, next) => (c.req.path.startsWith('/api/') ? next() : c.html(notFound, 404)));
  }

  app.onError((err, c) => {
    if ('getResponse' in err && typeof err.getResponse === 'function') return err.getResponse() as Response;
    log.error({ err, method: c.req.method, path: safePath(c.req.path) }, 'unhandled error');
    metrics.inc('todontist_errors_total', {}, 1, 'Unhandled server errors');
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });

  return Object.assign(app, { db, engine, notifier, webhooks, metrics });
}
