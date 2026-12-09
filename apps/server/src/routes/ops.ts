/**
 * Operations: Prometheus metrics, and error reports sent by browsers (so a crash on your phone
 * shows up in Settings › About and in the server log).
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';
import { log } from '../log.js';
import type { Metrics } from '../metrics.js';

const KEEP = 200;

const report = z.object({
  message: z.string().min(1).max(1000),
  stack: z.string().max(8000).default(''),
  url: z.string().max(500).default(''),
  version: z.string().max(50).default(''),
});

export interface ClientError {
  id: number;
  at: string;
  message: string;
  stack: string;
  url: string;
  version: string;
  userAgent: string;
  count: number;
}

const owner = (c: Context<AccessEnv>) => ['user', 'dev'].includes(c.get('identity')?.kind ?? '');

export function opsRoutes(db: DB, ownerId: string, metrics: Metrics, now: () => Date = () => new Date()) {
  const api = new Hono<AccessEnv>();

  // Owner, or an Access service token (for a Prometheus scraper); not API tokens.
  api.get('/metrics', (c) => {
    if (!owner(c) && c.get('identity')?.kind !== 'service') return c.json({ error: 'forbidden' }, 403);
    return c.text(metrics.render(db), 200, { 'content-type': 'text/plain; version=0.0.4' });
  });

  api.post(
    '/client-errors',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'Report too large' }, 413) }),
    async (c) => {
      if (!owner(c)) return c.json({ error: 'forbidden' }, 403);
      const parsed = report.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Invalid report' }, 400);
      const r = parsed.data;
      const at = now().toISOString();
      const ua = (c.req.header('user-agent') ?? '').slice(0, 300);
      log.warn({ client: { message: r.message, url: r.url, version: r.version, ua } }, 'client error');
      metrics.inc('todontist_client_errors_total', {}, 1, 'Errors reported by browsers');
      // Same error again today: count it instead of storing a copy.
      const same = db
        .prepare(
          `SELECT id FROM client_errors WHERE owner_id = ? AND message = ? AND version = ? AND substr(at, 1, 10) = ?`,
        )
        .get(ownerId, r.message, r.version, at.slice(0, 10)) as { id: number } | undefined;
      if (same) {
        db.prepare('UPDATE client_errors SET count = count + 1, at = ? WHERE id = ?').run(at, same.id);
      } else {
        db.prepare(
          `INSERT INTO client_errors (owner_id, at, message, stack, url, version, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(ownerId, at, r.message, r.stack, r.url, r.version, ua);
        db.prepare(
          `DELETE FROM client_errors WHERE owner_id = ? AND id NOT IN (SELECT id FROM client_errors WHERE owner_id = ? ORDER BY id DESC LIMIT ${KEEP})`,
        ).run(ownerId, ownerId);
      }
      return c.body(null, 204);
    },
  );

  api.get('/client-errors', (c) => {
    if (!owner(c)) return c.json({ error: 'forbidden' }, 403);
    const rows = db
      .prepare(
        `SELECT id, at, message, stack, url, version, user_agent AS userAgent, count FROM client_errors WHERE owner_id = ? ORDER BY at DESC LIMIT 50`,
      )
      .all(ownerId) as ClientError[];
    return c.json({ errors: rows });
  });

  api.delete('/client-errors', (c) => {
    if (!owner(c)) return c.json({ error: 'forbidden' }, 403);
    db.prepare('DELETE FROM client_errors WHERE owner_id = ?').run(ownerId);
    return c.body(null, 204);
  });

  return api;
}
