import {
  renameInFilter,
  type Filter,
  type NamedKind,
  keyAfter,
  keyBetween,
  LIMITS,
  ulid,
  type Label,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import type { Store } from '../../db/store.js';
import type { CommandContext } from '../context.js';
import { SyncError } from '../errors.js';

export function inbox(store: Store): Project {
  const [p] = store.where<Project>('projects', 'is_inbox = 1');
  if (!p) throw new SyncError('INTERNAL_ERROR', 'Inbox missing', 500);
  return p;
}

export function activeProject(store: Store, id: string): Project {
  const p = store.require<Project>('projects', id);
  if (p.isArchived) throw SyncError.forbidden('Project is archived');
  return p;
}

export function activeSection(store: Store, id: string): Section {
  const s = store.require<Section>('sections', id);
  if (s.isArchived) throw SyncError.forbidden('Section is archived');
  return s;
}

// ── Task tree helpers ────────────────────────────────────────────────────

/** Depth of a task: 0 for a root task. */
export function taskDepth(store: Store, task: Task): number {
  let depth = 0;
  let parentId = task.parentId;
  while (parentId) {
    const parent = store.get<Task>('tasks', parentId);
    if (!parent) break;
    depth++;
    parentId = parent.parentId;
    if (depth > 64) throw new SyncError('INTERNAL_ERROR', 'Task hierarchy loop', 500);
  }
  return depth;
}

/** All non-deleted descendants, parents before children. */
export function taskDescendants(store: Store, id: string): Task[] {
  const out: Task[] = [];
  const queue = [id];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of store.where<Task>('tasks', 'parent_id = ?', current)) {
      out.push(child);
      queue.push(child.id);
    }
  }
  return out;
}

/** Levels below a task (0 when it has no children). */
export function subtreeHeight(store: Store, id: string): number {
  const children = store.where<Task>('tasks', 'parent_id = ?', id);
  return children.length ? 1 + Math.max(...children.map((c) => subtreeHeight(store, c.id))) : 0;
}

export function taskAncestors(store: Store, task: Task): Task[] {
  const out: Task[] = [];
  let parentId = task.parentId;
  while (parentId) {
    const parent = store.get<Task>('tasks', parentId);
    if (!parent) break;
    out.push(parent);
    parentId = parent.parentId;
  }
  return out;
}

export interface Placement {
  projectId: string;
  sectionId: string | null;
  parentId: string | null;
}

const SIBLINGS = 'project_id = ? AND section_id IS ? AND parent_id IS ?';

export function lastTaskKey(store: Store, p: Placement): string | null {
  return p.parentId
    ? store.lastKey('tasks', 'parent_id = ?', p.parentId)
    : store.lastKey('tasks', SIBLINGS, p.projectId, p.sectionId, null);
}

/** Order key directly after `task` among its siblings. */
export function keyRightAfter(store: Store, task: Task): string {
  const next = task.parentId
    ? (store
        .stmt(
          `SELECT MIN(order_key) AS k FROM tasks WHERE owner_id = ? AND deleted_at IS NULL AND parent_id = ? AND order_key > ?`,
        )
        .get(store.ownerId, task.parentId, task.orderKey) as { k: string | null })
    : (store
        .stmt(
          `SELECT MIN(order_key) AS k FROM tasks WHERE owner_id = ? AND deleted_at IS NULL AND project_id = ? AND section_id IS ? AND parent_id IS NULL AND order_key > ?`,
        )
        .get(store.ownerId, task.projectId, task.sectionId, task.orderKey) as { k: string | null });
  return keyBetween(task.orderKey, next.k);
}

export function assertTaskRoom(store: Store, projectId: string, adding: number): void {
  const active = store.count('tasks', 'project_id = ? AND checked = 0', projectId);
  if (active + adding > LIMITS.maxActiveTasksPerProject) {
    throw SyncError.limit(
      `A project can hold at most ${LIMITS.maxActiveTasksPerProject} active tasks`,
      LIMITS.maxActiveTasksPerProject,
    );
  }
}

// ── Completion ───────────────────────────────────────────────────────────

export function recordCompletion(ctx: CommandContext, task: Task, completedAt: string): void {
  ctx.store
    .stmt(
      `INSERT INTO completed_occurrences (id, owner_id, task_id, project_id, section_id, content, due_date, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ulid(),
      ctx.store.ownerId,
      task.id,
      task.projectId,
      task.sectionId,
      task.content,
      task.due?.date ?? null,
      completedAt,
    );
}

/** Completes a task and every active descendant (uncompletable ones too, as the reference app does). */
export function completeTree(ctx: CommandContext, task: Task, completedAt: string): void {
  for (const t of [task, ...taskDescendants(ctx.store, task.id)]) {
    if (t.checked) continue;
    ctx.store.update('tasks', t.id, { checked: true, completedAt });
    recordCompletion(ctx, t, completedAt);
    ctx.log({
      objectType: 'task',
      objectId: t.id,
      eventType: 'completed',
      parentProjectId: t.projectId,
      parentTaskId: t.parentId,
      extraData: { content: t.content },
    });
  }
}

/** Soft-deletes tasks plus their reminders and comments. */
export function deleteTasks(ctx: CommandContext, tasks: Task[]): void {
  for (const t of tasks) {
    ctx.store.softDelete('tasks', t.id);
    for (const r of ctx.store.where<{ id: string }>('reminders', 'task_id = ?', t.id))
      ctx.store.softDelete('reminders', r.id);
    for (const c of ctx.store.where<{ id: string }>('comments', 'task_id = ?', t.id))
      ctx.store.softDelete('comments', c.id);
  }
}

// ── Labels ───────────────────────────────────────────────────────────────

/** Dedupes label names, reuses existing labels' casing and creates missing labels. */
export function ensureLabels(ctx: CommandContext, names: string[]): string[] {
  const existing = ctx.store.where<Label>('labels', '1 = 1');
  const byLower = new Map(existing.map((l) => [l.name.toLowerCase(), l.name]));
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    const lower = name.toLowerCase();
    if (out.some((n) => n.toLowerCase() === lower)) continue;
    let canonical = byLower.get(lower);
    if (!canonical) {
      ctx.store.insert<Label>('labels', {
        id: ulid(),
        name,
        color: 'charcoal',
        orderKey: keyAfter(ctx.store.lastKey('labels', '1 = 1')),
        isFavorite: false,
      });
      byLower.set(lower, name);
      canonical = name;
    }
    out.push(canonical);
  }
  return out;
}

/** Resolves a client-supplied completion time: absent or >24h in the future means now. */
export function completionTime(now: string, requested: string | undefined): string {
  if (!requested) return now;
  const t = Date.parse(requested);
  if (Number.isNaN(t) || t > Date.parse(now) + 24 * 3600_000) return now;
  return new Date(t).toISOString();
}

/**
 * Keeps saved filters working when a project, section or label is renamed: `#Old` becomes `#New`.
 * Skipped while another one still has the old name (the query matches that one too).
 */
export function renameInFilters(store: Store, kind: NamedKind, from: string, to: string): void {
  if (from.toLowerCase() === to.toLowerCase()) return;
  const table = kind === 'project' ? 'projects' : kind === 'section' ? 'sections' : 'labels';
  if (store.count(table, 'name = ? COLLATE NOCASE', from) > 1) return;
  for (const f of store.where<Filter>('filters', '1 = 1')) {
    const query = renameInFilter(f.query, kind, from, to);
    if (query !== f.query) store.update('filters', f.id, { query });
  }
}
