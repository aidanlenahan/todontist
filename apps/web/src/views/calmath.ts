/** Calendar arithmetic: visible days, items (with recurring occurrences), overlap lanes. */
import {
  addDays,
  compareDates,
  dayNumber,
  daysInMonth,
  formatDate,
  isoWeekday,
  minutesOf,
  occurrencesBetween,
  parseRecurrence,
  type CivilDate,
  type Task,
} from '@todontist/core';
import { dateContext, dueLocal } from '@todontist/client';
import type { Settings } from '@todontist/sync';
import type { CalRange } from './options.js';

export const HOUR_PX = 48;
export const PX_PER_MIN = HOUR_PX / 60;
export const SNAP = 15;
export const DEFAULT_MIN = 30;

export const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export interface CalItem {
  key: string;
  task: Task;
  date: string;
  /** Minutes after midnight, or null for all-day. */
  start: number | null;
  /** Minutes (timed items; tasks without a duration show as 30). */
  duration: number;
  occurrence: boolean;
}

export const startOfWeek = (d: CivilDate, startDay: number) =>
  addDays(d, -((isoWeekday(d) - startDay + 7) % 7));

/** The days a range shows around `anchor`. */
export function visibleDays(range: CalRange, anchor: CivilDate, startDay: number): CivilDate[] {
  if (range === '3day') return [0, 1, 2].map((i) => addDays(anchor, i));
  if (range === 'week') {
    const s = startOfWeek(anchor, startDay);
    return Array.from({ length: 7 }, (_, i) => addDays(s, i));
  }
  const first = { y: anchor.y, m: anchor.m, d: 1 };
  const last = { y: anchor.y, m: anchor.m, d: daysInMonth(anchor.y, anchor.m) };
  const s = startOfWeek(first, startDay);
  const weeks = Math.ceil((dayNumber(last) - dayNumber(s) + 1) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(s, i));
}

/** Tasks (and, if asked, future occurrences of recurring ones) on the days from..to. */
export function calendarItems(
  tasks: Task[],
  settings: Settings,
  from: CivilDate,
  to: CivilDate,
  occurrences: boolean,
  now: Date,
): CalItem[] {
  const out: CalItem[] = [];
  const ctx = dateContext(settings, now);
  for (const t of tasks) {
    const l = dueLocal(t.due, settings.timezone);
    if (!l) continue;
    const dur = t.duration ? (t.duration.unit === 'day' ? 1440 : t.duration.amount) : DEFAULT_MIN;
    const push = (date: CivilDate, time: typeof l.time, occurrence: boolean) =>
      out.push({
        key: occurrence ? `${t.id}@${formatDate(date)}` : t.id,
        task: t,
        date: formatDate(date),
        start: time ? minutesOf(time) : null,
        duration: Math.max(SNAP, Math.min(dur, 1440)),
        occurrence,
      });
    if (compareDates(l.date, from) >= 0 && compareDates(l.date, to) <= 0) push(l.date, l.time, false);
    if (occurrences && t.due?.isRecurring) {
      const rule = parseRecurrence(t.due.string, ctx)?.rule;
      if (!rule) continue;
      const opts = { daysOff: settings.daysOff, startDay: settings.startDay };
      for (const o of occurrencesBetween(rule, l, from, to, opts, 100)) {
        if (dayNumber(o.date) === dayNumber(l.date)) continue;
        push(o.date, o.time, true);
      }
    }
  }
  return out.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || (a.start ?? -1) - (b.start ?? -1) || a.task.priority - b.task.priority,
  );
}

/** Side-by-side lanes for overlapping timed items of one day. */
export function layoutLanes(items: CalItem[]): Map<string, { lane: number; lanes: number }> {
  const out = new Map<string, { lane: number; lanes: number }>();
  const sorted = [...items].sort((a, b) => a.start! - b.start! || b.duration - a.duration);
  let cluster: { item: CalItem; lane: number }[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) out.set(c.item.key, { lane: c.lane, lanes });
    cluster = [];
  };
  for (const it of sorted) {
    if (it.start! >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    const used = new Set(
      cluster.filter((c) => c.item.start! + c.item.duration > it.start!).map((c) => c.lane),
    );
    let lane = 0;
    while (used.has(lane)) lane++;
    cluster.push({ item: it, lane });
    clusterEnd = Math.max(clusterEnd, it.start! + it.duration);
  }
  flush();
  return out;
}
