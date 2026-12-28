/**
 * A small REST API for scripts and the MCP server, on top of the sync engine (every change goes
 * through the same commands the apps send, so devices update live). Works with a personal API
 * token (`Authorization: Bearer tdt_…`). Described in /api/v1/openapi.json, readable at /api/v1/docs.
 */
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  compileFilter,
  parseDue,
  parseQuickAdd,
  runFilter,
  type Comment,
  type Due,
  type Filter,
  type Label,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';
import { rowToObject, type Table } from '../db/store.js';
import type { SyncEngine } from '../sync/engine.js';
import { dateContextOf, loadSettings } from './ical.js';

const MAX_LIST = 500;

class ApiError extends Error {
  constructor(
    readonly status: 400 | 404 | 422,
    message: string,
  ) {
    super(message);
  }
}

/** `due` on another day, keeping its time and its repeat rule. `day` is YYYY-MM-DD. */
export function onDay(due: Due, day: string): Due {
  if (!due.date.includes('T')) return { ...due, date: day };
  if (!due.date.endsWith('Z') || !due.timezone) return { ...due, date: `${day}${due.date.slice(10)}` };
  // A time fixed to a zone is stored in UTC: keep the time people there see, summer time or not.
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: due.timezone,
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const wallClock = (ms: number) => Date.parse(`${format.format(ms).replace(' ', 'T')}Z`);
  const old = Date.parse(due.date);
  const wanted = Date.parse(`${day}${new Date(wallClock(old)).toISOString().slice(10)}`);
  let at = old + (wanted - wallClock(old));
  at += wanted - wallClock(at);
  return { ...due, date: `${new Date(at).toISOString().slice(0, 19)}Z` };
}

export function restRoutes(db: DB, ownerId: string, engine: SyncEngine, clock?: () => Date) {
  const api = new Hono<AccessEnv>();
  const now = () => clock?.() ?? new Date();

  const rows = <T>(table: Table, where = '', ...params: unknown[]) =>
    (
      db
        .prepare(`SELECT * FROM ${table} WHERE owner_id = ? AND deleted_at IS NULL ${where}`)
        .all(ownerId, ...params) as Record<string, unknown>[]
    ).map((r) => rowToObject<T>(table, r));
  const one = <T>(table: Table, id: string) => {
    const r = db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`)
      .get(id, ownerId) as Record<string, unknown> | undefined;
    if (!r) throw new ApiError(404, `No such ${table.slice(0, -1)}`);
    return rowToObject<T>(table, r);
  };

  /** Runs commands, all or none; returns the id map. Throws the first failure as a 422. */
  const exec = (commands: { type: string; args: Record<string, unknown>; tempId?: string }[]) => {
    const withIds = commands.map((c) => ({ ...c, uuid: randomUUID() }));
    const res = engine.sync({ commands: withIds }, { atomic: true }) as {
      syncStatus: Record<string, unknown>;
      tempIdMapping: Record<string, string>;
    };
    for (const c of withIds) {
      const st = res.syncStatus[c.uuid];
      if (st !== 'ok')
        throw new ApiError(422, (st as { error?: string })?.error ?? 'The change was rejected');
    }
    return res.tempIdMapping;
  };

  const ctx = () => dateContextOf(loadSettings(db, ownerId), now());
  const dueFrom = (text: string) => {
    const r = parseDue(text, ctx());
    if (!r) throw new ApiError(400, `Couldn’t read the date “${text}”`);
    return 'clear' in r ? null : r.due;
  };

  const projectNames = () =>
    new Map(rows<Project>('projects').map((p) => [p.id, p.isInbox ? 'Inbox' : p.name]));
  const view = (t: Task, names = projectNames()) => ({ ...t, projectName: names.get(t.projectId) ?? null });

  const body = async <T>(c: Context<AccessEnv>, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      throw new ApiError(400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return parsed.data;
  };

  api.onError((e, c) => {
    if (e instanceof ApiError) return c.json({ error: e.message }, e.status);
    throw e;
  });

  // ── Tasks ──
  api.get('/tasks', (c) => {
    const filter = c.req.query('filter')?.trim();
    const projectId = c.req.query('projectId');
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 200, 1), MAX_LIST);
    let tasks = rows<Task>('tasks', 'AND checked = 0');
    const projects = rows<Project>('projects');
    const live = new Set(projects.filter((p) => !p.isArchived).map((p) => p.id));
    tasks = tasks.filter((t) => live.has(t.projectId));
    if (projectId) tasks = tasks.filter((t) => t.projectId === projectId);
    if (filter) {
      let compiled;
      try {
        compiled = compileFilter(filter, ctx());
      } catch (e) {
        throw new ApiError(400, `Filter: ${e instanceof Error ? e.message : 'invalid'}`);
      }
      const lookup = {
        projects: new Map(
          projects.map((p) => [p.id, { name: p.isInbox ? 'Inbox' : p.name, parentId: p.parentId }]),
        ),
        sections: new Map(rows<Section>('sections').map((s) => [s.id, { name: s.name }])),
      };
      const seen = new Set<string>();
      tasks = runFilter(compiled, tasks, lookup)
        .flatMap((g) => g.tasks)
        .filter((t) => !seen.has(t.id) && seen.add(t.id));
    }
    tasks.sort(
      (a, b) => (a.due?.date ?? '9999').localeCompare(b.due?.date ?? '9999') || a.priority - b.priority,
    );
    const names = new Map(projects.map((p) => [p.id, p.isInbox ? 'Inbox' : p.name]));
    return c.json({ tasks: tasks.slice(0, limit).map((t) => view(t, names)), total: tasks.length });
  });

  api.get('/tasks/:id', (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    const comments = rows<Comment>('comments', 'AND task_id = ? ORDER BY created_at', t.id);
    const subtasks = rows<Task>('tasks', 'AND parent_id = ? ORDER BY order_key', t.id);
    return c.json({ ...view(t), comments, subtasks });
  });

  api.post('/tasks', async (c) => {
    const b = await body(
      c,
      z
        .object({
          text: z.string().trim().min(1).max(2000).optional(),
          content: z.string().trim().min(1).max(1024).optional(),
          description: z.string().max(16_000).optional(),
          projectId: z.string().optional(),
          sectionId: z.string().optional(),
          parentId: z.string().optional(),
          priority: z.number().int().min(1).max(4).optional(),
          labels: z.array(z.string()).max(100).optional(),
          dueString: z.string().max(150).optional(),
          deadline: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        })
        .refine((x) => !!x.text !== !!x.content, 'give either text (Quick Add) or content'),
    );
    const args: Record<string, unknown> = {};
    if (b.text) {
      const projects = rows<Project>('projects').filter((p) => !p.isArchived);
      const r = parseQuickAdd(b.text, {
        ...ctx(),
        projects: projects.map((p) => ({ id: p.id, name: p.isInbox ? 'Inbox' : p.name })),
        sections: rows<Section>('sections').filter((s) => !s.isArchived),
        labels: rows<Label>('labels').map((l) => l.name),
        smartDates: true,
        existingOnly: true,
      });
      if (!r.content.trim()) throw new ApiError(400, 'The text has no task name');
      Object.assign(args, {
        content: r.content,
        ...(r.project?.id ? { projectId: r.project.id } : {}),
        ...(r.section?.id ? { sectionId: r.section.id } : {}),
        ...(r.priority ? { priority: r.priority } : {}),
        ...(r.labels.length ? { labels: r.labels } : {}),
        ...(r.due ? { due: r.due } : {}),
        ...(r.deadline ? { deadline: { date: r.deadline } } : {}),
        ...(r.duration ? { duration: r.duration } : {}),
      });
    } else {
      Object.assign(args, {
        content: b.content,
        ...(b.priority ? { priority: b.priority } : {}),
        ...(b.labels ? { labels: b.labels } : {}),
        ...(b.dueString ? { due: dueFrom(b.dueString) } : {}),
        ...(b.deadline ? { deadline: { date: b.deadline } } : {}),
      });
    }
    if (b.description) args.description = b.description;
    // An explicit place wins over one named in the text.
    if (b.parentId) Object.assign(args, { parentId: b.parentId, projectId: undefined, sectionId: undefined });
    else if (b.sectionId) Object.assign(args, { sectionId: b.sectionId, projectId: undefined });
    else if (b.projectId) Object.assign(args, { projectId: b.projectId, sectionId: undefined });
    for (const k of Object.keys(args)) if (args[k] === undefined) delete args[k];
    const ids = exec([{ type: 'task_add', tempId: 'new', args }]);
    return c.json(view(one<Task>('tasks', ids.new!)), 201);
  });

  api.patch('/tasks/:id', async (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    const b = await body(
      c,
      z
        .object({
          content: z.string().trim().min(1).max(1024).optional(),
          description: z.string().max(16_000).optional(),
          priority: z.number().int().min(1).max(4).optional(),
          labels: z.array(z.string()).max(100).optional(),
          dueString: z.string().max(150).nullable().optional(),
          deadline: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable()
            .optional(),
          projectId: z.string().optional(),
          sectionId: z.string().optional(),
          parentId: z.string().optional(),
        })
        .strict(),
    );
    const cmds: { type: string; args: Record<string, unknown> }[] = [];
    const update: Record<string, unknown> = {};
    if (b.content !== undefined) update.content = b.content;
    if (b.description !== undefined) update.description = b.description;
    if (b.priority !== undefined) update.priority = b.priority;
    if (b.labels !== undefined) update.labels = b.labels;
    if (b.dueString !== undefined)
      update.due = b.dueString === null || b.dueString === '' ? null : dueFrom(b.dueString);
    if (b.deadline !== undefined) update.deadline = b.deadline ? { date: b.deadline } : null;
    if (Object.keys(update).length) cmds.push({ type: 'task_update', args: { id: t.id, ...update } });
    const dest = b.parentId
      ? { parentId: b.parentId }
      : b.sectionId
        ? { sectionId: b.sectionId }
        : b.projectId
          ? { projectId: b.projectId }
          : null;
    if (dest) cmds.push({ type: 'task_move', args: { id: t.id, ...dest } });
    if (cmds.length) exec(cmds);
    return c.json(view(one<Task>('tasks', t.id)));
  });

  // The same change to many tasks, all or none.
  api.post('/tasks/batch', async (c) => {
    const b = await body(
      c,
      z
        .object({
          ids: z.array(z.string()).min(1).max(100),
          dueString: z.string().max(150).nullable().optional(),
          priority: z.number().int().min(1).max(4).optional(),
          projectId: z.string().optional(),
          sectionId: z.string().optional(),
        })
        .strict()
        .refine((x) => !(x.projectId && x.sectionId), 'give projectId or sectionId, not both')
        .refine((x) => Object.keys(x).length > 1, 'give something to change'),
    );
    const ids = [...new Set(b.ids)];
    const tasks = ids.map((id) => one<Task>('tasks', id));
    const due = b.dueString === undefined ? undefined : b.dueString ? dueFrom(b.dueString) : null;
    const cmds: { type: string; args: Record<string, unknown> }[] = [];
    const parents = new Map(rows<Task>('tasks', 'AND parent_id IS NOT NULL').map((t) => [t.id, t.parentId]));
    const movesWithParent = (t: Task) => {
      for (let p = t.parentId; p; p = parents.get(p) ?? null) if (ids.includes(p)) return true;
      return false;
    };
    for (const t of tasks) {
      const update: Record<string, unknown> = {};
      if (b.priority) update.priority = b.priority;
      if (due !== undefined)
        // Only a day was given: times and repeats stay.
        update.due =
          due && t.due && !due.isRecurring && !due.date.includes('T') ? onDay(t.due, due.date) : due;
      if (Object.keys(update).length) cmds.push({ type: 'task_update', args: { id: t.id, ...update } });
      const dest = b.sectionId ? { sectionId: b.sectionId } : b.projectId ? { projectId: b.projectId } : null;
      if (dest && !movesWithParent(t)) cmds.push({ type: 'task_move', args: { id: t.id, ...dest } });
    }
    exec(cmds);
    const names = projectNames();
    return c.json({ tasks: ids.map((id) => view(one<Task>('tasks', id), names)) });
  });

  api.post('/tasks/:id/close', (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    exec([{ type: 'task_close', args: { id: t.id } }]);
    return c.json(view(one<Task>('tasks', t.id)));
  });
  api.post('/tasks/:id/reopen', (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    exec([{ type: 'task_uncomplete', args: { id: t.id } }]);
    return c.json(view(one<Task>('tasks', t.id)));
  });
  api.delete('/tasks/:id', (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    exec([{ type: 'task_delete', args: { id: t.id } }]);
    return c.body(null, 204);
  });
  api.post('/tasks/:id/comments', async (c) => {
    const t = one<Task>('tasks', c.req.param('id'));
    const b = await body(c, z.object({ content: z.string().trim().min(1).max(16_000) }));
    const ids = exec([{ type: 'comment_add', tempId: 'c', args: { taskId: t.id, content: b.content } }]);
    return c.json(one<Comment>('comments', ids.c!), 201);
  });

  api.get('/comments', (c) => {
    const words = (c.req.query('q') ?? '').split(/\s+/).filter(Boolean).slice(0, 12);
    if (!words.length) throw new ApiError(400, 'q: words to find');
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
    const comments = db
      .prepare(
        `SELECT c.id, c.task_id AS taskId, c.content, c.created_at AS createdAt, t.content AS taskContent,
                t.checked, t.project_id AS projectId
         FROM comments c JOIN tasks t ON t.id = c.task_id JOIN projects p ON p.id = t.project_id
         WHERE c.owner_id = ? AND c.deleted_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
           ${words.map(() => `AND c.content LIKE ? ESCAPE '\\'`).join(' ')}
         ORDER BY c.created_at DESC LIMIT ?`,
      )
      .all(ownerId, ...words.map((w) => `%${w.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`), limit) as {
      projectId: string;
      checked: number;
    }[];
    const names = projectNames();
    return c.json({
      comments: comments.map((x) => ({
        ...x,
        checked: !!x.checked,
        projectName: names.get(x.projectId) ?? null,
      })),
    });
  });

  // ── Completed ──
  api.get('/completed', (c) => {
    const since = c.req.query('since') ?? new Date(now().getTime() - 7 * 86_400_000).toISOString();
    const until = c.req.query('until') ?? now().toISOString();
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 200, 1), MAX_LIST);
    const items = db
      .prepare(
        `SELECT task_id AS taskId, project_id AS projectId, content, due_date AS dueDate, completed_at AS completedAt
         FROM completed_occurrences WHERE owner_id = ? AND completed_at >= ? AND completed_at <= ?
         ORDER BY completed_at DESC LIMIT ?`,
      )
      .all(ownerId, since, until, limit) as { projectId: string }[];
    const names = projectNames();
    return c.json({ items: items.map((i) => ({ ...i, projectName: names.get(i.projectId) ?? null })) });
  });

  // ── Projects, labels, filters ──
  api.get('/projects', (c) => {
    const archived = c.req.query('archived') === 'true';
    const projects = rows<Project>('projects').filter((p) => archived || !p.isArchived);
    const sections = rows<Section>('sections').filter((s) => !s.isArchived);
    return c.json({
      projects: projects
        .sort((a, b) => (a.isInbox ? -1 : b.isInbox ? 1 : a.orderKey.localeCompare(b.orderKey)))
        .map((p) => ({
          ...p,
          name: p.isInbox ? 'Inbox' : p.name,
          sections: sections
            .filter((s) => s.projectId === p.id)
            .sort((a, b) => a.orderKey.localeCompare(b.orderKey)),
        })),
    });
  });
  api.post('/projects', async (c) => {
    const b = await body(
      c,
      z.object({
        name: z.string().trim().min(1).max(1024),
        color: z.string().max(32).optional(),
        parentId: z.string().optional(),
        viewStyle: z.enum(['list', 'board', 'calendar', 'table']).optional(),
      }),
    );
    const ids = exec([{ type: 'project_add', tempId: 'p', args: b }]);
    return c.json(one<Project>('projects', ids.p!), 201);
  });
  api.patch('/projects/:id', async (c) => {
    const p = one<Project>('projects', c.req.param('id'));
    const { parentId, archived, ...fields } = await body(
      c,
      z
        .object({
          name: z.string().trim().min(1).max(1024).optional(),
          color: z.string().max(32).optional(),
          viewStyle: z.enum(['list', 'board', 'calendar', 'table']).optional(),
          isFavorite: z.boolean().optional(),
          parentId: z.string().nullable().optional(),
          archived: z.boolean().optional(),
        })
        .strict(),
    );
    const cmds: { type: string; args: Record<string, unknown> }[] = [];
    if (Object.keys(fields).length) cmds.push({ type: 'project_update', args: { id: p.id, ...fields } });
    if (parentId !== undefined) cmds.push({ type: 'project_move', args: { id: p.id, parentId } });
    if (archived !== undefined && archived !== p.isArchived)
      cmds.push({ type: archived ? 'project_archive' : 'project_unarchive', args: { id: p.id } });
    if (cmds.length) exec(cmds);
    return c.json(one<Project>('projects', p.id));
  });
  api.post('/sections', async (c) => {
    const b = await body(
      c,
      z.object({
        name: z.string().trim().min(1).max(1024),
        projectId: z.string(),
      }),
    );
    const ids = exec([{ type: 'section_add', tempId: 's', args: b }]);
    return c.json(one<Section>('sections', ids.s!), 201);
  });
  api.get('/labels', (c) =>
    c.json({ labels: rows<Label>('labels').sort((a, b) => a.orderKey.localeCompare(b.orderKey)) }),
  );
  api.get('/filters', (c) =>
    c.json({ filters: rows<Filter>('filters').sort((a, b) => a.orderKey.localeCompare(b.orderKey)) }),
  );

  return api;
}
