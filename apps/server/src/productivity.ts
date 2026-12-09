/**
 * Productivity: completions per day and week against the goals, by project, and karma. Computed on
 * request from the completion history (small: one row per completion), in the person's time zone.
 *
 * Karma (no streaks):
 *   +2 per completed task, +1 more when it was done by its date
 *   +1 per task added (at most 10 a day)
 *   +5 on a working day the daily goal is reached, +20 when the weekly goal is reached
 *   −2 for each task left 5 days past its date (once, on the 5th day; not while on vacation)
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
  } | null;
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

export function computeProductivity(db: DB, ownerId: string, now = new Date()): Productivity {
  const row = db.prepare('SELECT data FROM settings WHERE owner_id = ?').get(ownerId) as
    { data: string } | undefined;
  const settings: Settings = settingsSchema.parse(row ? JSON.parse(row.data) : {});
  const dayOf = dayFormatter(settings.timezone);
  const today = dayOf(now);
  const daysOff = new Set(settings.daysOff);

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
    karma: settings.karmaEnabled ? karma(db, ownerId, settings, dayOf, today, completions, perDay) : null,
  };
}

function karma(
  db: DB,
  ownerId: string,
  settings: Settings,
  dayOf: (iso: string | Date) => string,
  today: string,
  completions: { dueDate: string | null; completedAt: string }[],
  perDay: Map<string, DayStat>,
): NonNullable<Productivity['karma']> {
  const change = new Map<string, number>();
  const add = (day: string, n: number) => {
    if (day <= today) change.set(day, (change.get(day) ?? 0) + n);
  };

  for (const c of completions) {
    const done = dayOf(c.completedAt);
    add(done, KARMA.complete);
    const dueDay = c.dueDate?.slice(0, 10);
    if (dueDay && done <= dueDay) add(done, KARMA.onTime);
    // Finished, but only after sitting 5+ days past its date.
    if (dueDay) {
      const late = addDays(dueDay, KARMA.overdueDays);
      if (done >= late) add(late, KARMA.overdue);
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
  for (const [d, n] of addsPerDay) add(d, Math.min(n, KARMA.addCapPerDay) * KARMA.add);

  // Still open and 5+ days past their date (not while on vacation).
  if (!settings.vacationMode) {
    const open = db
      .prepare(
        `SELECT json_extract(due, '$.date') AS due FROM tasks
         WHERE owner_id = ? AND checked = 0 AND deleted_at IS NULL AND due IS NOT NULL`,
      )
      .all(ownerId) as { due: string | null }[];
    for (const t of open) if (t.due) add(addDays(t.due.slice(0, 10), KARMA.overdueDays), KARMA.overdue);
  }

  // Goals, judged with today's goal settings.
  const daysOff = new Set(settings.daysOff);
  const weekTotals = new Map<string, number>();
  const weekReached = new Set<string>();
  const sorted = [...perDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const s of sorted) {
    if (settings.dailyGoal > 0 && s.total >= settings.dailyGoal && !daysOff.has(weekday(s.date)))
      add(s.date, KARMA.dailyGoal);
    const w = weekStart(s.date, settings.startDay);
    const total = (weekTotals.get(w) ?? 0) + s.total;
    weekTotals.set(w, total);
    if (settings.weeklyGoal > 0 && total >= settings.weeklyGoal && !weekReached.has(w)) {
      weekReached.add(w);
      add(s.date, KARMA.weeklyGoal);
    }
  }

  // Running total (never below zero), and the last 30 days of it.
  const allDays = [...change.keys()].sort();
  const from = addDays(today, -29);
  let points = 0;
  let i = 0;
  for (; i < allDays.length && allDays[i]! < from; i++)
    points = Math.max(0, points + change.get(allDays[i]!)!);
  const trend: { date: string; points: number; change: number }[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const c = change.get(d) ?? 0;
    points = Math.max(0, points + c);
    trend.push({ date: d, points, change: c });
  }

  const idx = LEVELS.findLastIndex((l) => points >= l.min);
  const level = LEVELS[Math.max(0, idx)]!;
  return { points, level: { ...level, next: LEVELS[idx + 1] ?? null }, trend };
}
