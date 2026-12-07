/** Task shortcuts (inventory §7): they act on the focused task, or on the selection when there is one. */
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
import { combo, isTyping, useKeys } from '../keyboard.js';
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
  useKeys((e) => {
    if (isTyping(e)) return false;
    const k = combo(e);
    const sel = getSelection();
    // The cursor only counts while its row is on screen.
    const focused = sel.focused && rowEl(sel.focused) ? sel.focused : null;
    const ids = targetIds(focused);
    const popover = (kind: TaskPopoverKind) => {
      const anchorId = focused ?? ids[0];
      const el = anchorId ? rowEl(anchorId) : null;
      if (!el || !ids.length) return false;
      openTaskPopover(kind, el.querySelector<HTMLElement>('.task-main') ?? el, ids);
      return true;
    };

    const hasRows = visibleTaskIds().length > 0;
    switch (k) {
      // Arrows only move the cursor once a task has it, so they still scroll the page otherwise.
      case 'j':
      case 'ArrowDown':
        if (!hasRows || (k === 'ArrowDown' && !focused)) return false;
        moveFocus(1);
        return true;
      case 'k':
      case 'ArrowUp':
        if (!hasRows || (k === 'ArrowUp' && !focused)) return false;
        moveFocus(-1);
        return true;
      case 'a':
        requestInlineAdd({});
        return true;
      case 'shift+a':
        requestInlineAdd({ top: true });
        return true;
      case 'Escape':
        if (sel.selected.size) {
          clearSelection();
          return true;
        }
        return false;
    }
    if (!ids.length) return false;
    switch (k) {
      case 'Enter':
        if (!focused) return false;
        openTask(focused);
        return true;
      case 'ctrl+e':
        if (!focused) return false;
        setEditing(focused);
        return true;
      case 'e':
        completeTasks(ids);
        return true;
      case 'shift+e':
        if (focused) toggleCollapsed(focused);
        return true;
      case 't':
        return popover('schedule');
      case 'shift+t':
        scheduleTasks(ids, 'none');
        return true;
      case '1':
      case '2':
      case '3':
      case '4':
        setPriority(ids, Number(k) as Priority);
        return true;
      case 'y':
        return popover('priority');
      case 'l':
      case '@':
      case 'shift+@':
        return popover('labels');
      case 'v':
        return popover('move');
      case '.':
        return popover('menu');
      case 'x':
        if (!focused) return false;
        toggleSelect(focused);
        return true;
      case 'shift+Delete':
      case 'shift+Backspace':
        void deleteTasks(ids);
        return true;
      case 'ctrl+shift+c':
        if (!focused) return false;
        void copyTaskLink(focused);
        return true;
      case 'ctrl+]':
        if (!focused) return false;
        indentTask(focused);
        return true;
      case 'ctrl+[':
        if (!focused) return false;
        outdentTask(focused);
        return true;
    }
    return false;
  });
}

/** Previous/next task in the list under the open task modal (Ctrl+↑/↓). */
export function adjacentTask(id: string, delta: number): string | null {
  const ids = visibleTaskIds();
  const i = ids.indexOf(id);
  if (i < 0) return null;
  const next = ids[i + delta];
  return next && state().tasks[next] ? next : null;
}
