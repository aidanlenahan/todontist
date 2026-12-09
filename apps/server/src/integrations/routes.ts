import { log } from '../log.js';
/** HTTP routes for integrations: feed and email-in links, webhooks, inbound email, the iCal feed. */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';
import type { SyncEngine } from '../sync/engine.js';
import { deleteFeed, ensureFeed, findFeed, listFeeds, resetFeed } from './feeds.js';
import { buildCalendar } from './ical.js';
import { checkSecret, MAX_EMAIL_BYTES, receiveEmail, type InboundConfig } from './inbound-email.js';
import { getJob, startImport, TodoistError } from './todoist.js';
import { validWebhookUrl, WEBHOOK_EVENTS, type Webhooks } from './webhooks.js';

const ownerOnly = (c: Context<AccessEnv>) => {
  const kind = c.get('identity').kind;
  return kind === 'user' || kind === 'dev';
};

const eventsSchema = z
  .array(z.string())
  .min(1)
  .max(50)
  .refine(
    (e) => e.every((x) => x === '*' || (WEBHOOK_EVENTS as readonly string[]).includes(x)),
    'unknown event',
  );

export function integrationRoutes(
  db: DB,
  ownerId: string,
  engine: SyncEngine,
  webhooks: Webhooks,
  inbound: InboundConfig & { address: string },
  importFetch?: typeof fetch,
) {
  const api = new Hono<AccessEnv>();

  // ── Email in (called by the Cloudflare Email Worker; public path, checks the shared secret) ──
  api.post(
    '/inbound-email',
    bodyLimit({ maxSize: MAX_EMAIL_BYTES, onError: (c) => c.json({ error: 'Message too large' }, 413) }),
    async (c) => {
      const given = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
      if (!checkSecret(given, inbound.secret)) return c.json({ error: 'unauthorized' }, 401);
      const raw = await c.req.arrayBuffer();
      if (!raw.byteLength) return c.json({ error: 'Empty message' }, 400);
      try {
        const r = await receiveEmail(db, engine, ownerId, inbound, raw, {
          to: c.req.header('x-todontist-to'),
          from: c.req.header('x-todontist-from'),
        });
        return r.status === 200
          ? c.json({ taskId: r.taskId, projectId: r.projectId })
          : c.json({ error: r.error }, r.status);
      } catch (e) {
        log.error({ err: e }, 'inbound email failed');
        return c.json({ error: 'Could not read the message' }, 422);
      }
    },
  );

  // The rest is for you only (not API tokens).
  api.use('/feeds/*', async (c, next) => (ownerOnly(c) ? next() : c.json({ error: 'forbidden' }, 403)));
  api.use('/feeds', async (c, next) => (ownerOnly(c) ? next() : c.json({ error: 'forbidden' }, 403)));
  api.use('/webhooks/*', async (c, next) => (ownerOnly(c) ? next() : c.json({ error: 'forbidden' }, 403)));
  api.use('/webhooks', async (c, next) => (ownerOnly(c) ? next() : c.json({ error: 'forbidden' }, 403)));

  // ── Feed links (calendar) and email-in addresses ──
  api.get('/feeds', (c) =>
    c.json({
      feeds: listFeeds(db, ownerId),
      email: { enabled: !!inbound.secret && !!inbound.address, address: inbound.address || null },
    }),
  );
  api.post('/feeds', async (c) => {
    const body = z
      .object({ kind: z.enum(['ical', 'email']), projectId: z.string().max(64).nullable().default(null) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Give kind (ical or email) and projectId (or null)' }, 400);
    if (body.data.projectId) {
      const p = db
        .prepare('SELECT 1 FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL')
        .get(body.data.projectId, ownerId);
      if (!p) return c.json({ error: 'No such project' }, 404);
    }
    return c.json(ensureFeed(db, ownerId, body.data.kind, body.data.projectId), 201);
  });
  api.post('/feeds/:id/reset', (c) => {
    const f = resetFeed(db, ownerId, c.req.param('id'));
    return f ? c.json(f) : c.json({ error: 'not_found' }, 404);
  });
  api.delete('/feeds/:id', (c) =>
    deleteFeed(db, ownerId, c.req.param('id')) ? c.body(null, 204) : c.json({ error: 'not_found' }, 404),
  );

  // ── Import from Todoist (runs in the background; poll the job) ──
  api.use('/import/*', async (c, next) => (ownerOnly(c) ? next() : c.json({ error: 'forbidden' }, 403)));
  api.post('/import/todoist', async (c) => {
    const body = z
      .object({
        token: z.string().trim().min(10).max(200),
        dryRun: z.boolean().default(true),
        completed: z.boolean().default(true),
        attachments: z.boolean().default(true),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Paste your Todoist API token' }, 400);
    try {
      const job = startImport(db, engine, ownerId, {
        ...body.data,
        dataDir: inbound.dataDir,
        fetchImpl: importFetch,
      });
      return c.json(job, 202);
    } catch (e) {
      if (e instanceof TodoistError) return c.json({ error: e.message }, 409);
      throw e;
    }
  });
  api.get('/import/todoist/:id', (c) => {
    const job = getJob(c.req.param('id'));
    return job ? c.json(job) : c.json({ error: 'not_found' }, 404);
  });

  // ── Webhooks ──
  api.get('/webhooks', (c) => c.json({ webhooks: webhooks.list(), events: WEBHOOK_EVENTS }));
  api.post('/webhooks', async (c) => {
    const body = z
      .object({ url: z.string().max(2000), events: eventsSchema.default(['*']) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || !validWebhookUrl(body.data.url))
      return c.json({ error: 'Give an http(s) url and a list of events' }, 400);
    return c.json(webhooks.create(body.data.url, body.data.events), 201);
  });
  api.patch('/webhooks/:id', async (c) => {
    const body = z
      .object({
        url: z.string().max(2000).optional(),
        events: eventsSchema.optional(),
        enabled: z.boolean().optional(),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success || (body.data.url !== undefined && !validWebhookUrl(body.data.url)))
      return c.json({ error: 'invalid' }, 400);
    const w = webhooks.update(c.req.param('id'), body.data);
    return w ? c.json(w) : c.json({ error: 'not_found' }, 404);
  });
  api.delete('/webhooks/:id', (c) =>
    webhooks.remove(c.req.param('id')) ? c.body(null, 204) : c.json({ error: 'not_found' }, 404),
  );
  api.post('/webhooks/:id/ping', async (c) => c.json(await webhooks.ping(c.req.param('id'))));

  return api;
}

/** GET /ical/<token>.ics — public path (calendar apps can't sign in); the token is the key. */
export function icalRoutes(db: DB, ownerId: string, appUrl: string | null, clock?: () => number) {
  const app = new Hono<AccessEnv>();
  app.get('/ical/:file', (c) => {
    const m = /^([a-z2-7]{24})\.ics$/.exec(c.req.param('file'));
    const feed = m ? findFeed(db, 'ical', m[1]!) : null;
    if (!feed || feed.ownerId !== ownerId) return c.text('Not found', 404);
    let name = 'Todontist';
    if (feed.projectId) {
      const p = db
        .prepare('SELECT name, is_inbox FROM projects WHERE id = ? AND deleted_at IS NULL')
        .get(feed.projectId) as { name: string; is_inbox: number } | undefined;
      if (!p) return c.text('Not found', 404);
      name = `Todontist: ${p.is_inbox ? 'Inbox' : p.name}`;
    }
    const body = buildCalendar(db, ownerId, {
      projectId: feed.projectId,
      appUrl,
      name,
      now: clock ? new Date(clock()) : new Date(),
    });
    return c.body(body, 200, {
      'content-type': 'text/calendar; charset=utf-8',
      'cache-control': 'private, max-age=300',
      'x-robots-tag': 'noindex',
    });
  });
  return app;
}
