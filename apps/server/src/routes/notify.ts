/** Notifications API: channel config, push subscriptions, history, and notification actions. */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AccessEnv } from '../access.js';
import type { Notifier } from '../notify/service.js';

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  device: z.string().max(200).default(''),
});

const clampLimit = (v: string | undefined) => Math.min(Math.max(Number.parseInt(v ?? '', 10) || 50, 1), 200);

async function body(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export function notifyRoutes(notifier: Notifier) {
  const api = new Hono<AccessEnv>();
  const ch = notifier.channels;

  api.get('/notify/config', (c) =>
    c.json({
      push: ch.pushKey ? { publicKey: ch.pushKey } : null,
      ntfy: ch.ntfy
        ? { url: ch.ntfy.url, topic: ch.ntfy.topic, subscribeUrl: `${ch.ntfy.url}/${ch.ntfy.topic}` }
        : null,
      email: ch.email,
    }),
  );

  api.post('/notify/test', async (c) => {
    const b = z.object({ channel: z.enum(['push', 'ntfy', 'email']).optional() }).safeParse(await body(c));
    if (!b.success) return c.json({ error: 'channel must be push, ntfy or email' }, 400);
    return c.json({ result: await notifier.test(b.data.channel) });
  });

  api.get('/push/subscriptions', (c) =>
    c.json({
      items: notifier
        .subscriptions()
        .map(({ endpoint, ...s }) => ({ ...s, service: new URL(endpoint).host })),
    }),
  );

  api.post('/push/subscriptions', async (c) => {
    const b = subscriptionSchema.safeParse(await body(c));
    if (!b.success) return c.json({ error: 'Invalid push subscription' }, 400);
    if (!ch.pushKey) return c.json({ error: 'Push is not configured on the server' }, 409);
    const id = notifier.subscribe(b.data.endpoint, b.data.keys.p256dh, b.data.keys.auth, b.data.device);
    return c.json({ id });
  });

  /** Removes by id, or by endpoint (when a browser unsubscribes itself). */
  api.post('/push/unsubscribe', async (c) => {
    const b = z
      .object({ id: z.string().optional(), endpoint: z.string().optional() })
      .safeParse(await body(c));
    if (!b.success || (!b.data.id && !b.data.endpoint))
      return c.json({ error: 'id or endpoint required' }, 400);
    notifier.unsubscribe(b.data);
    return c.json({ ok: true });
  });

  api.get('/notifications', (c) => c.json(notifier.list(clampLimit(c.req.query('limit')))));

  api.post('/notifications/read', async (c) => {
    const b = z.object({ ids: z.array(z.string()).max(500).optional() }).safeParse(await body(c));
    if (!b.success) return c.json({ error: 'ids must be a list' }, 400);
    notifier.markRead(b.data.ids);
    return c.json({ ok: true });
  });

  api.post('/notifications/clear', (c) => {
    notifier.clear();
    return c.json({ ok: true });
  });

  api.post('/notifications/:id/complete', (c) => {
    const r = notifier.complete(c.req.param('id'));
    return r === 'not_found' ? c.json({ error: 'not_found' }, 404) : c.json({ ok: true, status: r });
  });

  api.post('/notifications/:id/snooze', async (c) => {
    const b = z
      .object({
        minutes: z
          .number()
          .int()
          .min(1)
          .max(7 * 24 * 60),
      })
      .safeParse(await body(c));
    if (!b.success) return c.json({ error: 'minutes must be between 1 and 10080' }, 400);
    const n = notifier.snooze(c.req.param('id'), b.data.minutes);
    return n ? c.json({ ok: true, fireAt: n.fireAt }) : c.json({ error: 'not_found' }, 404);
  });

  return api;
}
