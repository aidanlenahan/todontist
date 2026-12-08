/**
 * The task context menu (right-click, `.`, the ⋯ button) and a single host for the task popovers
 * (schedule, move, priority, labels) so any row, toolbar or shortcut can open them.
 */
import { useSyncExternalStore } from 'react';
import { isUncompletable, keyBetween, type Id } from '@todontist/core';
import {
  childrenOf,
  completeTasks,
  copyTaskLink,
  copyTaskMarkdown,
  deleteTasks,
  duplicateTasks,
  indentTask,
  outdentTask,
  scheduleTasks,
  siblingsOf,
  state,
  uncompleteTasks,
} from '../actions.js';
import { shortcutText } from '../keymap.js';
import { openTask } from '../router.js';
import { getSelection } from '../selection.js';
import { Menu, type Anchor, type MenuEntry } from '../ui/popover.js';
import { LabelPopover, MovePopover, PriorityPopover } from './pickers.js';
import { SchedulePopover } from './Scheduler.js';

export type TaskPopoverKind = 'menu' | 'schedule' | 'deadline' | 'move' | 'priority' | 'labels';

interface Open {
  kind: TaskPopoverKind;
  anchor: Anchor;
  ids: Id[];
}

let open: Open | null = null;
const listeners = new Set<() => void>();
const set = (o: Open | null) => {
  open = o;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function openTaskPopover(kind: TaskPopoverKind, anchor: Anchor, ids: Id[]): void {
  if (!ids.length) return;
  // Re-anchor to something stable if the element is about to re-render.
  set({ kind, anchor, ids });
}
export const closeTaskPopover = () => set(null);

/** Where inline add should open (set by "Add task above/below"). */
export interface InlineAddRequest {
  /** A / Shift+A: at the end (or top) of the first list on screen. */
  top?: boolean;
  afterId?: Id;
  beforeId?: Id;
  parentId?: Id;
}
let addReq: InlineAddRequest | null = null;
const addListeners = new Set<() => void>();
export function requestInlineAdd(r: InlineAddRequest | null): void {
  addReq = r;
  addListeners.forEach((l) => l());
}
export const useInlineAddRequest = () =>
  useSyncExternalStore(
    (l) => {
      addListeners.add(l);
      return () => addListeners.delete(l);
    },
    () => addReq,
  );

export function TaskPopoverHost() {
  const o = useSyncExternalStore(subscribe, () => open);
  if (!o) return null;
  const close = closeTaskPopover;
  const first = state().tasks[o.ids[0]!];
  switch (o.kind) {
    case 'menu':
      return (
        <Menu anchor={o.anchor} onClose={close} label="Task actions" items={menuItems(o.ids, o.anchor)} />
      );
    case 'schedule':
      return <SchedulePopover anchor={o.anchor} ids={o.ids} onClose={close} />;
    case 'deadline':
      return <SchedulePopover anchor={o.anchor} ids={o.ids} onClose={close} mode="deadline" />;
    case 'move':
      return <MovePopover anchor={o.anchor} ids={o.ids} onClose={close} />;
    case 'priority':
      return (
        <PriorityPopover
          anchor={o.anchor}
          ids={o.ids}
          current={o.ids.length === 1 ? first?.priority : undefined}
          onClose={close}
        />
      );
    case 'labels':
      return <LabelPopover anchor={o.anchor} ids={o.ids} onClose={close} />;
  }
}

function menuItems(ids: Id[], anchor: Anchor): MenuEntry[] {
  const s = state();
  const tasks = ids.map((id) => s.tasks[id]).filter((t) => !!t);
  const one = tasks.length === 1 ? tasks[0]! : null;
  const reopen = (kind: TaskPopoverKind) => () => setTimeout(() => openTaskPopover(kind, anchor, ids), 0);
  const items: MenuEntry[] = [];
  if (one) {
    items.push(
      { label: 'Open', icon: 'external', hint: shortcutText('task-open'), onSelect: () => openTask(one.id) },
      {
        label: 'Add task above',
        icon: 'up',
        onSelect: () => requestInlineAdd({ beforeId: one.id }),
      },
      {
        label: 'Add task below',
        icon: 'down',
        onSelect: () => requestInlineAdd({ afterId: one.id }),
      },
      { label: 'Add sub-task', icon: 'subtasks', onSelect: () => requestInlineAdd({ parentId: one.id }) },
      'separator',
    );
  }
  items.push(
    { heading: 'Date' },
    { label: 'Today', icon: 'today', onSelect: () => scheduleTasks(ids, 'today') },
    { label: 'Tomorrow', icon: 'sun', onSelect: () => scheduleTasks(ids, 'tomorrow') },
    { label: 'This weekend', icon: 'calendar', onSelect: () => scheduleTasks(ids, 'weekend') },
    { label: 'Next week', icon: 'upcoming', onSelect: () => scheduleTasks(ids, 'next-week') },
    { label: 'Postpone', icon: 'chevronRight', onSelect: () => scheduleTasks(ids, 'postpone') },
    {
      label: 'No date',
      icon: 'close',
      hint: shortcutText('task-unschedule'),
      onSelect: () => scheduleTasks(ids, 'none'),
    },
    {
      label: 'Pick a date…',
      icon: 'calendar',
      hint: shortcutText('task-schedule'),
      onSelect: reopen('schedule'),
    },
    { label: 'Deadline…', icon: 'deadline', onSelect: reopen('deadline') },
    'separator',
    { label: 'Priority…', icon: 'flag', hint: shortcutText('task-priority'), onSelect: reopen('priority') },
    { label: 'Labels…', icon: 'label', hint: shortcutText('task-labels'), onSelect: reopen('labels') },
    { label: 'Move to…', icon: 'move', hint: shortcutText('task-move'), onSelect: reopen('move') },
    'separator',
  );
  if (one) {
    const sibs = siblingsOf(one);
    const canIndent = sibs.findIndex((x) => x.id === one.id) > 0;
    items.push(
      {
        label: 'Indent',
        icon: 'indent',
        hint: shortcutText('task-indent'),
        disabled: !canIndent,
        onSelect: () => indentTask(one.id),
      },
      {
        label: 'Outdent',
        icon: 'outdent',
        hint: shortcutText('task-outdent'),
        disabled: !one.parentId,
        onSelect: () => outdentTask(one.id),
      },
    );
  }
  items.push(
    { label: 'Duplicate', icon: 'copy', onSelect: () => duplicateTasks(ids) },
    ...(one
      ? [
          {
            label: 'Copy link',
            icon: 'link' as const,
            hint: shortcutText('task-copy-link'),
            onSelect: () => void copyTaskLink(one.id),
          },
        ]
      : []),
    { label: 'Copy as Markdown', icon: 'copy', onSelect: () => void copyTaskMarkdown(ids) },
  );
  const completable = tasks.filter((t) => !isUncompletable(t.content));
  if (completable.length) {
    items.push('separator');
    if (completable.every((t) => t.checked)) {
      items.push({
        label: 'Reopen',
        icon: 'done',
        onSelect: () => uncompleteTasks(completable.map((t) => t.id)),
      });
    } else {
      items.push({
        label: 'Complete',
        icon: 'done',
        hint: shortcutText('task-complete'),
        onSelect: () => completeTasks(completable.map((t) => t.id)),
      });
      if (completable.some((t) => t.due?.isRecurring))
        items.push({
          label: 'Complete forever',
          icon: 'done',
          onSelect: () =>
            completeTasks(
              completable.map((t) => t.id),
              { forever: true },
            ),
        });
    }
  }
  items.push({
    label: 'Delete',
    icon: 'trash',
    danger: true,
    hint: shortcutText('task-delete'),
    onSelect: () => void deleteTasks(ids),
  });
  return items;
}

/** Ids the menu should act on for a row: the selection when the row is part of it. */
export function menuTargets(id: Id): Id[] {
  const sel = getSelection().selected;
  return sel.size && sel.has(id) ? [...sel] : [id];
}

/** An order key for a new task right before/after `id` among its siblings. */
export function keyNextTo(
  id: Id,
  where: 'before' | 'after',
): { orderKey: string; place: { projectId: Id; sectionId: Id | null; parentId: Id | null } } | null {
  const t = state().tasks[id];
  if (!t) return null;
  const sibs = siblingsOf(t);
  const i = sibs.findIndex((x) => x.id === id);
  const orderKey =
    where === 'before'
      ? keyBetween(sibs[i - 1]?.orderKey ?? null, t.orderKey)
      : keyBetween(t.orderKey, sibs[i + 1]?.orderKey ?? null);
  return { orderKey, place: { projectId: t.projectId, sectionId: t.sectionId, parentId: t.parentId } };
}

export { childrenOf };
