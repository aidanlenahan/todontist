import { isUncompletable, keyAfter, LIMITS, ulid, type Task } from '@todontist/core';
import type { CommandContext } from '../context.js';
import { diff } from '../context.js';
import { SyncError } from '../errors.js';
import {
  activeProject,
  activeSection,
  assertTaskRoom,
  completeTree,
  completionTime,
  deleteTasks,
  ensureLabels,
  inbox,
  keyRightAfter,
  lastTaskKey,
  recordCompletion,
  subtreeHeight,
  taskAncestors,
  taskDepth,
  taskDescendants,
  type Placement,
} from './common.js';
import type { Handlers } from './types.js';

type TaskCommands =
  | 'task_add'
  | 'task_update'
  | 'task_move'
  | 'task_delete'
  | 'task_complete'
  | 'task_uncomplete'
  | 'task_close'
  | 'task_complete_occurrence'
  | 'task_revert_occurrence'
  | 'task_duplicate';

const LOGGED_FIELDS = ['content', 'description', 'due', 'deadline', 'priority', 'duration', 'labels'];

function hasTime(date: string | undefined): boolean {
  return !!date && date.includes('T');
}

function maybeAutoReminder(ctx: CommandContext, task: Task): void {
  if (!hasTime(task.due?.date)) return;
  const minutes = ctx.settings().autoReminderMinutes;
  if (minutes === null) return;
  ctx.store.insert('reminders', {
    id: ulid(),
    taskId: task.id,
    type: 'relative',
    due: null,
    minuteOffset: minutes,
    isUrgent: false,
  });
}

function placeUnderParent(ctx: CommandContext, parentId: string, movingHeight: number): Placement {
  const parent = ctx.store.require<Task>('tasks', parentId);
  if (parent.checked) throw SyncError.forbidden('Parent task is completed');
  if (taskDepth(ctx.store, parent) + 1 + movingHeight > LIMITS.maxSubtaskDepth) {
    throw SyncError.limit(
      `Sub-tasks can be nested at most ${LIMITS.maxSubtaskDepth} levels`,
      LIMITS.maxSubtaskDepth,
    );
  }
  activeProject(ctx.store, parent.projectId);
  return { projectId: parent.projectId, sectionId: parent.sectionId, parentId: parent.id };
}

/** Copies a task and its active descendants. Returns the copy of the root. */
function copyTree(ctx: CommandContext, root: Task, placement: Placement, orderKey: string): Task {
  const copy = ctx.store.insert<Task>('tasks', {
    ...pickCopyFields(root),
    id: ulid(),
    ...placement,
    orderKey,
    checked: false,
    completedAt: null,
  });
  for (const child of ctx.store.where<Task>('tasks', 'parent_id = ? AND checked = 0', root.id)) {
    copyTree(ctx, child, { ...placement, parentId: copy.id }, child.orderKey);
  }
  return copy;
}

function pickCopyFields(t: Task) {
  return {
    content: t.content,
    description: t.description,
    priority: t.priority,
    labels: t.labels,
    due: t.due,
    deadline: t.deadline,
    duration: t.duration,
    isCollapsed: t.isCollapsed,
    dayOrderKey: t.dayOrderKey,
  };
}

export function activeTreeSize(ctx: CommandContext, task: Task): number {
  return [task, ...taskDescendants(ctx.store, task.id)].filter((t) => !t.checked).length;
}

export const taskHandlers: Handlers<TaskCommands> = {
  task_add(ctx, a) {
    const { store } = ctx;
    let placement: Placement;
    if (a.parentId) {
      placement = placeUnderParent(ctx, a.parentId, 0);
    } else if (a.sectionId) {
      const section = activeSection(store, a.sectionId);
      if (a.projectId && a.projectId !== section.projectId) {
        throw SyncError.invalid('sectionId belongs to a different project');
      }
      activeProject(store, section.projectId);
      placement = { projectId: section.projectId, sectionId: section.id, parentId: null };
    } else {
      const project = a.projectId ? activeProject(store, a.projectId) : inbox(store);
      placement = { projectId: project.id, sectionId: null, parentId: null };
    }
    assertTaskRoom(store, placement.projectId, 1);

    const task = store.insert<Task>('tasks', {
      id: ulid(),
      ...placement,
      content: a.content,
      description: a.description ?? '',
      orderKey: a.orderKey ?? keyAfter(lastTaskKey(store, placement)),
      dayOrderKey: a.dayOrderKey ?? null,
      priority: a.priority ?? 4,
      labels: ensureLabels(ctx, a.labels ?? []),
      due: a.due ?? null,
      deadline: a.deadline ?? null,
      duration: a.duration ?? null,
      isCollapsed: a.isCollapsed ?? false,
      checked: false,
      completedAt: null,
    });
    maybeAutoReminder(ctx, task);
    ctx.log({
      objectType: 'task',
      objectId: task.id,
      eventType: 'added',
      parentProjectId: task.projectId,
      parentTaskId: task.parentId,
      extraData: { content: task.content },
    });
    return { id: task.id };
  },

  task_update(ctx, a) {
    const { id, ...patch } = a;
    const before = ctx.store.require<Task>('tasks', id);
    const next = { ...patch, ...(patch.labels ? { labels: ensureLabels(ctx, patch.labels) } : {}) };
    ctx.store.update<Task>('tasks', id, next);
    const changes = diff(before as unknown as Record<string, unknown>, next, LOGGED_FIELDS);
    if (changes) {
      ctx.log({
        objectType: 'task',
        objectId: id,
        eventType: 'updated',
        parentProjectId: before.projectId,
        parentTaskId: before.parentId,
        extraData: changes,
      });
    }
  },

  task_move(ctx, a) {
    const { store } = ctx;
    const task = store.require<Task>('tasks', a.id);
    let placement: Placement;
    if (a.parentId) {
      if (a.parentId === task.id || taskDescendants(store, task.id).some((d) => d.id === a.parentId)) {
        throw SyncError.invalid('A task cannot be moved under itself or its own sub-task');
      }
      placement = placeUnderParent(ctx, a.parentId, subtreeHeight(store, task.id));
    } else if (a.sectionId) {
      const section = activeSection(store, a.sectionId);
      activeProject(store, section.projectId);
      placement = { projectId: section.projectId, sectionId: section.id, parentId: null };
    } else {
      activeProject(store, a.projectId!);
      placement = { projectId: a.projectId!, sectionId: null, parentId: null };
    }
    if (placement.projectId !== task.projectId) {
      assertTaskRoom(store, placement.projectId, activeTreeSize(ctx, task));
    }

    store.update('tasks', task.id, {
      ...placement,
      orderKey: a.orderKey ?? keyAfter(lastTaskKey(store, placement)),
    });
    for (const d of taskDescendants(store, task.id)) {
      store.update('tasks', d.id, { projectId: placement.projectId, sectionId: placement.sectionId });
    }
    ctx.log({
      objectType: 'task',
      objectId: task.id,
      eventType: 'moved',
      parentProjectId: placement.projectId,
      parentTaskId: placement.parentId,
      extraData: {
        sourceProjectId: task.projectId,
        destinationProjectId: placement.projectId,
        lastSectionId: task.sectionId,
        sectionId: placement.sectionId,
        lastParentId: task.parentId,
        parentId: placement.parentId,
      },
    });
  },

  task_delete(ctx, a) {
    const task = ctx.store.require<Task>('tasks', a.id);
    deleteTasks(ctx, [task, ...taskDescendants(ctx.store, task.id)]);
    ctx.log({
      objectType: 'task',
      objectId: task.id,
      eventType: 'deleted',
      parentProjectId: task.projectId,
      parentTaskId: task.parentId,
      extraData: { content: task.content },
    });
  },

  task_complete(ctx, a) {
    const task = ctx.store.require<Task>('tasks', a.id);
    if (isUncompletable(task.content)) throw SyncError.forbidden('This task cannot be completed');
    if (task.checked) return;
    completeTree(ctx, task, completionTime(ctx.now, a.completedAt));
  },

  task_uncomplete(ctx, a) {
    const { store } = ctx;
    const task = store.require<Task>('tasks', a.id);
    if (!task.checked) return;
    activeProject(store, task.projectId);
    // Ancestors first (root-most first) so each lands at the end of its own sibling list.
    const restore = [
      ...taskAncestors(store, task)
        .filter((t) => t.checked)
        .reverse(),
      task,
    ];
    for (const t of restore) {
      const placement = { projectId: t.projectId, sectionId: t.sectionId, parentId: t.parentId };
      assertTaskRoom(store, t.projectId, 1);
      // It no longer counts as done (goals, karma, Completed view).
      if (t.completedAt)
        store
          .stmt('DELETE FROM completed_occurrences WHERE owner_id = ? AND task_id = ? AND completed_at = ?')
          .run(store.ownerId, t.id, t.completedAt);
      store.update('tasks', t.id, {
        checked: false,
        completedAt: null,
        orderKey: keyAfter(lastTaskKey(store, placement)),
      });
      ctx.log({
        objectType: 'task',
        objectId: t.id,
        eventType: 'uncompleted',
        parentProjectId: t.projectId,
        parentTaskId: t.parentId,
        extraData: { content: t.content },
      });
    }
  },

  task_close(ctx, a) {
    const task = ctx.store.require<Task>('tasks', a.id);
    if (isUncompletable(task.content)) throw SyncError.forbidden('This task cannot be completed');
    if (task.checked) return;
    if (task.due?.isRecurring) {
      const settings = ctx.settings();
      const next = ctx.nextOccurrence(task.due, ctx.now, settings);
      if (next) {
        completeOccurrence(ctx, task, next, settings.resetSubtasksOnRecur, ctx.now);
        return;
      }
    }
    completeTree(ctx, task, ctx.now);
  },

  task_revert_occurrence(ctx, a) {
    const { store } = ctx;
    store.require<Task>('tasks', a.id);
    store
      .stmt(
        `DELETE FROM completed_occurrences WHERE id = (
           SELECT id FROM completed_occurrences WHERE owner_id = ? AND task_id = ?
           ORDER BY completed_at DESC, id DESC LIMIT 1)`,
      )
      .run(store.ownerId, a.id);
  },

  task_complete_occurrence(ctx, a) {
    const task = ctx.store.require<Task>('tasks', a.id);
    if (isUncompletable(task.content)) throw SyncError.forbidden('This task cannot be completed');
    if (task.checked) throw SyncError.forbidden('Task is already completed');
    completeOccurrence(ctx, task, a.due, a.resetSubtasks, completionTime(ctx.now, a.completedAt));
  },

  task_duplicate(ctx, a) {
    const { store } = ctx;
    const task = store.require<Task>('tasks', a.id);
    activeProject(store, task.projectId);
    assertTaskRoom(store, task.projectId, activeTreeSize(ctx, task));
    const placement = { projectId: task.projectId, sectionId: task.sectionId, parentId: task.parentId };
    const copy = copyTree(ctx, task, placement, keyRightAfter(store, task));
    ctx.log({
      objectType: 'task',
      objectId: copy.id,
      eventType: 'added',
      parentProjectId: copy.projectId,
      parentTaskId: copy.parentId,
      extraData: { content: copy.content, duplicatedFrom: task.id },
    });
    return { id: copy.id };
  },
};

function completeOccurrence(
  ctx: CommandContext,
  task: Task,
  nextDue: NonNullable<Task['due']>,
  resetSubtasks: boolean,
  completedAt: string,
): void {
  recordCompletion(ctx, task, completedAt);
  ctx.store.update('tasks', task.id, { due: nextDue });
  if (resetSubtasks) {
    for (const d of taskDescendants(ctx.store, task.id)) {
      if (d.checked) ctx.store.update('tasks', d.id, { checked: false, completedAt: null });
    }
  }
  ctx.log({
    objectType: 'task',
    objectId: task.id,
    eventType: 'completed',
    parentProjectId: task.projectId,
    parentTaskId: task.parentId,
    extraData: { content: task.content, dueDate: task.due?.date ?? null, nextDueDate: nextDue.date },
  });
}

/** Re-exported for section and project handlers. */
export { copyTree, pickCopyFields };
