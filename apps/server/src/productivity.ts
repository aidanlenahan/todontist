/**
 * Productivity: completions per day and week against the goals, by project, and karma. Computed on
 * request from the completion history (small: one row per completion), in the person's time zone.
 *
 * Karma (no streaks):
 *   +2 per completed task, +1 more when it was done by its date
 *   +1 per task added (at most 10 a day)
 *   +5 on a working day the daily goal is reached, +20 when the weekly goal is reached
 *   −2 for each task left 5 days past its date (once, on the 5th day; not while on vacation)
 *
 * Karma brought over from another app (a snapshot in `imported_stats`) is the starting balance on
 * the day it was taken; only what happens after that day is added, so nothing counts twice.
 */
import { settingsSchema, type Settings } from '@todontist/sync';
import type { DB } from './db/database.js';

export const KARMA = {
  complete: 2,
  onTime: 1,
  add: 1,
  addCapPerDay: 10,
  dailyGoal: 5,
  weeklyGoal: 20,
  overdue: -2,
  overdueDays: 5,
} as const;

export const LEVELS: { name: string; min: number }[] = [
  { name: 'Getting started', min: 0 },
  { name: 'Warming up', min: 250 },
  { name: 'Steady', min: 1000 },
  { name: 'Productive', min: 2500 },
  { name: 'Focused', min: 5000 },
  { name: 'Expert', min: 10_000 },
  { name: 'Master', min: 20_000 },
  { name: 'Zen', min: 50_000 },
];

export interface DayStat {
  date: string;
  total: number;
  byProject: Record<string, number>;
}

export interface Productivity {
  today: { date: string; count: number; goal: number; dayOff: boolean; reached: boolean };
  week: { start: string; count: number; goal: number; reached: boolean };
  vacation: boolean;
  /** Last 7 days, oldest first (today last). */
  days: DayStat[];
  /** Last 4 weeks, oldest first (this week last), starting on the person's start-of-week. */
  weeks: (DayStat & { start: string })[];
  totalCompleted: number;
  karma: {
    points: number;
    level: { name: string; min: number; next: { name: string; min: number } | null };
    /** Last 30 days: points at the end of each day, and that day's change. */
    trend: { date: string; points: number; change: number }[];
    /** Points carried over from another app, and the day they were counted. */
    carriedOver: { source: string; points: number; date: string } | null;
  } | null;
  /** Snapshots of stats from apps you moved from (shown as history, never recomputed). */
  imported: ImportedStats[];
}

export interface ImportedStats {
  source: string;
  takenAt: string;
  karma?: number;
  /** Karma at the end of each day before the snapshot (as far back as the other app said). */
  karmaHistory?: { date: string; points: number }[];
  completedCount?: number;
  dailyGoal?: number;
  weeklyGoal?: number;
  /** Completions per day/week as the other app counted them. */
  days?: { date: string; total: number }[];
  weeks?: { from: string; to: string; total: number }[];
}

export function loadImportedStats(db: DB, ownerId: string): ImportedStats[] {
  const rows = db
    .prepare('SELECT source, taken_at, data FROM imported_stats WHERE owner_id = ? ORDER BY taken_at')
    .all(ownerId) as { source: string; taken_at: string; data: string }[];
  return rows.map((r) => ({ ...(JSON.parse(r.data) as object), source: r.source, takenAt: r.taken_at }));
}

// ── Dates (YYYY-MM-DD strings in the person's zone) ────────────────────────

function dayFormatter(timeZone: string) {
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }
  return (iso: string | Date) => f.format(typeof iso === 'string' ? new Date(iso) : iso);
}

const toUtc = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
export const addDays = (day: string, n: number) =>
  new Date(toUtc(day) + n * 86_400_000).toISOString().slice(0, 10);
/** ISO weekday, 1 = Monday. */
export const weekday = (day: string) => ((new Date(toUtc(day)).getUTCDay() + 6) % 7) + 1;
export const weekStart = (day: string, startDay: number) =>
  addDays(day, -((weekday(day) - startDay + 7) % 7));

// ── Computation ────────────────────────────────────────────────────────────

export function loadSettings(db: DB, ownerId: string): Settings {
  const row = db.prepare('SELECT data FROM settings WHERE owner_id = ?').get(ownerId) as
    { data: string } | undefined;
  return settingsSchema.parse(row ? JSON.parse(row.data) : {});
}

/** What every computation here starts from. */
function basis(db: DB, ownerId: string, now: Date) {
  const imported = loadImportedStats(db, ownerId);
  const settings = loadSettings(db, ownerId);
  const dayOf = dayFormatter(settings.timezone);
  const today = dayOf(now);
  const completions = db
    .prepare(
      `SELECT project_id AS projectId, due_date AS dueDate, completed_at AS completedAt
       FROM completed_occurrences WHERE owner_id = ? ORDER BY completed_at`,
    )
    .all(ownerId) as { projectId: string; dueDate: string | null; completedAt: string }[];
  const perDay = new Map<string, DayStat>();
  const stat = (day: string) => {
    let s = perDay.get(day);
    if (!s) perDay.set(day, (s = { date: day, total: 0, byProject: {} }));
    return s;
  };
  for (const c of completions) {
    const s = stat(dayOf(c.completedAt));
    s.total++;
    s.byProject[c.projectId] = (s.byProject[c.projectId] ?? 0) + 1;
  }
  return { imported, settings, dayOf, today, completions, perDay };
}

export function computeProductivity(db: DB, ownerId: string, now = new Date()): Productivity {
  const { imported, settings, dayOf, today, completions, perDay } = basis(db, ownerId, now);
  const daysOff = new Set(settings.daysOff);

  const days: DayStat[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    days.push(perDay.get(d) ?? { date: d, total: 0, byProject: {} });
  }

  const thisWeek = weekStart(today, settings.startDay);
  const weeks: (DayStat & { start: string })[] = [];
  for (let w = 3; w >= 0; w--) {
    const start = addDays(thisWeek, -7 * w);
    const acc: DayStat & { start: string } = { start, date: start, total: 0, byProject: {} };
    for (let i = 0; i < 7; i++) {
      const s = perDay.get(addDays(start, i));
      if (!s) continue;
      acc.total += s.total;
      for (const [p, n] of Object.entries(s.byProject)) acc.byProject[p] = (acc.byProject[p] ?? 0) + n;
    }
    weeks.push(acc);
  }

  const todayCount = perDay.get(today)?.total ?? 0;
  const weekCount = weeks[3]!.total;
  return {
    today: {
      date: today,
      count: todayCount,
      goal: settings.dailyGoal,
      dayOff: daysOff.has(weekday(today)),
      reached: settings.dailyGoal > 0 && todayCount >= settings.dailyGoal,
    },
    week: {
      start: thisWeek,
      count: weekCount,
      goal: settings.weeklyGoal,
      reached: settings.weeklyGoal > 0 && weekCount >= settings.weeklyGoal,
    },
    vacation: settings.vacationMode,
    days,
    weeks,
    totalCompleted: completions.length,
    karma: settings.karmaEnabled
      ? karma(db, ownerId, settings, dayOf, today, completions, perDay, imported)
      : null,
    imported,
  };
}

export type KarmaReason = 'completed' | 'onTime' | 'added' | 'dailyGoal' | 'weeklyGoal' | 'overdue';
type Ledger = Map<string, Partial<Record<KarmaReason, number>>>;

/** Every karma change, by day and reason, from the history (before any carry-over). */
function karmaLedger(
  db: DB,
  ownerId: string,
  settings: Settings,
  dayOf: (iso: string | Date) => string,
  today: string,
  completions: { dueDate: string | null; completedAt: string }[],
  perDay: Map<string, DayStat>,
): Ledger {
  const ledger: Ledger = new Map();
  const add = (day: string, reason: KarmaReason, n: number) => {
    if (day > today) return;
    let d = ledger.get(day);
    if (!d) ledger.set(day, (d = {}));
    d[reason] = (d[reason] ?? 0) + n;
  };

  for (const c of completions) {
    const done = dayOf(c.completedAt);
    add(done, 'completed', KARMA.complete);
    const dueDay = c.dueDate?.slice(0, 10);
    if (dueDay && done <= dueDay) add(done, 'onTime', KARMA.onTime);
    // Finished, but only after sitting 5+ days past its date.
    if (dueDay) {
      const late = addDays(dueDay, KARMA.overdueDays);
      if (done >= late) add(late, 'overdue', KARMA.overdue);
    }
  }

  const adds = db
    .prepare(
      `SELECT event_date AS at FROM activity WHERE owner_id = ? AND object_type = 'task' AND event_type = 'added'`,
    )
    .all(ownerId) as { at: string }[];
  const addsPerDay = new Map<string, number>();
  for (const a of adds) {
    const d = dayOf(a.at);
    addsPerDay.set(d, (addsPerDay.get(d) ?? 0) + 1);
  }
  for (const [d, n] of addsPerDay) add(d, 'added', Math.min(n, KARMA.addCapPerDay) * KARMA.add);

  // Still open and 5+ days past their date (not while on vacation).
  if (!settings.vacationMode) {
    const open = db
      .prepare(
        `SELECT json_extract(due, '$.date') AS due FROM tasks
         WHERE owner_id = ? AND checked = 0 AND deleted_at IS NULL AND due IS NOT NULL`,
      )
      .all(ownerId) as { due: string | null }[];
    for (const t of open)
      if (t.due) add(addDays(t.due.slice(0, 10), KARMA.overdueDays), 'overdue', KARMA.overdue);
  }

  // Goals, judged with today's goal settings.
  const daysOff = new Set(settings.daysOff);
  const weekTotals = new Map<string, number>();
  const weekReached = new Set<string>();
  const sorted = [...perDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const s of sorted) {
    if (settings.dailyGoal > 0 && s.total >= settings.dailyGoal && !daysOff.has(weekday(s.date)))
      add(s.date, 'dailyGoal', KARMA.dailyGoal);
    const w = weekStart(s.date, settings.startDay);
    const total = (weekTotals.get(w) ?? 0) + s.total;
    weekTotals.set(w, total);
    if (settings.weeklyGoal > 0 && total >= settings.weeklyGoal && !weekReached.has(w)) {
      weekReached.add(w);
      add(s.date, 'weeklyGoal', KARMA.weeklyGoal);
    }
  }
  return ledger;
}

const sum = (r: Partial<Record<KarmaReason, number>> | undefined) =>
  Object.values(r ?? {}).reduce((a, b) => a + b, 0);

function karma(
  db: DB,
  ownerId: string,
  settings: Settings,
  dayOf: (iso: string | Date) => string,
  today: string,
  completions: { dueDate: string | null; completedAt: string }[],
  perDay: Map<string, DayStat>,
  imported: ImportedStats[] = [],
): NonNullable<Productivity['karma']> {
  const ledger = karmaLedger(db, ownerId, settings, dayOf, today, completions, perDay);
  const change = new Map([...ledger].map(([d, r]) => [d, sum(r)]));

  // Carried-over karma replaces everything up to (and including) the day it was taken.
  const carry = [...imported].reverse().find((s) => typeof s.karma === 'number');
  const carryDay = carry ? dayOf(carry.takenAt) : null;
  const history = [...(carry?.karmaHistory ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const before = new Map(history.map((h) => [h.date, h.points]));
  if (carryDay) for (const d of [...change.keys()]) if (d <= carryDay) change.delete(d);

  // Running total (never below zero), and the last 30 days of it.
  const allDays = [...change.keys()].sort();
  const from = addDays(today, -29);
  let points = carry && carryDay! < from ? carry.karma! : 0;
  let i = 0;
  for (; i < allDays.length && allDays[i]! < from; i++)
    points = Math.max(0, points + change.get(allDays[i]!)!);
  const trend: { date: string; points: number; change: number }[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    if (carry && carryDay && d <= carryDay) {
      // Before (and on) the snapshot day: the other app's numbers.
      const prev = trend.at(-1)?.points;
      const p = d === carryDay ? carry.karma! : (before.get(d) ?? prev ?? history[0]?.points ?? carry.karma!);
      trend.push({ date: d, points: p, change: prev === undefined ? 0 : p - prev });
      points = p;
      continue;
    }
    const c = change.get(d) ?? 0;
    points = Math.max(0, points + c);
    trend.push({ date: d, points, change: c });
  }

  const idx = LEVELS.findLastIndex((l) => points >= l.min);
  const level = LEVELS[Math.max(0, idx)]!;
  return {
    points,
    level: { ...level, next: LEVELS[idx + 1] ?? null },
    trend,
    carriedOver: carry ? { source: carry.source, points: carry.karma!, date: carryDay! } : null,
  };
}

// ── The karma page ─────────────────────────────────────────────────────────

export interface KarmaDetail {
  points: number;
  level: NonNullable<Productivity['karma']>['level'];
  levels: typeof LEVELS;
  rules: typeof KARMA;
  carriedOver: NonNullable<Productivity['karma']>['carriedOver'];
  /** Points at the end of each day, from the first day with karma (or the carry-over) to today. */
  series: { date: string; points: number }[];
  /** Points earned and lost, by reason: all time (since any carry-over) and the last 30 days. */
  totals: { allTime: Record<KarmaReason, number>; last30: Record<KarmaReason, number> };
  /** Days that changed karma in the last 60 days, newest first, with why. */
  recent: { date: string; change: number; byReason: Partial<Record<KarmaReason, number>> }[];
}

const noReasons = (): Record<KarmaReason, number> => ({
  completed: 0,
  onTime: 0,
  added: 0,
  dailyGoal: 0,
  weeklyGoal: 0,
  overdue: 0,
});

export function computeKarma(db: DB, ownerId: string, now = new Date()): KarmaDetail | null {
  const { imported, settings, dayOf, today, completions, perDay } = basis(db, ownerId, now);
  if (!settings.karmaEnabled) return null;
  const summary = karma(db, ownerId, settings, dayOf, today, completions, perDay, imported);
  const ledger = karmaLedger(db, ownerId, settings, dayOf, today, completions, perDay);
  const carry = summary.carriedOver;
  if (carry) for (const d of [...ledger.keys()]) if (d <= carry.date) ledger.delete(d);

  // Daily series: the other app's history first (if any), then our own running total.
  const snap = [...imported].reverse().find((x) => typeof x.karma === 'number');
  const series: { date: string; points: number }[] = [];
  for (const h of [...(snap?.karmaHistory ?? [])].sort((a, b) => a.date.localeCompare(b.date)))
    if (carry && h.date < carry.date) series.push({ date: h.date, points: h.points });
  const days = [...ledger.keys()].sort();
  const first = carry?.date ?? days[0] ?? today;
  let points = carry?.points ?? 0;
  for (let d = first; d <= today; d = addDays(d, 1)) {
    if (!(carry && d === carry.date)) points = Math.max(0, points + sum(ledger.get(d)));
    series.push({ date: d, points });
  }

  const allTime = noReasons();
  const last30 = noReasons();
  const from30 = addDays(today, -29);
  const from60 = addDays(today, -59);
  const recent: KarmaDetail['recent'] = [];
  for (const d of days) {
    const r = ledger.get(d)!;
    for (const [k, n] of Object.entries(r) as [KarmaReason, number][]) {
      allTime[k] += n;
      if (d >= from30) last30[k] += n;
    }
    if (d >= from60 && sum(r) !== 0) recent.push({ date: d, change: sum(r), byReason: r });
  }
  recent.reverse();
  return {
    points: summary.points,
    level: summary.level,
    levels: LEVELS,
    rules: KARMA,
    carriedOver: carry,
    series,
    totals: { allTime, last30 },
    recent,
  };
}

// ── Stats & reports ────────────────────────────────────────────────────────

export interface Report {
  from: string;
  to: string;
  completed: number;
  added: number;
  /** Days in the range with at least one completion. */
  activeDays: number;
  bestDay: { date: string; total: number } | null;
  /** Completions that had a date, and how many of those were done by it. */
  onTime: { withDate: number; byDate: number };
  perDay: { date: string; completed: number; added: number }[];
  byProject: { projectId: string; total: number }[];
  byLabel: { label: string; total: number }[];
  byPriority: Record<'1' | '2' | '3' | '4', number>;
  /** 1 = Monday … 7 = Sunday. */
  byWeekday: number[];
  /** Hour of the day (0–23) in the person's time zone. */
  byHour: number[];
}

export function computeReport(db: DB, ownerId: string, from: string, to: string): Report {
  const settings = loadSettings(db, ownerId);
  const dayOf = dayFormatter(settings.timezone);
  let hourFmt: Intl.DateTimeFormat;
  try {
    hourFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: settings.timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', hourCycle: 'h23' });
  }
  // A day either side in UTC, then filtered by the local day.
  const lo = `${addDays(from, -1)}T00:00:00`;
  const hi = `${addDays(to, 2)}T00:00:00`;
  const rows = (
    db
      .prepare(
        `SELECT o.project_id AS projectId, o.due_date AS dueDate, o.completed_at AS completedAt,
                t.labels AS labels, t.priority AS priority
         FROM completed_occurrences o LEFT JOIN tasks t ON t.id = o.task_id
         WHERE o.owner_id = ? AND o.completed_at >= ? AND o.completed_at < ?`,
      )
      .all(ownerId, lo, hi) as {
      projectId: string;
      dueDate: string | null;
      completedAt: string;
      labels: string | null;
      priority: number | null;
    }[]
  )
    .map((r) => ({ ...r, day: dayOf(r.completedAt) }))
    .filter((r) => r.day >= from && r.day <= to);
  const adds = (
    db
      .prepare(
        `SELECT event_date AS at FROM activity
         WHERE owner_id = ? AND object_type = 'task' AND event_type = 'added' AND event_date >= ? AND event_date < ?`,
      )
      .all(ownerId, lo, hi) as { at: string }[]
  )
    .map((a) => dayOf(a.at))
    .filter((d) => d >= from && d <= to);

  const perDay = new Map<string, { date: string; completed: number; added: number }>();
  for (let d = from; d <= to; d = addDays(d, 1)) perDay.set(d, { date: d, completed: 0, added: 0 });
  const byProject = new Map<string, number>();
  const byLabel = new Map<string, number>();
  const byPriority: Report['byPriority'] = { '1': 0, '2': 0, '3': 0, '4': 0 };
  const byWeekday = [0, 0, 0, 0, 0, 0, 0];
  const byHour = Array.from({ length: 24 }, () => 0);
  const onTime = { withDate: 0, byDate: 0 };
  for (const r of rows) {
    perDay.get(r.day)!.completed++;
    byProject.set(r.projectId, (byProject.get(r.projectId) ?? 0) + 1);
    for (const l of r.labels ? (JSON.parse(r.labels) as string[]) : [])
      byLabel.set(l, (byLabel.get(l) ?? 0) + 1);
    const pr = String(r.priority ?? 4) as keyof Report['byPriority'];
    if (pr in byPriority) byPriority[pr]++;
    byWeekday[weekday(r.day) - 1]!++;
    byHour[Number(hourFmt.format(new Date(r.completedAt))) % 24]!++;
    const due = r.dueDate?.slice(0, 10);
    if (due) {
      onTime.withDate++;
      if (r.day <= due) onTime.byDate++;
    }
  }
  for (const d of adds) perDay.get(d)!.added++;
  const days = [...perDay.values()];
  const best = days.reduce<{ date: string; total: number } | null>(
    (b, d) => (d.completed > (b?.total ?? 0) ? { date: d.date, total: d.completed } : b),
    null,
  );
  const desc = <K>(m: Map<K, number>) => [...m].sort((a, b) => b[1] - a[1]);
  return {
    from,
    to,
    completed: rows.length,
    added: adds.length,
    activeDays: days.filter((d) => d.completed > 0).length,
    bestDay: best,
    onTime,
    perDay: days,
    byProject: desc(byProject).map(([projectId, total]) => ({ projectId, total })),
    byLabel: desc(byLabel).map(([label, total]) => ({ label, total })),
    byPriority,
    byWeekday,
    byHour,
  };
}
