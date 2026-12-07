/**
 * Grouping and sorting for the Display menu, plus what dropping a task into a group means
 * (board columns and list groups both use it). Pure: everything it needs comes in through `ctx`.
 */
import {
  addDays,
  compareDates,
  compareKeys,
  dayNumber,
  formatDate,
  minutesOf,
  parseDueDate,
  type CivilDate,
  type Id,
  type Label,
  type Priority,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import { dueLocal } from '@todontist/client';
import { dayHeading, type DateFormat } from '../format.js';
import type { QuickAddDefaults } from '../ui-state.js';
import type { Projection } from '../dnd.js';
import type { GroupBy, SortBy } from './options.js';

/** What a task gets when it's dropped into a group. null: the group doesn't take drops. */
export type DropTarget =
  | { kind: 'date'; date: string | null }
  | { kind: 'deadline'; date: string | null }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'label'; label: string | null }
  | { kind: 'project'; projectId: Id }
  | { kind: 'section'; projectId: Id; sectionId: Id | null };

export interface Bucket {
  key: string;
  title: string;
  tasks: Task[];
  drop: DropTarget | null;
  add?: QuickAddDefaults;
  /** A color dot for the column/group (projects, labels, priorities). */
  color?: string;
}

export interface ArrangeCtx {
  timezone: string;
  dateFormat: DateFormat;
  today: CivilDate;
  projects: Record<Id, Project>;
  /** Projects in sidebar order (for grouping by project). */
  projectOrder: Id[];
  labels: Label[];
}

const PRIO_COLOR: Record<Priority, string> = {
  1: 'var(--p1)',
  2: 'var(--p2)',
  3: 'var(--p3)',
  4: 'var(--p4)',
};

const dateOf = (t: Task, tz: string) => dueLocal(t.due, tz)?.date ?? null;
const deadlineOf = (t: Task) => (t.deadline ? (parseDueDate(t.deadline.date)?.local.date ?? null) : null);

function byDate(
  tasks: Task[],
  ctx: ArrangeCtx,
  get: (t: Task) => CivilDate | null,
  kind: 'date' | 'deadline',
  noneTitle: string,
): Bucket[] {
  const overdue: Task[] = [];
  const days = new Map<string, Task[]>();
  const none: Task[] = [];
  for (const t of tasks) {
    const d = get(t);
    if (!d) none.push(t);
    else if (compareDates(d, ctx.today) < 0) overdue.push(t);
    else {
      const k = formatDate(d);
      days.set(k, [...(days.get(k) ?? []), t]);
    }
  }
  const out: Bucket[] = [];
  if (overdue.length)
    out.push({
      key: 'overdue',
      title: kind === 'date' ? 'Overdue' : 'Deadline passed',
      tasks: overdue,
      drop: null,
    });
  for (const k of [...days.keys()].sort()) {
    out.push({
      key: k,
      title: dayHeading(parseDueDate(k)!.local.date, ctx.today, ctx.dateFormat),
      tasks: days.get(k)!,
      drop: { kind, date: k },
      add: kind === 'date' ? { dueDate: k } : undefined,
    });
  }
  out.push({ key: 'none', title: noneTitle, tasks: none, drop: { kind, date: null } });
  return out;
}

/**
 * Splits tasks into groups. Empty groups are kept where they make sense as drop targets (the four
 * priorities, "No date"); callers hide empty ones in lists if they like.
 */
export function groupTasks(tasks: Task[], groupBy: GroupBy, ctx: ArrangeCtx): Bucket[] {
  switch (groupBy) {
    case 'default':
    case 'none':
      return [{ key: 'all', title: '', tasks, drop: null }];
    case 'date':
      return byDate(tasks, ctx, (t) => dateOf(t, ctx.timezone), 'date', 'No date');
    case 'deadline':
      return byDate(tasks, ctx, deadlineOf, 'deadline', 'No deadline');
    case 'priority':
      return ([1, 2, 3, 4] as Priority[]).map((p) => ({
        key: `p${p}`,
        title: `Priority ${p}`,
        tasks: tasks.filter((t) => t.priority === p),
        drop: { kind: 'priority', priority: p },
        color: PRIO_COLOR[p],
      }));
    case 'label': {
      const out: Bucket[] = [];
      const seen = new Set<string>();
      for (const l of ctx.labels) {
        const lower = l.name.toLowerCase();
        seen.add(lower);
        const list = tasks.filter((t) => t.labels.some((x) => x.toLowerCase() === lower));
        if (list.length)
          out.push({
            key: `l:${lower}`,
            title: l.name,
            tasks: list,
            drop: { kind: 'label', label: l.name },
            add: { label: l.name },
            color: l.color,
          });
      }
      // Labels used on tasks but not created as label objects.
      const extra = new Map<string, string>();
      for (const t of tasks)
        for (const l of t.labels) if (!seen.has(l.toLowerCase())) extra.set(l.toLowerCase(), l);
      for (const [lower, name] of [...extra].sort()) {
        out.push({
          key: `l:${lower}`,
          title: name,
          tasks: tasks.filter((t) => t.labels.some((x) => x.toLowerCase() === lower)),
          drop: { kind: 'label', label: name },
          add: { label: name },
        });
      }
      out.push({
        key: 'l:none',
        title: 'No label',
        tasks: tasks.filter((t) => !t.labels.length),
        drop: { kind: 'label', label: null },
      });
      return out;
    }
    case 'project': {
      const byProject = new Map<Id, Task[]>();
      for (const t of tasks) byProject.set(t.projectId, [...(byProject.get(t.projectId) ?? []), t]);
      const order = new Map(ctx.projectOrder.map((id, i) => [id, i]));
      return [...byProject.keys()]
        .sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9))
        .map((id) => {
          const p = ctx.projects[id];
          return {
            key: `p:${id}`,
            title: p ? (p.isInbox ? 'Inbox' : p.name) : 'Unknown project',
            tasks: byProject.get(id)!,
            drop: { kind: 'project', projectId: id },
            add: { projectId: id },
            color: p?.isInbox ? undefined : p?.color,
          };
        });
    }
  }
}

/** Section columns/groups of a project: "No section" first, then sections in order. */
export function sectionBuckets(projectId: Id, tasks: Task[], sections: Section[]): Bucket[] {
  return [
    {
      key: 'none',
      title: '(No section)',
      tasks: tasks.filter((t) => !t.sectionId),
      drop: { kind: 'section', projectId, sectionId: null },
      add: { projectId, sectionId: null },
    },
    ...sections.map((s) => ({
      key: s.id,
      title: s.name,
      tasks: tasks.filter((t) => t.sectionId === s.id),
      drop: { kind: 'section' as const, projectId, sectionId: s.id },
      add: { projectId, sectionId: s.id },
    })),
  ];
}

/** Comparator for a sort option; `manual` keeps the incoming order (returns 0). */
export function comparator(sortBy: SortBy, dir: 'asc' | 'desc', tz: string): (a: Task, b: Task) => number {
  const sign = dir === 'desc' ? -1 : 1;
  const nullsLast =
    <T>(get: (t: Task) => T | null, cmp: (x: T, y: T) => number) =>
    (a: Task, b: Task) => {
      const x = get(a);
      const y = get(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1; // no date stays at the bottom either way
      if (y === null) return -1;
      return sign * cmp(x, y);
    };
  switch (sortBy) {
    case 'manual':
      return () => 0;
    case 'date':
      return nullsLast(
        (t) => dueLocal(t.due, tz),
        (x, y) =>
          dayNumber(x.date) - dayNumber(y.date) ||
          (x.time ? minutesOf(x.time) : 24 * 60) - (y.time ? minutesOf(y.time) : 24 * 60),
      );
    case 'deadline':
      return nullsLast(deadlineOf, (x, y) => dayNumber(x) - dayNumber(y));
    case 'priority':
      return (a, b) => sign * (a.priority - b.priority);
    case 'name':
      return (a, b) =>
        sign * a.content.localeCompare(b.content, undefined, { sensitivity: 'base', numeric: true });
    case 'added':
      return (a, b) => sign * compareKeys(a.createdAt, b.createdAt);
  }
}

/** Stable sort (ties keep their incoming order). */
export function sortTasks<T>(items: T[], cmp: (a: Task, b: Task) => number, get: (i: T) => Task): T[] {
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => cmp(get(a.it), get(b.it)) || a.i - b.i)
    .map((x) => x.it);
}

export interface Node {
  task: Task;
  children: Node[];
}

/** Sorts a tree level by level (sub-tasks stay under their parent). */
export function sortTree<N extends Node>(nodes: N[], cmp: (a: Task, b: Task) => number): N[] {
  return sortTasks(nodes, cmp, (n) => n.task).map((n) => ({ ...n, children: sortTree(n.children, cmp) }));
}

/** Days from `from` (inclusive), `count` of them, as YYYY-MM-DD. */
export const dayKeys = (from: CivilDate, count: number) =>
  Array.from({ length: count }, (_, i) => formatDate(addDays(from, i)));

// ── Board ─────────────────────────────────────────────────────────────────

export const cardId = (col: string, task: Id) => `${col}|${task}`;
export const parseCard = (id: string) => {
  const i = id.lastIndexOf('|');
  return { col: id.slice(0, i), task: id.slice(i + 1) };
};
export const colDropId = (boardId: string, key: string) => `col:${boardId}:${key}`;

/** Top-level cards only: a sub-task whose parent is in the same column shows as the parent's count. */
export const cardsOf = (b: Bucket) => {
  const ids = new Set(b.tasks.map((t) => t.id));
  return b.tasks.filter((t) => !t.parentId || !ids.has(t.parentId));
};

/** Where a card lands: before the card it's over (after it when moving down its own column). */
export function boardProjection(
  columns: Bucket[],
  boardId: string,
  activeId: string,
  overId: string,
): Projection | null {
  const { col: fromCol, task } = parseCard(activeId);
  const prefix = `col:${boardId}:`;
  if (overId.startsWith(prefix)) {
    const key = overId.slice(prefix.length);
    const col = columns.find((c) => c.key === key);
    if (!col) return null;
    const cards = cardsOf(col).filter((t) => t.id !== task);
    return { depth: 0, parentId: null, group: key, beforeId: cards.at(-1)?.id ?? null, afterId: null };
  }
  const over = parseCard(overId);
  const col = columns.find((c) => c.key === over.col);
  if (!col) return null;
  const cards = cardsOf(col).map((t) => t.id);
  const overIndex = cards.indexOf(over.task);
  const activeIndex = cards.indexOf(task);
  const rest = cards.filter((id) => id !== task);
  const oi = rest.indexOf(over.task);
  const down = fromCol === over.col && activeIndex >= 0 && activeIndex < overIndex;
  const at = down ? oi + 1 : oi; // insert index into `rest`
  return {
    depth: 0,
    parentId: null,
    group: over.col,
    beforeId: rest[at - 1] ?? null,
    afterId: rest[at] ?? null,
  };
}
