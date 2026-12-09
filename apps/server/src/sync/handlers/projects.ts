import { keyAfter, keyBetween, LIMITS, ulid, type Project, type Section, type Task } from '@todontist/core';
import type { Store } from '../../db/store.js';
import type { CommandContext } from '../context.js';
import { diff } from '../context.js';
import { SyncError } from '../errors.js';
import { deleteTasks, renameInFilters } from './common.js';
import { copyTree } from './tasks.js';
import type { Handlers } from './types.js';

type ProjectCommands =
  | 'project_add'
  | 'project_update'
  | 'project_move'
  | 'project_archive'
  | 'project_unarchive'
  | 'project_delete'
  | 'project_duplicate';

function projectDepth(store: Store, project: Project): number {
  let depth = 0;
  let parentId = project.parentId;
  while (parentId) {
    const parent = store.get<Project>('projects', parentId);
    if (!parent) break;
    depth++;
    parentId = parent.parentId;
  }
  return depth;
}

/** Descendant projects including archived ones, parents first. */
function projectDescendants(store: Store, id: string): Project[] {
  const out: Project[] = [];
  const queue = [id];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of store.where<Project>('projects', 'parent_id = ?', current)) {
      out.push(child);
      queue.push(child.id);
    }
  }
  return out;
}

function projectHeight(store: Store, id: string): number {
  const children = store.where<Project>('projects', 'parent_id = ?', id);
  return children.length ? 1 + Math.max(...children.map((c) => projectHeight(store, c.id))) : 0;
}

function assertProjectRoom(store: Store, adding: number): void {
  const active = store.count('projects', 'is_archived = 0 AND is_inbox = 0');
  if (active + adding > LIMITS.maxActiveProjects) {
    throw SyncError.limit(`At most ${LIMITS.maxActiveProjects} active projects`, LIMITS.maxActiveProjects);
  }
}

function notInbox(project: Project, action: string): void {
  if (project.isInbox) throw SyncError.forbidden(`The Inbox cannot be ${action}`);
}

function validParent(store: Store, parentId: string, movingHeight: number): Project {
  const parent = store.require<Project>('projects', parentId);
  if (parent.isInbox) throw SyncError.forbidden('The Inbox cannot have sub-projects');
  if (parent.isArchived) throw SyncError.forbidden('Parent project is archived');
  if (projectDepth(store, parent) + 1 + movingHeight > LIMITS.maxProjectDepth) {
    throw SyncError.limit(
      `Projects can be nested at most ${LIMITS.maxProjectDepth} levels`,
      LIMITS.maxProjectDepth,
    );
  }
  return parent;
}

const lastProjectKey = (store: Store, parentId: string | null) =>
  store.lastKey('projects', 'parent_id IS ?', parentId);

/** Re-stamps everything under these projects so incremental sync re-sends it (after unarchive). */
function restampContents(ctx: CommandContext, projectIds: string[]): void {
  const seq = ctx.store.stamp();
  for (const id of projectIds) {
    ctx.store.stmt('UPDATE tasks SET seq = ? WHERE project_id = ? AND deleted_at IS NULL').run(seq, id);
    ctx.store
      .stmt(
        `UPDATE comments SET seq = ? WHERE deleted_at IS NULL AND (project_id = ? OR task_id IN (SELECT id FROM tasks WHERE project_id = ?))`,
      )
      .run(seq, id, id);
    ctx.store
      .stmt(
        'UPDATE reminders SET seq = ? WHERE deleted_at IS NULL AND task_id IN (SELECT id FROM tasks WHERE project_id = ?)',
      )
      .run(seq, id);
  }
}

export const projectHandlers: Handlers<ProjectCommands> = {
  project_add(ctx, a) {
    const { store } = ctx;
    if (a.parentId) validParent(store, a.parentId, 0);
    assertProjectRoom(store, 1);
    const project = store.insert<Project>('projects', {
      id: ulid(),
      name: a.name,
      color: a.color ?? 'charcoal',
      icon: a.icon ?? null,
      description: a.description ?? '',
      parentId: a.parentId ?? null,
      orderKey: a.orderKey ?? keyAfter(lastProjectKey(store, a.parentId ?? null)),
      isInbox: false,
      isFavorite: a.isFavorite ?? false,
      isArchived: false,
      isCollapsed: false,
      viewStyle: a.viewStyle ?? 'list',
    });
    ctx.log({
      objectType: 'project',
      objectId: project.id,
      eventType: 'added',
      parentProjectId: project.id,
      extraData: { name: project.name },
    });
    return { id: project.id };
  },

  project_update(ctx, a) {
    const { id, ...patch } = a;
    const before = ctx.store.require<Project>('projects', id);
    if (before.isInbox && patch.name !== undefined && patch.name !== before.name) notInbox(before, 'renamed');
    if (patch.name !== undefined && patch.name !== before.name)
      renameInFilters(ctx.store, 'project', before.name, patch.name);
    ctx.store.update('projects', id, patch);
    const changes = diff(before as unknown as Record<string, unknown>, patch, ['name']);
    if (changes) {
      ctx.log({
        objectType: 'project',
        objectId: id,
        eventType: 'updated',
        parentProjectId: id,
        extraData: changes,
      });
    }
  },

  project_move(ctx, a) {
    const { store } = ctx;
    const project = store.require<Project>('projects', a.id);
    notInbox(project, 'moved');
    if (a.parentId) {
      if (
        a.parentId === project.id ||
        projectDescendants(store, project.id).some((p) => p.id === a.parentId)
      ) {
        throw SyncError.invalid('A project cannot be moved under itself or its own sub-project');
      }
      validParent(store, a.parentId, projectHeight(store, project.id));
    }
    store.update('projects', project.id, {
      parentId: a.parentId,
      orderKey: a.orderKey ?? keyAfter(lastProjectKey(store, a.parentId)),
    });
    ctx.log({
      objectType: 'project',
      objectId: project.id,
      eventType: 'moved',
      parentProjectId: project.id,
      extraData: { lastParentId: project.parentId, parentId: a.parentId },
    });
  },

  project_archive(ctx, a) {
    const project = ctx.store.require<Project>('projects', a.id);
    notInbox(project, 'archived');
    for (const p of [project, ...projectDescendants(ctx.store, project.id)]) {
      if (p.isArchived) continue;
      ctx.store.update('projects', p.id, { isArchived: true });
      ctx.log({ objectType: 'project', objectId: p.id, eventType: 'archived', parentProjectId: p.id });
    }
  },

  project_unarchive(ctx, a) {
    const { store } = ctx;
    const project = store.require<Project>('projects', a.id);
    if (!project.isArchived) return;
    const all = [project, ...projectDescendants(store, project.id)].filter((p) => p.isArchived);
    assertProjectRoom(store, all.length);
    // A sub-project whose parent stays archived comes back at the top level.
    const parent = project.parentId ? store.get<Project>('projects', project.parentId) : undefined;
    const detach = parent?.isArchived
      ? { parentId: null, orderKey: keyAfter(lastProjectKey(store, null)) }
      : {};
    for (const p of all) {
      store.update('projects', p.id, { isArchived: false, ...(p.id === project.id ? detach : {}) });
      ctx.log({ objectType: 'project', objectId: p.id, eventType: 'unarchived', parentProjectId: p.id });
    }
    restampContents(
      ctx,
      all.map((p) => p.id),
    );
  },

  project_delete(ctx, a) {
    const { store } = ctx;
    const project = store.require<Project>('projects', a.id);
    notInbox(project, 'deleted');
    for (const p of [project, ...projectDescendants(store, project.id)]) {
      deleteTasks(ctx, store.where<Task>('tasks', 'project_id = ?', p.id));
      for (const s of store.where<Section>('sections', 'project_id = ?', p.id))
        store.softDelete('sections', s.id);
      for (const c of store.where<{ id: string }>('comments', 'project_id = ?', p.id))
        store.softDelete('comments', c.id);
      store.softDelete('projects', p.id);
      ctx.log({
        objectType: 'project',
        objectId: p.id,
        eventType: 'deleted',
        parentProjectId: p.id,
        extraData: { name: p.name },
      });
    }
  },

  project_duplicate(ctx, a) {
    const { store } = ctx;
    const source = store.require<Project>('projects', a.id);
    assertProjectRoom(store, 1);
    const next = store
      .stmt(
        `SELECT MIN(order_key) AS k FROM projects WHERE owner_id = ? AND deleted_at IS NULL AND parent_id IS ? AND order_key > ?`,
      )
      .get(store.ownerId, source.parentId, source.orderKey) as { k: string | null };
    const copy = store.insert<Project>('projects', {
      id: ulid(),
      name: `Copy of ${source.name}`,
      color: source.color,
      icon: source.icon,
      description: source.description,
      parentId: source.parentId,
      orderKey: keyBetween(source.orderKey, next.k),
      isInbox: false,
      isFavorite: false,
      isArchived: false,
      isCollapsed: false,
      viewStyle: source.viewStyle,
    });

    const sectionMap = new Map<string, string>();
    for (const s of store.where<Section>('sections', 'project_id = ? AND is_archived = 0', source.id)) {
      const ns = store.insert<Section>('sections', {
        id: ulid(),
        projectId: copy.id,
        name: s.name,
        description: s.description,
        orderKey: s.orderKey,
        isCollapsed: s.isCollapsed,
        isArchived: false,
      });
      sectionMap.set(s.id, ns.id);
    }
    const roots = store.where<Task>(
      'tasks',
      'project_id = ? AND parent_id IS NULL AND checked = 0',
      source.id,
    );
    for (const t of roots) {
      if (t.sectionId && !sectionMap.has(t.sectionId)) continue; // task in an archived section
      copyTree(
        ctx,
        t,
        { projectId: copy.id, sectionId: t.sectionId ? sectionMap.get(t.sectionId)! : null, parentId: null },
        t.orderKey,
      );
    }

    // Copy the project's display settings too.
    const vo = store.where<{ options: Record<string, unknown> }>(
      'view_options',
      'view_key = ?',
      `project:${source.id}`,
    );
    if (vo[0]) {
      store.insert('view_options', { id: ulid(), viewKey: `project:${copy.id}`, options: vo[0].options });
    }

    ctx.log({
      objectType: 'project',
      objectId: copy.id,
      eventType: 'added',
      parentProjectId: copy.id,
      extraData: { name: copy.name, duplicatedFrom: source.id },
    });
    return { id: copy.id };
  },
};
