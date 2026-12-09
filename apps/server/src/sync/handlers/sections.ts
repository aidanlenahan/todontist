import { keyAfter, keyBetween, LIMITS, ulid, type Section, type Task } from '@todontist/core';
import type { Store } from '../../db/store.js';
import type { CommandContext } from '../context.js';
import { diff } from '../context.js';
import { SyncError } from '../errors.js';
import { activeProject, assertTaskRoom, completeTree, deleteTasks, renameInFilters } from './common.js';
import { copyTree } from './tasks.js';
import type { Handlers } from './types.js';

type SectionCommands =
  | 'section_add'
  | 'section_update'
  | 'section_move'
  | 'section_archive'
  | 'section_unarchive'
  | 'section_delete'
  | 'section_duplicate';

function assertSectionRoom(store: Store, projectId: string): void {
  if (store.count('sections', 'project_id = ?', projectId) >= LIMITS.maxSectionsPerProject) {
    throw SyncError.limit(
      `A project can have at most ${LIMITS.maxSectionsPerProject} sections`,
      LIMITS.maxSectionsPerProject,
    );
  }
}

const tasksIn = (store: Store, sectionId: string) => store.where<Task>('tasks', 'section_id = ?', sectionId);

function log(
  ctx: CommandContext,
  s: Section,
  eventType: 'added' | 'updated' | 'moved' | 'archived' | 'unarchived' | 'deleted',
  extraData?: Record<string, unknown>,
) {
  ctx.log({
    objectType: 'section',
    objectId: s.id,
    eventType,
    parentProjectId: s.projectId,
    extraData: extraData ?? { name: s.name },
  });
}

export const sectionHandlers: Handlers<SectionCommands> = {
  section_add(ctx, a) {
    const { store } = ctx;
    activeProject(store, a.projectId);
    assertSectionRoom(store, a.projectId);
    const section = store.insert<Section>('sections', {
      id: ulid(),
      projectId: a.projectId,
      name: a.name,
      description: a.description ?? '',
      orderKey: a.orderKey ?? keyAfter(store.lastKey('sections', 'project_id = ?', a.projectId)),
      isCollapsed: false,
      isArchived: false,
    });
    log(ctx, section, 'added');
    return { id: section.id };
  },

  section_update(ctx, a) {
    const { id, ...patch } = a;
    const before = ctx.store.require<Section>('sections', id);
    if (patch.name !== undefined && patch.name !== before.name)
      renameInFilters(ctx.store, 'section', before.name, patch.name);
    const after = ctx.store.update<Section>('sections', id, patch);
    const changes = diff(before as unknown as Record<string, unknown>, patch, ['name']);
    if (changes) log(ctx, after, 'updated', changes);
  },

  section_move(ctx, a) {
    const { store } = ctx;
    const section = store.require<Section>('sections', a.id);
    if (section.projectId === a.projectId) return;
    activeProject(store, a.projectId);
    assertSectionRoom(store, a.projectId);
    const tasks = tasksIn(store, section.id);
    assertTaskRoom(store, a.projectId, tasks.filter((t) => !t.checked).length);
    const moved = store.update<Section>('sections', section.id, {
      projectId: a.projectId,
      orderKey: keyAfter(store.lastKey('sections', 'project_id = ?', a.projectId)),
    });
    for (const t of tasks) store.update('tasks', t.id, { projectId: a.projectId });
    log(ctx, moved, 'moved', { sourceProjectId: section.projectId, destinationProjectId: a.projectId });
  },

  /** Archiving completes the section's active tasks, as the reference app does. */
  section_archive(ctx, a) {
    const { store } = ctx;
    const section = store.require<Section>('sections', a.id);
    if (section.isArchived) return;
    for (const t of tasksIn(store, section.id).filter((t) => !t.parentId && !t.checked)) {
      completeTree(ctx, store.require<Task>('tasks', t.id), ctx.now);
    }
    log(ctx, store.update<Section>('sections', section.id, { isArchived: true }), 'archived');
  },

  section_unarchive(ctx, a) {
    const section = ctx.store.require<Section>('sections', a.id);
    if (!section.isArchived) return;
    activeProject(ctx.store, section.projectId);
    log(ctx, ctx.store.update<Section>('sections', section.id, { isArchived: false }), 'unarchived');
  },

  /** Deletes the section and every task in it, active and completed. */
  section_delete(ctx, a) {
    const section = ctx.store.require<Section>('sections', a.id);
    deleteTasks(ctx, tasksIn(ctx.store, section.id));
    ctx.store.softDelete('sections', section.id);
    log(ctx, section, 'deleted');
  },

  section_duplicate(ctx, a) {
    const { store } = ctx;
    const source = store.require<Section>('sections', a.id);
    activeProject(store, source.projectId);
    assertSectionRoom(store, source.projectId);
    const active = tasksIn(store, source.id).filter((t) => !t.checked);
    assertTaskRoom(store, source.projectId, active.length);
    const next = store
      .stmt(
        'SELECT MIN(order_key) AS k FROM sections WHERE owner_id = ? AND deleted_at IS NULL AND project_id = ? AND order_key > ?',
      )
      .get(store.ownerId, source.projectId, source.orderKey) as { k: string | null };
    const copy = store.insert<Section>('sections', {
      id: ulid(),
      projectId: source.projectId,
      name: `Copy of ${source.name}`,
      description: source.description,
      orderKey: keyBetween(source.orderKey, next.k),
      isCollapsed: false,
      isArchived: false,
    });
    for (const t of active.filter((t) => !t.parentId)) {
      copyTree(ctx, t, { projectId: source.projectId, sectionId: copy.id, parentId: null }, t.orderKey);
    }
    log(ctx, copy, 'added', { name: copy.name, duplicatedFrom: source.id });
    return { id: copy.id };
  },
};
