/** Task shortcuts (keymap.ts, scope "list"): they act on the focused task, or on the selection when there is one. */
import type { Priority } from '@todontist/core';
import {
  completeTasks,
  copyTaskLink,
  deleteTasks,
  indentTask,
  outdentTask,
  scheduleTasks,
  setPriority,
  state,
  toggleCollapsed,
} from '../actions.js';
import { useShortcuts } from '../keymap.js';
import { openTask } from '../router.js';
import {
  clearSelection,
  getSelection,
  moveFocus,
  setEditing,
  targetIds,
  toggleSelect,
  visibleTaskIds,
} from '../selection.js';
import { openTaskPopover, requestInlineAdd, type TaskPopoverKind } from './TaskMenu.js';

function rowEl(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#main [data-task-id="${CSS.escape(id)}"]`);
}

export function useTaskKeys(): void {
  /** The focused task (only while its row is on screen) and the tasks an action applies to. */
  const ctx = () => {
    const sel = getSelection();
    const focused = sel.focused && rowEl(sel.focused) ? sel.focused : null;
    return { sel, focused, ids: targetIds(focused) };
  };
  const popover = (kind: TaskPopoverKind) => {
    const { focused, ids } = ctx();
    const anchorId = focused ?? ids[0];
    const el = anchorId ? rowEl(anchorId) : null;
    if (!el || !ids.length) return false;
    openTaskPopover(kind, el.querySelector<HTMLElement>('.task-main') ?? el, ids);
    return true;
  };
  /** Runs `fn` on the target tasks, or passes the key on when there are none. */
  const onIds = (fn: (ids: string[]) => void) => () => {
    const { ids } = ctx();
    if (!ids.length) return false;
    fn(ids);
    return true;
  };
  const onFocused = (fn: (id: string) => void) => () => {
    const { focused } = ctx();
    if (!focused) return false;
    fn(focused);
    return true;
  };
  // Arrows only move the cursor once a task has it, so they still scroll the page otherwise.
  const move = (delta: number) => (e: KeyboardEvent) => {
    if (!visibleTaskIds().length) return false;
    if (e.key.startsWith('Arrow') && !ctx().focused) return false;
    moveFocus(delta);
    return true;
  };

  useShortcuts({
    'task-down': move(1),
    'task-up': move(-1),
    'task-add-bottom': () => requestInlineAdd({}),
    'task-add-top': () => requestInlineAdd({ top: true }),
    'task-clear-selection': () => {
      if (!getSelection().selected.size) return false;
      clearSelection();
      return true;
    },
    'task-open': onFocused(openTask),
    'task-edit': onFocused(setEditing),
    'task-complete': onIds(completeTasks),
    'task-toggle-subtasks': onFocused(toggleCollapsed),
    'task-schedule': () => popover('schedule'),
    'task-unschedule': onIds((ids) => scheduleTasks(ids, 'none')),
    'task-p1': onIds((ids) => setPriority(ids, 1 as Priority)),
    'task-p2': onIds((ids) => setPriority(ids, 2 as Priority)),
    'task-p3': onIds((ids) => setPriority(ids, 3 as Priority)),
    'task-p4': onIds((ids) => setPriority(ids, 4 as Priority)),
    'task-priority': () => popover('priority'),
    'task-labels': () => popover('labels'),
    'task-move': () => popover('move'),
    'task-more': () => popover('menu'),
    'task-select': onFocused(toggleSelect),
    'task-delete': onIds((ids) => void deleteTasks(ids)),
    'task-copy-link': onFocused((id) => void copyTaskLink(id)),
    'task-indent': onFocused(indentTask),
    'task-outdent': onFocused(outdentTask),
    'task-comment': onFocused((id) => {
      openTask(id);
      focusWhenReady('.task-modal .composer textarea');
    }),
    'task-toolbar': () => {
      const first = document.querySelector<HTMLElement>('.selbar button');
      if (!first) return false;
      first.focus();
      return true;
    },
  });
}

/** Focuses an element that is about to render (e.g. inside a dialog that is opening). */
function focusWhenReady(selector: string, tries = 20): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (el) {
    el.focus();
    return;
  }
  if (tries > 0) setTimeout(() => focusWhenReady(selector, tries - 1), 50);
}

/** Previous/next task in the list under the open task modal (Ctrl+↑/↓). */
export function adjacentTask(id: string, delta: number): string | null {
  const ids = visibleTaskIds();
  const i = ids.indexOf(id);
  if (i < 0) return null;
  const next = ids[i + delta];
  return next && state().tasks[next] ? next : null;
}
