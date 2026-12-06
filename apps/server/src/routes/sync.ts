import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ActivityEvent } from '@todontist/core';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';
import { rowToObject } from '../db/store.js';
import { SyncRequestError, type SyncEngine } from '../sync/engine.js';

/** Fan-out of "data changed" notifications to open SSE streams. */
export class ChangeHub {
  private listeners = new Set<(seq: number) => void>();
  subscribe(fn: (seq: number) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  publish(seq: number): void {
    for (const fn of this.listeners) fn(seq);
  }
}

/** owner_id = ? plus one condition per provided value. */
function conditions(ownerId: string, pairs: [unknown, string][]) {
  const where = ['owner_id = ?'];
  const params: unknown[] = [ownerId];
  for (const [value, sql] of pairs) {
    if (value === undefined || value === '') continue;
    where.push(sql);
    params.push(value);
  }
  return { where, params };
}

const clampLimit = (v: string | undefined, def = 50, max = 200) =>
  Math.min(Math.max(Number.parseInt(v ?? '', 10) || def, 1), max);

export function syncRoutes(db: DB, engine: SyncEngine, hub: ChangeHub) {
  const api = new Hono<AccessEnv>();

  api.post('/sync', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Body must be JSON' }, 400);
    }
    try {
      return c.json(engine.sync(body));
    } catch (e) {
      if (e instanceof SyncRequestError) return c.json({ error: e.message }, 400);
      throw e;
    }
  });

  /** Completion history, newest first. Cursor = "<completedAt>|<id>" of the last row seen. */
  api.get('/tasks/completed', (c) => {
    const q = c.req.query();
    const limit = clampLimit(q.limit);
    const { where, params } = conditions(engine.ownerId, [
      [q.projectId, 'project_id = ?'],
      [q.taskId, 'task_id = ?'],
      [q.since, 'completed_at >= ?'],
      [q.until, 'completed_at < ?'],
    ]);
    if (q.cursor) {
      const [at, id] = q.cursor.split('|');
      where.push('(completed_at < ? OR (completed_at = ? AND id < ?))');
      params.push(at, at, id);
    }
    const rows = db
      .prepare(
        `SELECT id, task_id, project_id, section_id, content, due_date, completed_at FROM completed_occurrences
         WHERE ${where.join(' AND ')} ORDER BY completed_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as Record<string, unknown>[];
    const page = rows.slice(0, limit).map((r) => ({
      id: r.id,
      taskId: r.task_id,
      projectId: r.project_id,
      sectionId: r.section_id,
      content: r.content,
      dueDate: r.due_date,
      completedAt: r.completed_at,
    }));
    const last = page.at(-1);
    return c.json({
      results: page,
      nextCursor: rows.length > limit && last ? `${last.completedAt}|${last.id}` : null,
    });
  });

  /** Activity log, newest first. Cursor = id of the last event seen. */
  api.get('/activity', (c) => {
    const q = c.req.query();
    const limit = clampLimit(q.limit);
    const { where, params } = conditions(engine.ownerId, [
      [q.objectType, 'object_type = ?'],
      [q.objectId, 'object_id = ?'],
      [q.eventType, 'event_type = ?'],
      [q.projectId, 'parent_project_id = ?'],
      [q.taskId, 'parent_task_id = ?'],
      [q.since, 'event_date >= ?'],
      [q.until, 'event_date < ?'],
      [q.cursor ? Number(q.cursor) : undefined, 'id < ?'],
    ]);
    const rows = db
      .prepare(`SELECT * FROM activity WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit + 1) as Record<string, unknown>[];
    const page: ActivityEvent[] = rows.slice(0, limit).map((r) => ({
      id: r.id as number,
      objectType: r.object_type as ActivityEvent['objectType'],
      objectId: r.object_id as string,
      eventType: r.event_type as ActivityEvent['eventType'],
      parentProjectId: r.parent_project_id as string | null,
      parentTaskId: r.parent_task_id as string | null,
      extraData: r.extra_data ? JSON.parse(r.extra_data as string) : null,
      eventDate: r.event_date as string,
    }));
    const last = page.at(-1);
    return c.json({ results: page, nextCursor: rows.length > limit && last ? String(last.id) : null });
  });

  /** Completed tasks as full objects (for "show completed" toggles), newest first. */
  api.get('/tasks/completed/objects', (c) => {
    const q = c.req.query();
    const limit = clampLimit(q.limit, 100, 500);
    const { where, params } = conditions(engine.ownerId, [
      [q.projectId, 'project_id = ?'],
      [q.parentId, 'parent_id = ?'],
    ]);
    const rows = db
      .prepare(
        `SELECT * FROM tasks WHERE ${where.join(' AND ')} AND deleted_at IS NULL AND checked = 1
         ORDER BY completed_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Record<string, unknown>[];
    return c.json({ results: rows.map((r) => rowToObject('tasks', r)) });
  });

  /** Server-sent events: "sync" with the latest seq whenever data changes. */
  api.get('/events', (c) =>
    streamSSE(c, async (stream) => {
      let open = true;
      const unsubscribe = hub.subscribe((seq) => {
        void stream.writeSSE({ event: 'sync', data: JSON.stringify({ seq }) });
      });
      stream.onAbort(() => {
        open = false;
        unsubscribe();
      });
      await stream.writeSSE({ event: 'hello', data: '{}' });
      while (open) {
        await stream.sleep(25_000);
        if (open) await stream.writeSSE({ event: 'ping', data: '{}' });
      }
    }),
  );

  return api;
}
