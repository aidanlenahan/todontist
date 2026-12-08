/**
 * Server-side search for what the client doesn't keep offline: completed tasks and tasks in
 * archived projects (SQLite FTS5, prefix match on every word), plus archived projects by name.
 */
import { Hono } from 'hono';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';
import { rowToObject } from '../db/store.js';

/** "buy mi" → `"buy"* "mi"*` (every word must match as a prefix). Null when nothing is searchable. */
export function ftsQuery(q: string): string | null {
  const words = q
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 12);
  return words.length ? words.map((w) => `"${w}"*`).join(' ') : null;
}

export function searchRoutes(db: DB, ownerId: string) {
  const api = new Hono<AccessEnv>();

  api.get('/search', (c) => {
    const q = c.req.query('q') ?? '';
    const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') ?? '', 10) || 50, 1), 200);
    const match = ftsQuery(q);
    if (!match) return c.json({ tasks: [], projects: [] });
    const rows = db
      .prepare(
        `SELECT t.* FROM tasks_fts f JOIN tasks t ON t.rowid = f.rowid
         JOIN projects p ON p.id = t.project_id
         WHERE tasks_fts MATCH ? AND t.owner_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL
           AND (t.checked = 1 OR p.is_archived = 1)
         ORDER BY bm25(tasks_fts, 4.0, 1.0), t.completed_at DESC
         LIMIT ?`,
      )
      .all(match, ownerId, limit) as Record<string, unknown>[];
    const like = `%${q.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const projects = db
      .prepare(
        `SELECT * FROM projects WHERE owner_id = ? AND deleted_at IS NULL AND is_archived = 1
         AND name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 20`,
      )
      .all(ownerId, like) as Record<string, unknown>[];
    return c.json({
      tasks: rows.map((r) => rowToObject('tasks', r)),
      projects: projects.map((r) => rowToObject('projects', r)),
    });
  });

  return api;
}
