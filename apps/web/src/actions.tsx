/**
 * Task actions shared by rows, menus, the multi-select toolbar and keyboard shortcuts.
 * Everything goes through `run`, which dispatches and offers Undo in a toast.
 */
import {
  addDays,
  compareDates,
  isUncompletable,
  keyAfter,
  keyBetween,
  LIMITS,
  makeDue,
  nextDue,
  parseDue,
  formatDate,
  parseRecurrence,
  type CivilDate,
  type CivilTime,
  type Due,
  type Duration,
  type Id,
  type LocalDateTime,
  type Priority,
  type Task,
} from '@todontist/core';
import { byOrder, dateContext, dueLocal, type DataState, type NewCommand } from '@todontist/client';
import { client } from './data.js';
import { monthShort, todayDate } from './format.js';
import { plainText } from './markdown.js';
import { withRepeatTime } from './repeat.js';
import { absoluteUrl } from './router.js';
import { confirmDialog } from './ui/dialog.js';
import { showToast } from './ui/toast.js';

export const state = (): DataState => client.getSnapshot().state;

/** Dispatches and shows an Undo toast (unless `toast: false`). Returns the created ids. */
export function run(
  cmds: NewCommand | NewCommand[],
  opts: { toast?: boolean | string; undo?: boolean } = {},
): (string | undefined)[] {
  const list = Array.isArray(cmds) ? cmds : [cmds];
  if (!list.length) return [];
  const { ids, undoId } = client.dispatch(list, { undo: opts.undo ?? true });
  if (opts.toast !== false && undoId) {
    const label = typeof opts.toast === 'string' ? opts.toast : (client.getSnapshot().undo?.label ?? 'Done');
    showToast({ message: label, action: { label: 'Undo', run: () => client.undo(undoId) }, undoId });
  }
  return ids;
}

const tasksOf = (ids: Id[]) => ids.map((id) => state().tasks[id]).filter((t): t is Task => !!t);

// ── Completion ──────────────────────────────────────────────────────────────

let audio: AudioContext | null = null;
export function chime(): void {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    for (const [i, f] of [880, 1320].entries()) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t + i * 0.07);
      g.gain.exponentialRampToValueAtTime(0.12, t + i * 0.07 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.07 + 0.25);
      o.connect(g).connect(audio.destination);
      o.start(t + i * 0.07);
      o.stop(t + i * 0.07 + 0.3);
    }
  } catch {
    // no audio: fine
  }
}

/**
 * Checks tasks off. Recurring tasks advance to their next date (unless `forever`), others complete
 * with their sub-tasks.
 */
export function completeTasks(ids: Id[], opts: { forever?: boolean } = {}): void {
  const tasks = tasksOf(ids).filter((t) => !isUncompletable(t.content) && !t.checked);
  if (!tasks.length) return;
  if (state().settings.completionSound) chime();
  const cmds: NewCommand[] = tasks.map((t) =>
    opts.forever || !t.due?.isRecurring
      ? { type: 'task_complete', args: { id: t.id } }
      : { type: 'task_close', args: { id: t.id } },
  );
  const recurring = tasks.length === 1 && tasks[0]!.due?.isRecurring && !opts.forever;
  run(cmds, {
    toast: recurring
      ? 'Completed · moved to the next date'
      : tasks.length > 1
        ? `${tasks.length} tasks completed`
        : 'Task completed',
  });
}

export function uncompleteTasks(ids: Id[]): void {
  run(ids.map((id) => ({ type: 'task_uncomplete', args: { id } }) as NewCommand));
}

// ── Dates ───────────────────────────────────────────────────────────────────

export type QuickDate = 'today' | 'tomorrow' | 'weekend' | 'next-week' | 'postpone' | 'none';

/** Due text for a one-off date: "Dec 20 2026 09:30" (always parseable, whatever the display format). */
export function dueString(at: LocalDateTime): string {
  const base = `${monthShort(at.date.m)} ${at.date.d} ${at.date.y}`;
  if (!at.time) return base;
  return `${base} ${String(at.time.h).padStart(2, '0')}:${String(at.time.mi).padStart(2, '0')}`;
}

/** A due on `date`, keeping the task's time of day and (for recurring tasks) its rule. */
export function dueOnDate(task: Pick<Task, 'due'> | null, date: CivilDate): Due {
  const s = state().settings;
  const cur = task?.due ? dueLocal(task.due, s.timezone) : null;
  const at: LocalDateTime = { date, time: cur?.time ?? null };
  if (task?.due?.isRecurring) return { ...makeDue(at, task.due.string, true), timezone: null };
  return makeDue(at, dueString(at), false);
}

/** The date a quick pick stands for, or null for "no date". */
export function quickDate(pick: QuickDate, task: Task | null, now = new Date()): Due | null {
  const s = state().settings;
  const today = todayDate(s, now);
  const ctx = dateContext(s, now);
  const fromText = (text: string) => {
    const r = parseDue(text, ctx);
    return r && 'due' in r ? (dueLocal(r.due, s.timezone)?.date ?? today) : today;
  };
  switch (pick) {
    case 'none':
      return null;
    case 'today':
      return dueOnDate(task, today);
    case 'tomorrow':
      return dueOnDate(task, addDays(today, 1));
    case 'weekend':
      return dueOnDate(task, fromText('this weekend'));
    case 'next-week':
      return dueOnDate(task, fromText('next week'));
    case 'postpone': {
      if (task?.due?.isRecurring) {
        try {
          const next = nextDue(task.due, now, ctx);
          if (next) return next;
        } catch {
          // fall through to +1 day
        }
      }
      const cur = task?.due ? dueLocal(task.due, s.timezone)?.date : null;
      const base = cur && compareDates(cur, today) >= 0 ? cur : today;
      return dueOnDate(task, addDays(base, 1));
    }
  }
}

export function scheduleTasks(ids: Id[], pick: QuickDate | Due | null): void {
  const cmds: NewCommand[] = tasksOf(ids).map((t) => ({
    type: 'task_update',
    args: {
      id: t.id,
      due: typeof pick === 'string' ? quickDate(pick, t) : pick,
    },
  }));
  run(cmds, { toast: pick === null || pick === 'none' ? 'Date removed' : 'Rescheduled' });
}

/** Parses typed date text ("fri 5pm", "every monday") into a due; null when it isn't a date. */
export function dueFromText(text: string): Due | null | 'clear' {
  const r = parseDue(text, dateContext(state().settings, new Date()));
  if (!r) return null;
  return 'clear' in r ? 'clear' : r.due;
}

/** A due at `date` and `time` (null = all day), keeping a recurring task's rule. */
export function dueAt(task: Pick<Task, 'due'>, date: CivilDate, time: CivilTime | null): Due {
  const at: LocalDateTime = { date, time };
  if (task.due?.isRecurring) {
    const text = withRepeatTime(task.due.string, time);
    const ok = parseRecurrence(text, dateContext(state().settings, new Date()));
    return makeDue(at, ok ? text : task.due.string, true);
  }
  return makeDue(at, dueString(at), false);
}

/**
 * Sets the time of day (null = all day), keeping each task's date (today when it has none) and,
 * for recurring tasks, the rule. `duration` undefined leaves it alone.
 */
export function setTaskTime(ids: Id[], time: CivilTime | null, duration?: Duration | null): void {
  const s = state().settings;
  const now = new Date();
  const ctx = dateContext(s, now);
  const today = todayDate(s, now);
  const cmds: NewCommand[] = tasksOf(ids).map((t) => {
    const cur = dueLocal(t.due, s.timezone);
    const at: LocalDateTime = { date: cur?.date ?? today, time };
    let due: Due;
    if (t.due?.isRecurring) {
      const text = withRepeatTime(t.due.string, time);
      due = parseRecurrence(text, ctx) ? makeDue(at, text, true) : makeDue(at, t.due.string, true);
    } else due = makeDue(at, dueString(at), false);
    return {
      type: 'task_update',
      args: { id: t.id, due, ...(duration !== undefined ? { duration } : {}) },
    } as NewCommand;
  });
  run(cmds, { toast: time ? 'Time set' : 'Time removed' });
}

/**
 * Makes tasks repeat with the text `repeatFor(task)` returns (from its first occurrence), or
 * stops them repeating (null) while keeping their current date.
 */
export function setTaskRepeat(ids: Id[], repeatFor: ((t: Task) => string) | null): boolean {
  const s = state().settings;
  const ctx = dateContext(s, new Date());
  const cmds: NewCommand[] = [];
  for (const t of tasksOf(ids)) {
    let due: Due | null;
    if (!repeatFor) {
      const cur = dueLocal(t.due, s.timezone);
      due = cur ? makeDue(cur, dueString(cur), false) : null;
    } else {
      const r = parseDue(repeatFor(t), ctx);
      if (!r || !('due' in r) || !r.due.isRecurring) {
        showToast({ message: 'That repeat has no upcoming dates', tone: 'error' });
        return false;
      }
      due = r.due;
    }
    cmds.push({ type: 'task_update', args: { id: t.id, due } });
  }
  run(cmds, { toast: repeatFor ? 'Repeat set' : 'Repeat removed' });
  return true;
}

export function setDeadline(ids: Id[], date: CivilDate | null): void {
  run(
    tasksOf(ids).map(
      (t) =>
        ({
          type: 'task_update',
          args: { id: t.id, deadline: date ? { date: formatDate(date) } : null },
        }) as NewCommand,
    ),
    { toast: date ? 'Deadline set' : 'Deadline removed' },
  );
}

// ── Fields ──────────────────────────────────────────────────────────────────

export function setPriority(ids: Id[], priority: Priority): void {
  run(
    tasksOf(ids).map((t) => ({ type: 'task_update', args: { id: t.id, priority } }) as NewCommand),
    {
      toast: `Priority set to p${priority}`,
    },
  );
}

export function setLabels(id: Id, labels: string[]): void {
  run({ type: 'task_update', args: { id, labels } }, { toast: false });
}

export function toggleLabel(ids: Id[], label: string): void {
  const tasks = tasksOf(ids);
  const lower = label.toLowerCase();
  const allHave = tasks.every((t) => t.labels.some((l) => l.toLowerCase() === lower));
  run(
    tasks.map((t) => ({
      type: 'task_update',
      args: {
        id: t.id,
        labels: allHave
          ? t.labels.filter((l) => l.toLowerCase() !== lower)
          : t.labels.some((l) => l.toLowerCase() === lower)
            ? t.labels
            : [...t.labels, label],
      },
    })) as NewCommand[],
    { toast: allHave ? `Removed %${label}` : `Added %${label}` },
  );
}

// ── Moving ──────────────────────────────────────────────────────────────────

export type Destination = { projectId: Id } | { sectionId: Id } | { parentId: Id };

export function moveTasks(ids: Id[], dest: Destination): void {
  // Only move the top-most selected tasks; their sub-trees come along.
  const set = new Set(ids);
  const tasks = tasksOf(ids).filter((t) => !t.parentId || !hasAncestorIn(t, set));
  run(
    tasks.map((t) => ({ type: 'task_move', args: { id: t.id, ...dest } }) as NewCommand),
    {
      toast: tasks.length > 1 ? `${tasks.length} tasks moved` : 'Task moved',
    },
  );
}

function hasAncestorIn(t: Task, set: Set<Id>): boolean {
  const s = state();
  let p = t.parentId ? s.tasks[t.parentId] : undefined;
  while (p) {
    if (set.has(p.id)) return true;
    p = p.parentId ? s.tasks[p.parentId] : undefined;
  }
  return false;
}

/** Siblings of a task (same project, section and parent), active only, in order. */
export function siblingsOf(t: Pick<Task, 'projectId' | 'sectionId' | 'parentId'>): Task[] {
  return Object.values(state().tasks)
    .filter(
      (x) =>
        !x.checked && x.projectId === t.projectId && x.sectionId === t.sectionId && x.parentId === t.parentId,
    )
    .sort(byOrder);
}

export function childrenOf(id: Id, includeChecked = false): Task[] {
  return Object.values(state().tasks)
    .filter((x) => x.parentId === id && (includeChecked || !x.checked))
    .sort(byOrder);
}

export function depthOf(t: Task): number {
  let d = 0;
  let p = t.parentId ? state().tasks[t.parentId] : undefined;
  while (p) {
    d++;
    p = p.parentId ? state().tasks[p.parentId] : undefined;
  }
  return d;
}

/** Height of a task's sub-tree (0 = no children). */
export function subtreeHeight(id: Id): number {
  const kids = childrenOf(id, true);
  return kids.length ? 1 + Math.max(...kids.map((k) => subtreeHeight(k.id))) : 0;
}

/** Makes a task a sub-task of the sibling above it. */
export function indentTask(id: Id): boolean {
  const t = state().tasks[id];
  if (!t) return false;
  const sibs = siblingsOf(t);
  const i = sibs.findIndex((x) => x.id === id);
  const above = sibs[i - 1];
  if (!above) return false;
  if (depthOf(above) + 1 + subtreeHeight(id) > LIMITS.maxSubtaskDepth) {
    showToast({ message: 'Sub-tasks can only go 4 levels deep', tone: 'error' });
    return false;
  }
  const last = childrenOf(above.id).at(-1);
  run(
    { type: 'task_move', args: { id, parentId: above.id, orderKey: keyAfter(last?.orderKey) } },
    { toast: false },
  );
  if (above.isCollapsed)
    run({ type: 'task_update', args: { id: above.id, isCollapsed: false } }, { toast: false, undo: false });
  return true;
}

/** Moves a sub-task up one level, right below its former parent. */
export function outdentTask(id: Id): boolean {
  const t = state().tasks[id];
  if (!t?.parentId) return false;
  const parent = state().tasks[t.parentId];
  if (!parent) return false;
  const sibs = siblingsOf(parent);
  const i = sibs.findIndex((x) => x.id === parent.id);
  const orderKey = keyBetween(parent.orderKey, sibs[i + 1]?.orderKey ?? null);
  const dest: Destination = parent.parentId
    ? { parentId: parent.parentId }
    : parent.sectionId
      ? { sectionId: parent.sectionId }
      : { projectId: parent.projectId };
  run({ type: 'task_move', args: { id, ...dest, orderKey } } as NewCommand, { toast: false });
  return true;
}

export function toggleCollapsed(id: Id): void {
  const t = state().tasks[id];
  if (!t || !childrenOf(id).length) return;
  run({ type: 'task_update', args: { id, isCollapsed: !t.isCollapsed } }, { toast: false, undo: false });
}

// ── Other ───────────────────────────────────────────────────────────────────

export function duplicateTasks(ids: Id[]): void {
  run(
    ids.map((id) => ({ type: 'task_duplicate', args: { id } }) as NewCommand),
    {
      toast: ids.length > 1 ? `${ids.length} tasks duplicated` : 'Task duplicated',
    },
  );
}

export async function deleteTasks(ids: Id[], opts: { confirm?: boolean } = {}): Promise<boolean> {
  const tasks = tasksOf(ids);
  if (!tasks.length) return false;
  if (opts.confirm !== false) {
    const ok = await confirmDialog({
      title: tasks.length > 1 ? `Delete ${tasks.length} tasks?` : 'Delete task?',
      body:
        tasks.length > 1 ? (
          'They will be deleted with their sub-tasks and comments.'
        ) : (
          <>
            <strong>{plainText(tasks[0]!.content)}</strong> will be deleted with its sub-tasks and comments.
          </>
        ),
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return false;
  }
  run(
    tasks.map((t) => ({ type: 'task_delete', args: { id: t.id } }) as NewCommand),
    {
      toast: tasks.length > 1 ? `${tasks.length} tasks deleted` : 'Task deleted',
    },
  );
  return true;
}

export async function copyText(text: string, message = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast({ message });
  } catch {
    showToast({ message: 'Couldn’t copy to the clipboard', tone: 'error' });
  }
}

export const copyTaskLink = (id: Id) => copyText(absoluteUrl({ name: 'task', id }), 'Link copied');

/** The task and its open sub-tasks as a markdown list. */
export function taskAsMarkdown(id: Id, depth = 0): string {
  const t = state().tasks[id];
  if (!t) return '';
  const line = `${'  '.repeat(depth)}- [${t.checked ? 'x' : ' '}] ${t.content}`;
  return [line, ...childrenOf(id).map((c) => taskAsMarkdown(c.id, depth + 1))].join('\n');
}

export const copyTaskMarkdown = (ids: Id[]) =>
  copyText(ids.map((id) => taskAsMarkdown(id)).join('\n'), 'Copied as Markdown');
