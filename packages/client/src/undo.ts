/**
 * Undo: for each undoable action we remember the commands it sent and the commands that reverse it.
 * If the action's commands haven't reached the server yet they are simply dropped from the queue
 * (deletes are held back for a grace period so this is the usual case); otherwise the inverse is sent.
 */
import type { CommandType } from '@todontist/sync';
import type { NewCommand } from './reducer.js';
import { taskDescendants, Draft } from './reducer.js';
import type { DataState } from './state.js';

export interface UndoEntry {
  id: string;
  label: string;
  uuids: string[];
  /** null: can only be undone while the commands are still queued. */
  inverse: NewCommand[] | null;
}

export const DELETE_TYPES = new Set<CommandType>([
  'task_delete',
  'project_delete',
  'section_delete',
  'label_delete',
  'filter_delete',
  'reminder_delete',
  'comment_delete',
]);

const LABELS: Partial<Record<CommandType, string>> = {
  task_add: 'Task added',
  task_update: 'Task updated',
  task_move: 'Task moved',
  task_delete: 'Task deleted',
  task_complete: 'Task completed',
  task_close: 'Task completed',
  task_complete_occurrence: 'Task completed',
  task_uncomplete: 'Task reopened',
  task_duplicate: 'Task duplicated',
  project_add: 'Project added',
  project_update: 'Project updated',
  project_move: 'Project moved',
  project_archive: 'Project archived',
  project_unarchive: 'Project unarchived',
  project_delete: 'Project deleted',
  section_add: 'Section added',
  section_update: 'Section updated',
  section_move: 'Section moved',
  section_archive: 'Section archived',
  section_delete: 'Section deleted',
  label_add: 'Label added',
  label_update: 'Label updated',
  label_delete: 'Label deleted',
  filter_add: 'Filter added',
  filter_update: 'Filter updated',
  filter_delete: 'Filter deleted',
  reminder_add: 'Reminder added',
  reminder_delete: 'Reminder deleted',
  comment_add: 'Comment added',
  comment_delete: 'Comment deleted',
  settings_update: 'Settings changed',
};

export const undoLabel = (cmds: NewCommand[]) =>
  cmds.length === 1 ? (LABELS[cmds[0]!.type] ?? 'Change') : `${cmds.length} changes`;

const DELETE_FOR: Partial<Record<CommandType, CommandType>> = {
  task_add: 'task_delete',
  task_duplicate: 'task_delete',
  project_add: 'project_delete',
  section_add: 'section_delete',
  label_add: 'label_delete',
  filter_add: 'filter_delete',
  reminder_add: 'reminder_delete',
  comment_add: 'comment_delete',
};

const UPDATE_TABLE: Partial<Record<CommandType, keyof DataState>> = {
  task_update: 'tasks',
  project_update: 'projects',
  section_update: 'sections',
  label_update: 'labels',
  filter_update: 'filters',
  reminder_update: 'reminders',
  comment_update: 'comments',
};

const cmd = (type: CommandType, args: Record<string, unknown>) => ({ type, args }) as NewCommand;

/** Commands that reverse `c` given the state just before it; null if it can't be reversed by commands. */
export function inverseOf(state: DataState, c: NewCommand & { tempId?: string }): NewCommand[] | null {
  const a = c.args as Record<string, unknown>;
  const id = a.id as string;

  const del = DELETE_FOR[c.type];
  if (del) return c.tempId ? [cmd(del, { id: c.tempId })] : null;

  const table = UPDATE_TABLE[c.type];
  if (table) {
    const row = (state[table] as unknown as Record<string, Record<string, unknown>>)[id];
    if (!row) return null;
    const old: Record<string, unknown> = { id };
    for (const k of Object.keys(a)) if (k !== 'id') old[k] = row[k] ?? null;
    return [cmd(c.type, old)];
  }

  switch (c.type) {
    case 'task_move': {
      const t = state.tasks[id];
      if (!t) return null;
      const dest = t.parentId
        ? { parentId: t.parentId }
        : t.sectionId
          ? { sectionId: t.sectionId }
          : { projectId: t.projectId };
      return [cmd('task_move', { id, ...dest, orderKey: t.orderKey })];
    }
    case 'project_move': {
      const p = state.projects[id];
      return p ? [cmd('project_move', { id, parentId: p.parentId, orderKey: p.orderKey })] : null;
    }
    case 'section_move': {
      const s = state.sections[id];
      return s ? [cmd('section_move', { id, projectId: s.projectId })] : null;
    }
    case 'task_complete':
    case 'task_close': {
      const t = state.tasks[id];
      if (!t) return null;
      if (c.type === 'task_close' && t.due?.isRecurring)
        return [cmd('task_update', { id, due: t.due }), cmd('task_revert_occurrence', { id })];
      const d = new Draft(state, '');
      // Reopen, then put each task back where it was (reopening alone adds it at the end).
      return [t, ...taskDescendants(d, id)]
        .filter((x) => !x.checked)
        .flatMap((x) => [
          cmd('task_uncomplete', { id: x.id }),
          cmd('task_update', { id: x.id, orderKey: x.orderKey }),
        ]);
    }
    case 'task_complete_occurrence': {
      const t = state.tasks[id];
      return t ? [cmd('task_update', { id, due: t.due }), cmd('task_revert_occurrence', { id })] : null;
    }
    case 'task_uncomplete':
      return state.tasks[id]?.checked ? [cmd('task_complete', { id })] : [];
    case 'project_archive':
      return [cmd('project_unarchive', { id })];
    case 'project_unarchive':
      return [cmd('project_archive', { id })];
    case 'section_archive': {
      const reopen = Object.values(state.tasks)
        .filter((t) => t.sectionId === id && !t.checked)
        .map((t) => cmd('task_uncomplete', { id: t.id }));
      return [cmd('section_unarchive', { id }), ...reopen];
    }
    case 'settings_update': {
      const old: Record<string, unknown> = {};
      const cur = state.settings as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(a)) {
        const was = cur[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && was && typeof was === 'object') {
          old[k] = Object.fromEntries(
            Object.keys(v).map((sub) => [sub, (was as Record<string, unknown>)[sub]]),
          );
        } else old[k] = was;
      }
      return [cmd('settings_update', old)];
    }
    case 'view_options_set': {
      const prev = Object.values(state.viewOptions).find((v) => v.viewKey === a.viewKey);
      return [
        prev
          ? cmd('view_options_set', { viewKey: a.viewKey, options: prev.options })
          : cmd('view_options_delete', { viewKey: a.viewKey }),
      ];
    }
    case 'view_options_delete': {
      const prev = Object.values(state.viewOptions).find((v) => v.viewKey === a.viewKey);
      return prev ? [cmd('view_options_set', { viewKey: a.viewKey, options: prev.options })] : [];
    }
    default:
      return null; // deletes and duplicates: undo only while still queued
  }
}
