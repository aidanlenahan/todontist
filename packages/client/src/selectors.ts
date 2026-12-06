/**
 * Derived views over the client state. Inputs are immutable, so results are memoized on the identity
 * of the tables they read plus the calendar day, and recomputed only when one of those changes.
 */
import {
  addDays,
  compareDates,
  compareKeys,
  compileFilter,
  dayNumber,
  formatDate,
  FilterSyntaxError,
  instantToLocal,
  minutesOf,
  occurrencesBetween,
  parseDueDate,
  parseRecurrence,
  runFilter,
  type CivilDate,
  type DateContext,
  type Due,
  type FilterLookup,
  type Id,
  type Label,
  type LocalDateTime,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import type { Settings } from '@todontist/sync';
import type { DataState } from './state.js';

export function dateContext(settings: Settings, now: Date | string | number): DateContext {
  return {
    now,
    timezone: settings.timezone,
    dateFormat: settings.dateFormat,
    nextWeekDay: settings.nextWeekDay,
    weekendDay: settings.weekendDay,
    startDay: settings.startDay,
    daysOff: settings.daysOff,
  };
}

/** Remembers the last result; recomputes when any argument changes (by identity). */
function memo<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let lastArgs: A | null = null;
  let last: R;
  return (...args: A) => {
    if (lastArgs && lastArgs.length === args.length && lastArgs.every((a, i) => Object.is(a, args[i])))
      return last;
    last = fn(...args);
    lastArgs = args;
    return last;
  };
}

/** One memo per key (e.g. per project id), each remembering its last result. */
function memoByKey<A extends unknown[], R>(
  fn: (key: string, ...args: A) => R,
): (key: string, ...args: A) => R {
  const byKey = new Map<string, (...args: A) => R>();
  return (key, ...args) => {
    let m = byKey.get(key);
    if (!m) {
      m = memo((...a: A) => fn(key, ...a));
      byKey.set(key, m);
      if (byKey.size > 200) byKey.delete(byKey.keys().next().value!);
    }
    return m(...args);
  };
}

const ownerZone = (s: DataState) => s.settings.timezone;

/** "Today" in the user's zone, as YYYY-MM-DD (selectors take this so they refresh at midnight). */
export function todayKey(state: DataState, now: Date | string | number): string {
  return formatDate(instantToLocal(now, ownerZone(state)).date);
}

/** A due in the user's wall time (fixed-zone dues converted). */
export function dueLocal(due: Due | null, timezone: string): LocalDateTime | null {
  if (!due) return null;
  const p = parseDueDate(due.date);
  if (!p) return null;
  return p.utc ? instantToLocal(Date.parse(due.date), timezone) : p.local;
}

// ── Active tasks ─────────────────────────────────────────────────────────────

const activeTasksOf = memo(
  (tasks: DataState['tasks'], projects: DataState['projects'], sections: DataState['sections']): Task[] =>
    Object.values(tasks).filter((t) => {
      if (t.checked) return false;
      const p = projects[t.projectId];
      if (!p || p.isArchived) return false;
      if (t.sectionId) {
        const s = sections[t.sectionId];
        if (!s || s.isArchived) return false;
      }
      return true;
    }),
);

/** Unchecked tasks in active projects and sections. */
export const activeTasks = (s: DataState): Task[] => activeTasksOf(s.tasks, s.projects, s.sections);

/** Manual order within a list. */
export const byOrder = (a: { orderKey: string }, b: { orderKey: string }) =>
  compareKeys(a.orderKey, b.orderKey);

/** Order inside a day: manual day order first, then time, priority and list order. */
function byDay(tz: string) {
  return (a: Task, b: Task) => {
    if (a.dayOrderKey && b.dayOrderKey) return compareKeys(a.dayOrderKey, b.dayOrderKey);
    if (a.dayOrderKey) return -1;
    if (b.dayOrderKey) return 1;
    const ta = dueLocal(a.due, tz)?.time;
    const tb = dueLocal(b.due, tz)?.time;
    if (ta && tb && minutesOf(ta) !== minutesOf(tb)) return minutesOf(ta) - minutesOf(tb);
    if (ta && !tb) return -1;
    if (tb && !ta) return 1;
    return a.priority - b.priority || byOrder(a, b);
  };
}

// ── Today & Upcoming ─────────────────────────────────────────────────────────

export interface TodayView {
  overdue: Task[];
  today: Task[];
}

const todayOf = memo((active: Task[], tz: string, day: string): TodayView => {
  const today = parseDueDate(day)!.local.date;
  const overdue: Task[] = [];
  const due: Task[] = [];
  for (const t of active) {
    const l = dueLocal(t.due, tz);
    if (!l) continue;
    const c = compareDates(l.date, today);
    if (c < 0) overdue.push(t);
    else if (c === 0) due.push(t);
  }
  const sort = byDay(tz);
  overdue.sort((a, b) => compareDates(dueLocal(a.due, tz)!.date, dueLocal(b.due, tz)!.date) || sort(a, b));
  return { overdue, today: due.sort(sort) };
});

export function todayView(s: DataState, now: Date | string | number): TodayView {
  return todayOf(activeTasks(s), ownerZone(s), todayKey(s, now));
}

export interface UpcomingItem {
  task: Task;
  /** The day it shows on (YYYY-MM-DD). */
  date: string;
  /** "HH:mm" or null */
  time: string | null;
  /** A future occurrence of a recurring task, not its current due. */
  isOccurrence: boolean;
}

export interface UpcomingDay {
  date: string;
  items: UpcomingItem[];
}

const upcomingOf = memo(
  (active: Task[], settings: Settings, day: string, from: string, days: number, nowIso: string) => {
    const tz = settings.timezone;
    const start = parseDueDate(from)!.local.date;
    const end = addDays(start, days - 1);
    const today = parseDueDate(day)!.local.date;
    const ctx = dateContext(settings, `${nowIso}:00:00Z`);
    const byDate = new Map<string, UpcomingItem[]>();
    const push = (item: UpcomingItem) => {
      const list = byDate.get(item.date) ?? [];
      list.push(item);
      byDate.set(item.date, list);
    };
    const overdue: Task[] = [];
    const fmtTime = (l: LocalDateTime) =>
      l.time ? `${String(l.time.h).padStart(2, '0')}:${String(l.time.mi).padStart(2, '0')}` : null;

    for (const t of active) {
      const l = dueLocal(t.due, tz);
      if (!l) continue;
      if (compareDates(l.date, today) < 0) overdue.push(t);
      else if (compareDates(l.date, start) >= 0 && compareDates(l.date, end) <= 0) {
        push({ task: t, date: formatDate(l.date), time: fmtTime(l), isOccurrence: false });
      }
      if (t.due?.isRecurring) {
        const rule = parseRecurrence(t.due.string, ctx)?.rule;
        if (!rule) continue;
        const opts = { daysOff: settings.daysOff, startDay: settings.startDay };
        for (const o of occurrencesBetween(rule, l, start, end, opts, 400)) {
          if (dayNumber(o.date) === dayNumber(l.date)) continue; // the real due, already listed
          push({ task: t, date: formatDate(o.date), time: fmtTime(o), isOccurrence: true });
        }
      }
    }

    const sort = byDay(tz);
    const out: UpcomingDay[] = [];
    for (let d: CivilDate = start; compareDates(d, end) <= 0; d = addDays(d, 1)) {
      const key = formatDate(d);
      const items = (byDate.get(key) ?? []).sort(
        (a, b) => (a.time ?? '99').localeCompare(b.time ?? '99') || sort(a.task, b.task),
      );
      out.push({ date: key, items });
    }
    return { overdue: overdue.sort(sort), days: out };
  },
);

/** Overdue tasks plus one entry per day from `from` (default today), with future recurring occurrences. */
export function upcomingView(
  s: DataState,
  now: Date | string | number,
  options: { from?: string; days?: number } = {},
): { overdue: Task[]; days: UpcomingDay[] } {
  const day = todayKey(s, now);
  const nowIso = new Date(now).toISOString().slice(0, 13); // re-evaluate at most hourly
  return upcomingOf(activeTasks(s), s.settings, day, options.from ?? day, options.days ?? 14, nowIso);
}

// ── Projects, sections, labels ───────────────────────────────────────────────

export interface ProjectNode {
  project: Project;
  depth: number;
  children: ProjectNode[];
}

export interface ProjectTree {
  inbox: Project | null;
  roots: ProjectNode[];
  favorites: Project[];
  archived: Project[];
}

const projectTreeOf = memo((projects: DataState['projects']): ProjectTree => {
  const all = Object.values(projects).sort(byOrder);
  const active = all.filter((p) => !p.isArchived && !p.isInbox);
  const ids = new Set(active.map((p) => p.id));
  const build = (parentId: Id | null, depth: number): ProjectNode[] =>
    active
      .filter((p) => (parentId === null ? !p.parentId || !ids.has(p.parentId) : p.parentId === parentId))
      .map((project) => ({ project, depth, children: build(project.id, depth + 1) }));
  return {
    inbox: all.find((p) => p.isInbox) ?? null,
    roots: build(null, 0),
    favorites: active.filter((p) => p.isFavorite),
    archived: all.filter((p) => p.isArchived),
  };
});

export const projectTree = (s: DataState): ProjectTree => projectTreeOf(s.projects);

export interface TaskNode {
  task: Task;
  children: TaskNode[];
}

/** Nests tasks under their parents (tasks whose parent isn't in the list become roots). */
export function taskTree(tasks: Task[]): TaskNode[] {
  const ids = new Set(tasks.map((t) => t.id));
  const children = new Map<Id | null, Task[]>();
  for (const t of tasks) {
    const key = t.parentId && ids.has(t.parentId) ? t.parentId : null;
    const list = children.get(key) ?? [];
    list.push(t);
    children.set(key, list);
  }
  const build = (key: Id | null): TaskNode[] =>
    (children.get(key) ?? []).sort(byOrder).map((task) => ({ task, children: build(task.id) }));
  return build(null);
}

export interface ProjectView {
  project: Project | null;
  /** The no-section group first, then sections in order. */
  groups: { section: Section | null; tasks: TaskNode[] }[];
}

const projectViewOf = memoByKey(
  (projectId: string, active: Task[], projects: DataState['projects'], sections: DataState['sections']) => {
    const project = projects[projectId] ?? null;
    const tasks = active.filter((t) => t.projectId === projectId);
    const secs = Object.values(sections)
      .filter((s) => s.projectId === projectId && !s.isArchived)
      .sort(byOrder);
    const groups: ProjectView['groups'] = [
      { section: null, tasks: taskTree(tasks.filter((t) => !t.sectionId)) },
    ];
    for (const section of secs) {
      groups.push({ section, tasks: taskTree(tasks.filter((t) => t.sectionId === section.id)) });
    }
    return { project, groups };
  },
);

export const projectView = (s: DataState, projectId: Id): ProjectView =>
  projectViewOf(projectId, activeTasks(s), s.projects, s.sections);

export const sortedLabels = memo((labels: DataState['labels']): Label[] =>
  Object.values(labels).sort(byOrder),
);

const labelViewOf = memoByKey((name: string, active: Task[]) => {
  const lower = name.toLowerCase();
  return active.filter((t) => t.labels.some((l) => l.toLowerCase() === lower)).sort(byOrder);
});

export const labelView = (s: DataState, name: string): Task[] =>
  labelViewOf(name.toLowerCase(), activeTasks(s));

// ── Filters ──────────────────────────────────────────────────────────────────

const lookupOf = memo((projects: DataState['projects'], sections: DataState['sections']): FilterLookup => ({
  projects: new Map(Object.values(projects).map((p) => [p.id, { name: p.name, parentId: p.parentId }])),
  sections: new Map(Object.values(sections).map((x) => [x.id, { name: x.name }])),
}));

export type FilterView =
  { ok: true; groups: { query: string; tasks: Task[] }[] } | { ok: false; error: FilterSyntaxError };

const filterViewOf = memoByKey(
  (query: string, active: Task[], lookup: FilterLookup, settings: Settings, minute: string): FilterView => {
    try {
      const compiled = compileFilter(query, dateContext(settings, `${minute}:00Z`));
      const groups = runFilter(compiled, active, lookup).map((g) => ({
        query: g.query,
        tasks: g.tasks.sort(byDay(settings.timezone)),
      }));
      return { ok: true, groups };
    } catch (e) {
      if (e instanceof FilterSyntaxError) return { ok: false, error: e };
      throw e;
    }
  },
);

/** Runs a filter query against active tasks; re-evaluated at most once a minute. */
export function filterView(s: DataState, query: string, now: Date | string | number): FilterView {
  const minute = new Date(now).toISOString().slice(0, 16);
  return filterViewOf(query, activeTasks(s), lookupOf(s.projects, s.sections), s.settings, minute);
}

// ── Sidebar counts ───────────────────────────────────────────────────────────

export interface SidebarCounts {
  inbox: number;
  today: number;
  upcoming: number;
  projects: Record<Id, number>;
  labels: Record<string, number>;
}

const countsOf = memo((active: Task[], projects: DataState['projects'], today: TodayView): SidebarCounts => {
  const inboxId = Object.values(projects).find((p) => p.isInbox)?.id;
  const perProject: Record<Id, number> = {};
  const perLabel: Record<string, number> = {};
  let upcoming = 0;
  for (const t of active) {
    perProject[t.projectId] = (perProject[t.projectId] ?? 0) + 1;
    for (const l of t.labels) perLabel[l.toLowerCase()] = (perLabel[l.toLowerCase()] ?? 0) + 1;
    if (t.due) upcoming++;
  }
  return {
    inbox: inboxId ? (perProject[inboxId] ?? 0) : 0,
    today: today.today.length + today.overdue.length,
    upcoming,
    projects: perProject,
    labels: perLabel,
  };
});

export function sidebarCounts(s: DataState, now: Date | string | number): SidebarCounts {
  return countsOf(activeTasks(s), s.projects, todayView(s, now));
}

/** Count of a saved filter's tasks (all groups). */
export function filterCount(s: DataState, query: string, now: Date | string | number): number {
  const v = filterView(s, query, now);
  return v.ok ? v.groups.reduce((n, g) => n + g.tasks.length, 0) : 0;
}

export { FilterSyntaxError };
