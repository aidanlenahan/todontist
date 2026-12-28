/**
 * Keyboard focus ("the task the cursor is on") and multi-selection. Visible order comes from the DOM
 * (`[data-task-id]` rows inside #main), so every view gets J/K and Shift-click ranges for free.
 */
import { useSyncExternalStore } from 'react';
import type { Id } from '@todontist/core';

interface SelectionState {
  focused: Id | null;
  selected: ReadonlySet<Id>;
  anchor: Id | null;
  /** A task being edited inline (only one at a time). */
  editing: Id | null;
}

let s: SelectionState = { focused: null, selected: new Set(), anchor: null, editing: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<SelectionState>) => {
  s = { ...s, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const getSelection = () => s;
export const useSelection = () => useSyncExternalStore(subscribe, getSelection);
/** One task's part of it, so moving the cursor only redraws the rows it left and entered. */
export const useTaskSelection = (id: Id) => ({
  focused: useSyncExternalStore(subscribe, () => s.focused === id),
  selected: useSyncExternalStore(subscribe, () => s.selected.has(id)),
  editing: useSyncExternalStore(subscribe, () => s.editing === id),
});

export function visibleTaskIds(): Id[] {
  const main = document.getElementById('main');
  if (!main) return [];
  return [...main.querySelectorAll<HTMLElement>('[data-task-id]')].map((el) => el.dataset.taskId!);
}

function scrollIntoView(id: Id) {
  document
    .querySelector<HTMLElement>(`#main [data-task-id="${CSS.escape(id)}"]`)
    ?.scrollIntoView({ block: 'nearest' });
}

export function focusTask(id: Id | null, opts: { domFocus?: boolean } = {}): void {
  set({ focused: id });
  if (id) {
    scrollIntoView(id);
    if (opts.domFocus)
      document.querySelector<HTMLElement>(`#main [data-task-id="${CSS.escape(id)}"] .task-main`)?.focus();
  }
}

/** Moves the cursor by `delta` rows (J/K). */
export function moveFocus(delta: number): void {
  const ids = visibleTaskIds();
  if (!ids.length) return;
  const i = s.focused ? ids.indexOf(s.focused) : -1;
  const next = i < 0 ? (delta > 0 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, i + delta));
  focusTask(ids[next]!, { domFocus: true });
}

export function toggleSelect(id: Id): void {
  const sel = new Set(s.selected);
  if (sel.has(id)) sel.delete(id);
  else sel.add(id);
  set({ selected: sel, anchor: id, focused: id });
}

export function rangeSelect(id: Id): void {
  const ids = visibleTaskIds();
  const a = s.anchor ? ids.indexOf(s.anchor) : -1;
  const b = ids.indexOf(id);
  if (a < 0 || b < 0) return toggleSelect(id);
  const sel = new Set(s.selected);
  for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) sel.add(x);
  set({ selected: sel, focused: id });
}

export function clearSelection(): void {
  if (s.selected.size) set({ selected: new Set(), anchor: null });
}

/** Ids an action applies to: the selection if the task is in it (or no task given), else the task. */
export function targetIds(id?: Id | null): Id[] {
  if (s.selected.size && (!id || s.selected.has(id))) return [...s.selected];
  const one = id ?? s.focused;
  return one ? [one] : [];
}

export function setEditing(id: Id | null): void {
  set({ editing: id });
}

/** Drops ids that no longer exist (after deletes or completes). */
export function pruneSelection(exists: (id: Id) => boolean): void {
  const kept = [...s.selected].filter(exists);
  const focused = s.focused && exists(s.focused) ? s.focused : null;
  if (kept.length !== s.selected.size || focused !== s.focused) set({ selected: new Set(kept), focused });
}
