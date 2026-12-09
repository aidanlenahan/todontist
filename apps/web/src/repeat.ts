/**
 * Repeat rules for the scheduler: presets and the custom builder produce plain recurrence text
 * ("every other mon, fri at 09:30 starting 2026-12-14"), which stays the source of truth in
 * `due.string`. `specFromRule` reads an existing rule back into the builder when it can.
 */
import {
  daysInMonth,
  formatDate,
  isoWeekday,
  sameDate,
  type CivilDate,
  type CivilTime,
  type RecurrenceRule,
} from '@todontist/core';

export type RepeatUnit = 'day' | 'workday' | 'week' | 'month' | 'year';
/** Monthly repeats: same day number, same nth weekday, the last such weekday, or the last day. */
export type MonthMode = 'date' | 'weekday' | 'lastWeekday' | 'last';

export interface RepeatSpec {
  /** "every!" — the next date counts from when the task was completed. */
  fromCompletion: boolean;
  every: number;
  unit: RepeatUnit;
  /** ISO weekdays, weekly repeats only; empty = the start date's weekday. */
  weekdays: number[];
  monthMode: MonthMode;
  /** First date; also fixes the day of the month / year. */
  start: CivilDate;
  time: CivilTime | null;
  end: CivilDate | null;
}

const WD = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const clockText = (t: CivilTime) => `${pad(t.h)}:${pad(t.mi)}`;

/** Which occurrence of its weekday a date is in its month (1–5). */
export const nthOfMonth = (d: CivilDate) => Math.ceil(d.d / 7);
/** True when no later date in the month has the same weekday. */
export const isLastWeekdayOfMonth = (d: CivilDate) => d.d + 7 > daysInMonth(d.y, d.m);

/** The monthly options that make sense for a start date (weekday ones need a single month interval). */
export function monthModes(every: number, start: CivilDate): MonthMode[] {
  if (every !== 1) return ['date'];
  const out: MonthMode[] = ['date'];
  if (nthOfMonth(start) <= 4) out.push('weekday');
  if (isLastWeekdayOfMonth(start)) out.push('lastWeekday');
  out.push('last');
  return out;
}

/** The recurrence text for a spec. `today` decides whether a "starting" date is needed. */
export function repeatString(spec: RepeatSpec, today: CivilDate): string {
  const n = Math.max(1, Math.floor(spec.every));
  const { start } = spec;
  let body: string;
  // Needs "starting" to pin the first date even when it's today (intervals count from it).
  let anchored = false;
  switch (spec.unit) {
    case 'day':
      body = n === 1 ? 'day' : n === 2 ? 'other day' : `${n} days`;
      anchored = true;
      break;
    case 'workday':
      body = n === 1 ? 'workday' : `${n} workdays`;
      anchored = n > 1;
      break;
    case 'week': {
      const days = spec.weekdays.length ? [...spec.weekdays].sort() : [isoWeekday(start)];
      const list = days.map((d) => WD[d - 1]).join(', ');
      body = n === 1 ? list : n === 2 ? `other week on ${list}` : `${n} weeks on ${list}`;
      anchored = n > 1;
      break;
    }
    case 'month':
      if (n > 1) {
        body = `${n} months`;
        anchored = true;
      } else if (spec.monthMode === 'last') body = 'last day';
      else if (spec.monthMode === 'weekday' && nthOfMonth(start) <= 4)
        body = `${ordinal(nthOfMonth(start))} ${WD[isoWeekday(start) - 1]}`;
      else if (spec.monthMode === 'weekday' || spec.monthMode === 'lastWeekday')
        body = `last ${WD[isoWeekday(start) - 1]}`;
      else body = ordinal(start.d);
      break;
    case 'year':
      body = n === 1 ? `${MON[start.m - 1]} ${start.d}` : `${n} years`;
      anchored = n > 1;
      break;
  }
  let s = `${spec.fromCompletion ? 'every!' : 'every'} ${body}`;
  if (spec.time) s += ` at ${clockText(spec.time)}`;
  if (anchored || !sameDate(start, today)) s += ` starting ${formatDate(start)}`;
  if (spec.end) s += ` until ${formatDate(spec.end)}`;
  return s;
}

export type PresetId = 'day' | 'week' | 'workday' | 'month' | 'year';

export function presetSpec(id: PresetId, start: CivilDate, time: CivilTime | null): RepeatSpec {
  const base: RepeatSpec = {
    fromCompletion: false,
    every: 1,
    unit: 'day',
    weekdays: [],
    monthMode: 'date',
    start,
    time,
    end: null,
  };
  switch (id) {
    case 'day':
      return base;
    case 'workday':
      return { ...base, unit: 'workday' };
    case 'week':
      return { ...base, unit: 'week', weekdays: [isoWeekday(start)] };
    case 'month':
      return { ...base, unit: 'month' };
    case 'year':
      return { ...base, unit: 'year' };
  }
}

/**
 * Reads a parsed rule back into a builder spec, or null when the builder can't show it
 * (several month days, nth workdays, …).
 */
export function specFromRule(
  rule: RecurrenceRule,
  start: CivilDate,
  time: CivilTime | null,
  daysOff: number[],
): RepeatSpec | null {
  const p = rule.pattern;
  const base = {
    fromCompletion: rule.fromCompletion,
    start,
    time: rule.time ?? time,
    end: rule.end,
    weekdays: [] as number[],
    monthMode: 'date' as MonthMode,
  };
  switch (p.type) {
    case 'interval':
      if (p.unit === 'minute' || p.unit === 'hour') return null;
      if (p.unit === 'week') return { ...base, every: p.n, unit: 'week', weekdays: [isoWeekday(start)] };
      return { ...base, every: p.n, unit: p.unit };
    case 'weekdays': {
      const workdays = [1, 2, 3, 4, 5, 6, 7].filter((d) => !daysOff.includes(d));
      if (p.n === 1 && p.days.length === workdays.length && workdays.every((d) => p.days.includes(d)))
        return { ...base, every: 1, unit: 'workday' };
      return { ...base, every: p.n, unit: 'week', weekdays: [...p.days].sort() };
    }
    case 'monthDays':
      if (p.days.length !== 1 || (p.n ?? 1) > 1) return null;
      if (p.days[0] === -1) return { ...base, every: 1, unit: 'month', monthMode: 'last' };
      return p.days[0] === start.d ? { ...base, every: 1, unit: 'month' } : null;
    case 'nthWeekday': {
      const it = p.items[0];
      if (p.items.length !== 1 || !it || it.month !== null || (p.n ?? 1) > 1) return null;
      if (it.weekday !== isoWeekday(start)) return null;
      if (it.nth === -1 && isLastWeekdayOfMonth(start))
        return { ...base, every: 1, unit: 'month', monthMode: 'lastWeekday' };
      if (it.nth !== nthOfMonth(start)) return null;
      return { ...base, every: 1, unit: 'month', monthMode: 'weekday' };
    }
    case 'yearDates': {
      const d = p.dates[0];
      if (p.dates.length !== 1 || !d || d.m !== start.m || d.d !== start.d) return null;
      return { ...base, every: 1, unit: 'year' };
    }
    default:
      return null;
  }
}

/** Matches " at 9am", " at 09:30", " at 5:15 pm" inside a recurrence text. */
const AT_TIME = /\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?(?=\s|$)/i;
/** Where an "at …" goes: before " starting / from / until / for / ending", else at the end. */
const TAIL = /\s+(?:starting|from|until|for|ending)\s/i;

/** Sets (or removes, with null) the time in a recurrence text. */
export function withRepeatTime(text: string, time: CivilTime | null): string {
  const s = text.replace(AT_TIME, '');
  if (!time) return s;
  const at = ` at ${clockText(time)}`;
  const m = TAIL.exec(s);
  return m ? s.slice(0, m.index) + at + s.slice(m.index) : s + at;
}
