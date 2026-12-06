/**
 * Calendar arithmetic on plain (civil) dates and wall-clock times, plus IANA time-zone conversion.
 * Everything here works on local "wall" values; instants only appear at the edges (now, fixed-TZ dues).
 */

export interface CivilDate {
  y: number;
  /** 1–12 */
  m: number;
  d: number;
}

export interface CivilTime {
  h: number;
  mi: number;
}

/** A local date, optionally with a wall-clock time (null = all-day). */
export interface LocalDateTime {
  date: CivilDate;
  time: CivilTime | null;
}

const DAY_MS = 86_400_000;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1] ?? 30;
}

export function isValidDate(y: number, m: number, d: number): boolean {
  return Number.isInteger(y) && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** Days since 1970-01-01. */
export function dayNumber(date: CivilDate): number {
  return Math.floor(Date.UTC(date.y, date.m - 1, date.d) / DAY_MS);
}

export function fromDayNumber(n: number): CivilDate {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

export const addDays = (date: CivilDate, n: number): CivilDate => fromDayNumber(dayNumber(date) + n);

/** Adds months, clamping the day to the target month's length (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date: CivilDate, n: number): CivilDate {
  const total = date.y * 12 + (date.m - 1) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return { y, m, d: Math.min(date.d, daysInMonth(y, m)) };
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: CivilDate): number {
  const w = (dayNumber(date) + 4) % 7; // 1970-01-01 was a Thursday
  const js = w < 0 ? w + 7 : w; // 0 = Sunday
  return js === 0 ? 7 : js;
}

export const compareDates = (a: CivilDate, b: CivilDate) => dayNumber(a) - dayNumber(b);
export const sameDate = (a: CivilDate, b: CivilDate) => a.y === b.y && a.m === b.m && a.d === b.d;
export const minutesOf = (t: CivilTime) => t.h * 60 + t.mi;

/** Minutes since the epoch on the local wall clock (all-day = start of day). */
export function localMinutes(l: LocalDateTime): number {
  return dayNumber(l.date) * 1440 + (l.time ? minutesOf(l.time) : 0);
}

export function fromLocalMinutes(total: number): LocalDateTime {
  const day = Math.floor(total / 1440);
  const rest = total - day * 1440;
  return { date: fromDayNumber(day), time: { h: Math.floor(rest / 60), mi: rest % 60 } };
}

/** Orders local values; an all-day value sorts before any time on the same day. */
export function compareLocal(a: LocalDateTime, b: LocalDateTime): number {
  const byDay = compareDates(a.date, b.date);
  if (byDay !== 0) return byDay;
  return (a.time ? minutesOf(a.time) : -1) - (b.time ? minutesOf(b.time) : -1);
}

/** First date on or after `from` with the given ISO weekday. */
export function nextWeekdayOnOrAfter(from: CivilDate, weekday: number): CivilDate {
  return addDays(from, (weekday - isoWeekday(from) + 7) % 7);
}

/** The nth (1–5, or -1 for last) given weekday of a month, or null if it doesn't exist. */
export function nthWeekdayOfMonth(y: number, m: number, weekday: number, nth: number): CivilDate | null {
  if (nth === -1) {
    const last: CivilDate = { y, m, d: daysInMonth(y, m) };
    return addDays(last, -((isoWeekday(last) - weekday + 7) % 7));
  }
  const first = nextWeekdayOnOrAfter({ y, m, d: 1 }, weekday);
  const d = first.d + (nth - 1) * 7;
  return d <= daysInMonth(y, m) ? { y, m, d } : null;
}

/** First day of the week containing `date`, for a week starting on `startDay` (ISO weekday). */
export function startOfWeek(date: CivilDate, startDay: number): CivilDate {
  return addDays(date, -((isoWeekday(date) - startDay + 7) % 7));
}

export const formatDate = (d: CivilDate) => `${pad(d.y, 4)}-${pad(d.m)}-${pad(d.d)}`;
export const formatTime = (t: CivilTime) => `${pad(t.h)}:${pad(t.mi)}`;

/** "YYYY-MM-DD" for all-day values, "YYYY-MM-DDTHH:mm:00" (floating) otherwise. */
export function formatLocal(l: LocalDateTime): string {
  return l.time ? `${formatDate(l.date)}T${formatTime(l.time)}:00` : formatDate(l.date);
}

const DUE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z)?)?$/;

/** Parses a due `date` string. `utc` is true for fixed-timezone ("…Z") values. */
export function parseDueDate(s: string): { local: LocalDateTime; utc: boolean } | null {
  const m = DUE_DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!isValidDate(y, mo, d)) return null;
  const time = m[4] === undefined ? null : { h: Number(m[4]), mi: Number(m[5]) };
  if (time && (time.h > 23 || time.mi > 59)) return null;
  return { local: { date: { y, m: mo, d }, time }, utc: m[7] === 'Z' };
}

// ---------------------------------------------------------------------------------------------
// Time zones

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** True if the runtime knows this IANA zone. */
export function isValidTimeZone(tz: string): boolean {
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

function wallParts(ms: number, tz: string) {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    y: out.year ?? 1970,
    m: out.month ?? 1,
    d: out.day ?? 1,
    h: (out.hour ?? 0) % 24,
    mi: out.minute ?? 0,
    s: out.second ?? 0,
  };
}

/** UTC offset of `tz` at an instant, in minutes (e.g. -300 for New York in winter). */
export function tzOffsetMinutes(ms: number, tz: string): number {
  const p = wallParts(ms, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** The wall-clock date and time of an instant in a zone. */
export function instantToLocal(instant: Date | string | number, tz: string): LocalDateTime {
  const ms = instant instanceof Date ? instant.getTime() : new Date(instant).getTime();
  const p = wallParts(ms, tz);
  return { date: { y: p.y, m: p.m, d: p.d }, time: { h: p.h, mi: p.mi } };
}

/**
 * The instant at which a zone's wall clock shows `local` (all-day = midnight).
 * Times skipped by a DST jump resolve forward (02:30 on spring-forward day → 03:30).
 */
export function localToInstant(local: LocalDateTime, tz: string): number {
  const t = local.time ?? { h: 0, mi: 0 };
  const guess = Date.UTC(local.date.y, local.date.m - 1, local.date.d, t.h, t.mi);
  const off1 = tzOffsetMinutes(guess, tz);
  let ms = guess - off1 * 60_000;
  const off2 = tzOffsetMinutes(ms, tz);
  if (off2 !== off1) ms = guess - off2 * 60_000;
  return ms;
}
