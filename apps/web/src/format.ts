/** Display helpers: date chips, durations, named colors. */
import {
  compareDates,
  dayNumber,
  instantToLocal,
  isoWeekday,
  minutesOf,
  parseDueDate,
  type CivilDate,
  type CivilTime,
  type Deadline,
  type Due,
  type Duration,
} from '@todontist/core';
import { dueLocal } from '@todontist/client';
import type { Settings } from '@todontist/sync';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const weekdayName = (d: CivilDate) => WEEKDAYS[isoWeekday(d) - 1]!;
export const monthShort = (m: number) => MONTHS[m - 1]!;

export function formatTimeOfDay(t: CivilTime, format: Settings['timeFormat']): string {
  if (format === '24h') return `${String(t.h).padStart(2, '0')}:${String(t.mi).padStart(2, '0')}`;
  const h = t.h % 12 === 0 ? 12 : t.h % 12;
  const ap = t.h < 12 ? 'AM' : 'PM';
  return t.mi ? `${h}:${String(t.mi).padStart(2, '0')} ${ap}` : `${h} ${ap}`;
}

export function todayDate(settings: Settings, now: Date): CivilDate {
  return instantToLocal(now, settings.timezone).date;
}

export type DateFormat = Settings['dateFormat'];

/** "Dec 20" (MDY / YMD) or "20 Dec" (DMY); the year is added when it isn't `thisYear`. */
export function shortDate(date: CivilDate, fmt: DateFormat = 'MDY', thisYear?: number): string {
  const base = fmt === 'DMY' ? `${date.d} ${monthShort(date.m)}` : `${monthShort(date.m)} ${date.d}`;
  if (thisYear === undefined || date.y === thisYear) return base;
  return fmt === 'YMD' ? `${date.y} ${base}` : `${base} ${date.y}`;
}

/** "Fri, Dec 20 2026" for tooltips and previews; the year is left out when it is `thisYear`. */
export function longDate(date: CivilDate, fmt: DateFormat = 'MDY', thisYear = Number.NaN): string {
  return `${weekdayName(date).slice(0, 3)}, ${shortDate(date, fmt, thisYear)}`;
}

/** "Today", "Tomorrow", "Yesterday", "Friday" (within a week), "Dec 20", "Dec 20 2027". */
export function relativeDay(date: CivilDate, today: CivilDate, fmt: DateFormat = 'MDY'): string {
  const diff = dayNumber(date) - dayNumber(today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return weekdayName(date);
  return shortDate(date, fmt, today.y);
}

export type ChipTone = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later';

export interface DueChip {
  label: string;
  tone: ChipTone;
  recurring: boolean;
  /** Full text for tooltips. */
  title: string;
}

export function dueChip(due: Due | null, settings: Settings, now: Date): DueChip | null {
  const l = dueLocal(due, settings.timezone);
  if (!l || !due) return null;
  const nowLocal = instantToLocal(now, settings.timezone);
  const today = nowLocal.date;
  const diff = dayNumber(l.date) - dayNumber(today);
  let tone: ChipTone =
    diff < 0 ? 'overdue' : diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff < 7 ? 'week' : 'later';
  if (diff === 0 && l.time && nowLocal.time && minutesOf(l.time) < minutesOf(nowLocal.time)) tone = 'overdue';
  const time = l.time ? ` ${formatTimeOfDay(l.time, settings.timeFormat)}` : '';
  const label = relativeDay(l.date, today, settings.dateFormat) + time;
  let title = longDate(l.date, settings.dateFormat) + time;
  if (due.isRecurring) title += ` · ${due.string}`;
  if (diff < 0) title += ` · overdue by ${plural(-diff, 'day')}`;
  return { label, tone, recurring: due.isRecurring, title };
}

export function deadlineChip(deadline: Deadline | null, settings: Settings, now: Date): DueChip | null {
  if (!deadline) return null;
  const p = parseDueDate(deadline.date);
  if (!p) return null;
  const today = todayDate(settings, now);
  const c = compareDates(p.local.date, today);
  const diff = dayNumber(p.local.date) - dayNumber(today);
  return {
    label: relativeDay(p.local.date, today, settings.dateFormat),
    tone: c < 0 ? 'overdue' : diff <= 1 ? 'today' : 'later',
    recurring: false,
    title:
      `Deadline: ${longDate(p.local.date, settings.dateFormat)}` +
      (diff < 0
        ? ` · missed by ${plural(-diff, 'day')}`
        : diff > 0
          ? ` · in ${plural(diff, 'day')}`
          : ' · today'),
  };
}

export function durationLabel(d: Duration | null): string | null {
  if (!d) return null;
  if (d.unit === 'day') return `${d.amount}d`;
  const h = Math.floor(d.amount / 60);
  const m = d.amount % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

/** Heading for a day in Upcoming / day groups: "Dec 7 · Today · Monday". */
export function dayHeading(date: CivilDate, today: CivilDate, fmt: DateFormat = 'MDY'): string {
  const rel = relativeDay(date, today, fmt);
  const base = shortDate(date, fmt, today.y);
  const parts = [base];
  if (rel === 'Today' || rel === 'Tomorrow') parts.push(rel);
  parts.push(weekdayName(date));
  return parts.join(' · ');
}

/** Named colors (API names, our own values). */
export const COLORS: Record<string, { name: string; hex: string }> = {
  berry_red: { name: 'Berry red', hex: '#b8255f' },
  red: { name: 'Red', hex: '#d63c3c' },
  orange: { name: 'Orange', hex: '#e8873a' },
  yellow: { name: 'Yellow', hex: '#d6b23a' },
  olive_green: { name: 'Olive green', hex: '#a3a838' },
  lime_green: { name: 'Lime green', hex: '#7cb342' },
  green: { name: 'Green', hex: '#3f9a4e' },
  mint_green: { name: 'Mint green', hex: '#5fc1a2' },
  teal: { name: 'Teal', hex: '#2b8a8a' },
  sky_blue: { name: 'Sky blue', hex: '#4fa6d6' },
  light_blue: { name: 'Light blue', hex: '#7ab3e0' },
  blue: { name: 'Blue', hex: '#3d6fd6' },
  grape: { name: 'Grape', hex: '#8a4fc4' },
  violet: { name: 'Violet', hex: '#a768d4' },
  lavender: { name: 'Lavender', hex: '#c497d9' },
  magenta: { name: 'Magenta', hex: '#d04fa1' },
  salmon: { name: 'Salmon', hex: '#e8918a' },
  charcoal: { name: 'Charcoal', hex: '#7d7d7d' },
  grey: { name: 'Grey', hex: '#a8a8a8' },
  taupe: { name: 'Taupe', hex: '#a39282' },
};

export const colorHex = (name: string | null | undefined) =>
  (name && COLORS[name]?.hex) || (name?.startsWith('#') ? name : COLORS.charcoal!.hex);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
