/**
 * Webhooks: POST a JSON event to your URL whenever something changes (task.added, task.completed,
 * project.updated, comment.added, …), read from the activity log. Each webhook keeps its own
 * position in the log and only moves past an event once your endpoint answered 2xx, so nothing is
 * lost while it's down; after 50 failures in a row the webhook is turned off.
 *
 * Every request is signed: `X-Todontist-Signature: sha256=<hex HMAC of the body with the secret>`.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { ulid } from '@todontist/core';
import type { DB } from '../db/database.js';
import { rowToObject, type Table } from '../db/store.js';

export const WEBHOOK_EVENTS = [
  'task.added',
  'task.updated',
  'task.completed',
  'task.uncompleted',
  'task.deleted',
  'task.moved',
  'project.added',
  'project.updated',
  'project.archived',
  'project.unarchived',
  'project.deleted',
  'section.added',
  'section.updated',
  'section.deleted',
  'comment.added',
  'comment.updated',
  'comment.deleted',
  'label.added',
  'label.updated',
  'label.deleted',
] as const;

const MAX_FAILURES = 50;
const BATCH = 100;

export interface Webhook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  lastAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  failures: number;
}

interface Row {
  id: string;
  url: string;
  secret: string;
  events: string;
  enabled: number;
  created_at: string;
  last_at: string | null;
  last_status: number | null;
  last_error: string | null;
  failures: number;
  cursor: number;
}

const toWebhook = (r: Row): Webhook => ({
  id: r.id,
  url: r.url,
  events: JSON.parse(r.events) as string[],
  enabled: !!r.enabled,
  createdAt: r.created_at,
  lastAt: r.last_at,
  lastStatus: r.last_status,
  lastError: r.last_error,
  failures: r.failures,
});

const TABLES: Record<string, Table> = {
  task: 'tasks',
  project: 'projects',
  section: 'sections',
  label: 'labels',
  filter: 'filters',
  comment: 'comments',
};

export const sign = (secret: string, body: string) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

export function validWebhookUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

export class Webhooks {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;

  constructor(
    private readonly db: DB,
    private readonly ownerId: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  list(): Webhook[] {
    return (
      this.db
        .prepare('SELECT * FROM webhooks WHERE owner_id = ? ORDER BY created_at')
        .all(this.ownerId) as Row[]
    ).map(toWebhook);
  }

  /** Returns the webhook and its signing secret (shown once). */
  create(url: string, events: string[]): { webhook: Webhook; secret: string } {
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const id = ulid();
    // Start from now: no replay of old history.
    const cursor = (this.db.prepare('SELECT IFNULL(MAX(id), 0) AS m FROM activity').get() as { m: number }).m;
    this.db
      .prepare(
        'INSERT INTO webhooks (id, owner_id, url, secret, events, created_at, cursor) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, this.ownerId, url, secret, JSON.stringify(events), new Date().toISOString(), cursor);
    return { webhook: this.get(id)!, secret };
  }

  get(id: string): Webhook | null {
    const r = this.db
      .prepare('SELECT * FROM webhooks WHERE id = ? AND owner_id = ?')
      .get(id, this.ownerId) as Row | undefined;
    return r ? toWebhook(r) : null;
  }

  update(id: string, patch: { url?: string; events?: string[]; enabled?: boolean }): Webhook | null {
    const w = this.get(id);
    if (!w) return null;
    this.db
      .prepare(
        'UPDATE webhooks SET url = ?, events = ?, enabled = ?, failures = CASE WHEN ? THEN 0 ELSE failures END WHERE id = ?',
      )
      .run(
        patch.url ?? w.url,
        JSON.stringify(patch.events ?? w.events),
        (patch.enabled ?? w.enabled) ? 1 : 0,
        patch.enabled === true ? 1 : 0,
        id,
      );
    if (patch.enabled) this.kick();
    return this.get(id);
  }

  remove(id: string): boolean {
    return (
      this.db.prepare('DELETE FROM webhooks WHERE id = ? AND owner_id = ?').run(id, this.ownerId).changes > 0
    );
  }

  /** Something changed: deliver soon (changes made close together go out in one pass). */
  kick(delay = 500): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
    this.timer.unref?.();
  }

  /** Sends a test event, outside the log. */
  async ping(id: string): Promise<{ status: number | null; error: string | null }> {
    const r = this.db
      .prepare('SELECT * FROM webhooks WHERE id = ? AND owner_id = ?')
      .get(id, this.ownerId) as Row | undefined;
    if (!r) return { status: null, error: 'not found' };
    return this.post(r, {
      event: 'ping',
      eventDate: new Date().toISOString(),
      objectType: null,
      objectId: null,
      data: null,
    });
  }

  async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      const hooks = this.db
        .prepare('SELECT * FROM webhooks WHERE owner_id = ? AND enabled = 1')
        .all(this.ownerId) as Row[];
      for (const h of hooks) await this.deliver(h);
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        void this.run();
      }
    }
  }

  private async deliver(h: Row): Promise<void> {
    const wanted = new Set(JSON.parse(h.events) as string[]);
    const all = wanted.has('*');
    let cursor = h.cursor;
    for (;;) {
      const rows = this.db
        .prepare(
          `SELECT id, object_type, object_id, event_type, parent_project_id, parent_task_id, extra_data, event_date
           FROM activity WHERE owner_id = ? AND id > ? ORDER BY id LIMIT ?`,
        )
        .all(this.ownerId, cursor, BATCH) as {
        id: number;
        object_type: string;
        object_id: string;
        event_type: string;
        parent_project_id: string | null;
        parent_task_id: string | null;
        extra_data: string | null;
        event_date: string;
      }[];
      if (!rows.length) return;
      for (const a of rows) {
        const event = `${a.object_type}.${a.event_type}`;
        if (all || wanted.has(event)) {
          const res = await this.post(h, {
            event,
            eventDate: a.event_date,
            objectType: a.object_type,
            objectId: a.object_id,
            projectId: a.parent_project_id,
            parentTaskId: a.parent_task_id,
            changes: a.extra_data ? (JSON.parse(a.extra_data) as unknown) : null,
            data: this.snapshot(a.object_type, a.object_id),
          });
          if (res.error) return; // try again next time from this event
        }
        cursor = a.id;
        this.db.prepare('UPDATE webhooks SET cursor = ? WHERE id = ?').run(cursor, h.id);
      }
    }
  }

  private snapshot(type: string, id: string): unknown {
    const table = TABLES[type];
    if (!table) return null;
    const row = this.db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND owner_id = ?`)
      .get(id, this.ownerId) as Record<string, unknown> | undefined;
    return row ? rowToObject(table, row) : null;
  }

  private async post(
    h: Row,
    payload: Record<string, unknown>,
  ): Promise<{ status: number | null; error: string | null }> {
    const body = JSON.stringify({ webhookId: h.id, ...payload });
    let status: number | null = null;
    let error: string | null = null;
    try {
      const res = await this.fetchImpl(h.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Todontist-Webhooks/1',
          'x-todontist-event': String(payload.event),
          'x-todontist-signature': sign(h.secret, body),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const now = new Date().toISOString();
    if (error) {
      this.db
        .prepare(
          `UPDATE webhooks SET last_at = ?, last_status = ?, last_error = ?, failures = failures + 1,
             enabled = CASE WHEN failures + 1 >= ? THEN 0 ELSE enabled END WHERE id = ?`,
        )
        .run(now, status, error.slice(0, 300), MAX_FAILURES, h.id);
    } else {
      this.db
        .prepare(
          'UPDATE webhooks SET last_at = ?, last_status = ?, last_error = NULL, failures = 0 WHERE id = ?',
        )
        .run(now, status, h.id);
    }
    return { status, error };
  }
}
