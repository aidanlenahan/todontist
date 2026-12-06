/**
 * Recursive-descent grammar for natural-language dates ("tom 5pm", "3rd fri jan", "6 weeks before 21 Jul").
 * Every rule works on a token cursor and either returns a value (having advanced) or null (cursor restored).
 * Where alternatives overlap, `longest` keeps the one that consumed the most tokens.
 */
import {
  addDays,
  addMonths,
  compareDates,
  daysInMonth,
  fromLocalMinutes,
  instantToLocal,
  isoWeekday,
  isValidDate,
  localMinutes,
  minutesOf,
  nextWeekdayOnOrAfter,
  nthWeekdayOfMonth,
  startOfWeek,
  type CivilDate,
  type CivilTime,
} from './civil.js';
import type { ResolvedContext } from './context.js';
import {
  compactAmount,
  HOLIDAYS,
  lookupMonth,
  lookupNumber,
  lookupOrdinal,
  lookupUnit,
  lookupWeekday,
  TODAY_WORDS,
  TOMORROW_WORDS,
  YESTERDAY_WORDS,
  type Token,
  type Unit,
} from './lexicon.js';

export class Cursor {
  i: number;
  constructor(
    readonly toks: Token[],
    start = 0,
    readonly limit = toks.length,
  ) {
    this.i = start;
  }
  word(offset = 0): string | undefined {
    const k = this.i + offset;
    return k < this.limit ? this.toks[k]?.norm : undefined;
  }
  get done(): boolean {
    return this.i >= this.limit;
  }
  accept(...words: string[]): boolean {
    const w = this.word();
    if (w !== undefined && words.includes(w)) {
      this.i++;
      return true;
    }
    return false;
  }
  acceptSeq(words: string[]): boolean {
    for (let k = 0; k < words.length; k++) if (this.word(k) !== words[k]) return false;
    this.i += words.length;
    return true;
  }
}

export function attempt<T>(c: Cursor, fn: () => T | null): T | null {
  const start = c.i;
  const r = fn();
  if (r === null) c.i = start;
  return r;
}

/** Tries every alternative from the same position and keeps the one that consumed the most tokens. */
export function longest<T>(c: Cursor, ...alts: (() => T | null)[]): T | null {
  const start = c.i;
  let best: T | null = null;
  let bestEnd = start;
  for (const alt of alts) {
    c.i = start;
    const r = alt();
    if (r !== null && (best === null || c.i > bestEnd)) {
      best = r;
      bestEnd = c.i;
    }
  }
  c.i = best === null ? start : bestEnd;
  return best;
}

export interface Hit {
  date: CivilDate;
  time: CivilTime | null;
}

// ---------------------------------------------------------------------------------------------
// Times

const CLOCK_RE = /^(\d{1,2})(?:([:.])(\d{2}))?(am|pm|a|p)?$/;

/** "7pm", "7:30 pm", "16:00"; a bare hour ("10") only when `bare` is allowed (after "at"). */
export function clock(c: Cursor, bare: boolean): CivilTime | null {
  return attempt(c, () => {
    const m = CLOCK_RE.exec(c.word() ?? '');
    if (!m) return null;
    c.i++;
    let suffix = m[4];
    if (!suffix && (c.word() === 'am' || c.word() === 'pm')) {
      suffix = c.word();
      c.i++;
    }
    let h = Number(m[1]);
    const mi = m[3] ? Number(m[3]) : 0;
    if (mi > 59) return null;
    if (suffix) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (suffix.startsWith('p') ? 12 : 0);
    } else {
      if (h > 23 || m[2] === '.') return null;
      if (!m[3] && !bare) return null;
    }
    return { h, mi };
  });
}

const PERIODS: Record<string, number> = { morning: 9, afternoon: 12, evening: 19, night: 22 };
const NAMED_TIMES: Record<string, CivilTime> = {
  noon: { h: 12, mi: 0 },
  midday: { h: 12, mi: 0 },
  midnight: { h: 0, mi: 0 },
};

function namedTime(c: Cursor): CivilTime | null {
  return attempt(c, () => {
    if (c.accept('in')) {
      if (!c.accept('the')) return null;
    }
    const w = c.word();
    if (w === undefined) return null;
    const named = NAMED_TIMES[w];
    const hour = PERIODS[w];
    if (!named && hour === undefined) return null;
    c.i++;
    return named ?? { h: hour!, mi: 0 };
  });
}

export function timeExpr(c: Cursor): CivilTime | null {
  return longest(
    c,
    () => (c.accept('at', '@') ? (clock(c, true) ?? namedTime(c)) : null),
    () => clock(c, false),
    () => namedTime(c),
  );
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** The first year (from this year on) in which month/day exists and isn't in the past. */
export function upcoming(x: ResolvedContext, m: number, d: number, from = x.today): CivilDate | null {
  for (let k = 0; k <= 8; k++) {
    const y = from.y + k;
    if (isValidDate(y, m, d) && compareDates({ y, m, d }, from) >= 0) return { y, m, d };
  }
  return null;
}

export const isWorkday = (d: CivilDate, daysOff: number[]) => !daysOff.includes(isoWeekday(d));

export function addWorkdays(date: CivilDate, n: number, daysOff: number[]): CivilDate {
  if (daysOff.length >= 7) return addDays(date, n);
  const step = n < 0 ? -1 : 1;
  let d = date;
  for (let left = Math.abs(n); left > 0;) {
    d = addDays(d, step);
    if (isWorkday(d, daysOff)) left--;
  }
  return d;
}

export function shift(hit: Hit, n: number, unit: Unit, x: ResolvedContext): Hit {
  switch (unit) {
    case 'minute':
    case 'hour': {
      const base = { date: hit.date, time: hit.time ?? { h: 0, mi: 0 } };
      return fromLocalMinutes(localMinutes(base) + n * (unit === 'hour' ? 60 : 1));
    }
    case 'day':
      return { date: addDays(hit.date, n), time: hit.time };
    case 'week':
      return { date: addDays(hit.date, 7 * n), time: hit.time };
    case 'month':
      return { date: addMonths(hit.date, n), time: hit.time };
    case 'quarter':
      return { date: addMonths(hit.date, 3 * n), time: hit.time };
    case 'year':
      return { date: addMonths(hit.date, 12 * n), time: hit.time };
    case 'workday':
      return { date: addWorkdays(hit.date, n, x.daysOff), time: hit.time };
  }
}

/** "5 days", "a week", "2h", "an hour" */
export function amount(c: Cursor, allowArticle = true): { n: number; unit: Unit } | null {
  return longest(
    c,
    () => {
      const compact = compactAmount(c.word());
      if (!compact) return null;
      c.i++;
      return compact;
    },
    () => {
      const n = lookupNumber(c.word(), allowArticle);
      if (n === null) return null;
      c.i++;
      const unit = lookupUnit(c.word());
      if (!unit) return null;
      c.i++;
      return { n, unit };
    },
  );
}

function year(c: Cursor): number | null {
  return attempt(c, () => {
    c.accept(',');
    const w = c.word();
    if (!w || !/^\d{4}$/.test(w)) return null;
    const y = Number(w);
    if (y < 1970 || y > 2200) return null;
    c.i++;
    return y;
  });
}

export function monthName(c: Cursor): number | null {
  const m = lookupMonth(c.word());
  if (m === null) return null;
  c.i++;
  return m;
}

export function weekdayName(c: Cursor): number | null {
  const w = lookupWeekday(c.word());
  if (w === null) return null;
  c.i++;
  return w;
}

/** A day of the month: "27", "27th". Ordinal words too when `words`. */
export function dayOfMonth(c: Cursor, words = false): number | null {
  const w = c.word();
  if (w === undefined) return null;
  let n: number | null = null;
  if (/^\d{1,2}$/.test(w)) n = Number(w);
  else if (/^\d/.test(w) || words) n = lookupOrdinal(w);
  if (n === null || n < 1 || n > 31) return null;
  c.i++;
  return n;
}

/** An ordinal like "3rd" / "third" / "last" (-1), limited to 1–5 or last. */
export function weekOrdinal(c: Cursor): number | null {
  const n = lookupOrdinal(c.word());
  if (n === null || n === 0 || n > 5) return null;
  c.i++;
  return n;
}

// ---------------------------------------------------------------------------------------------
// Dates

const NUMERIC_RE = /^(\d{1,4})([/.-])(\d{1,2})(?:\2(\d{2,4}))?$/;

function numericDate(c: Cursor, x: ResolvedContext): CivilDate | null {
  const m = NUMERIC_RE.exec(c.word() ?? '');
  if (!m) return null;
  const [, a, sep, b, c3] = m as unknown as [string, string, string, string, string | undefined];
  if (sep !== '/' && c3 === undefined) return null;
  let result: CivilDate | null = null;
  if (a.length === 4) {
    if (c3 === undefined) return null;
    const y = Number(a);
    const mo = Number(b);
    const d = Number(c3);
    result = isValidDate(y, mo, d) ? { y, m: mo, d } : null;
  } else {
    if (a.length > 2) return null;
    const y = c3 === undefined ? undefined : c3.length === 2 ? 2000 + Number(c3) : Number(c3);
    const first: [number, number] = x.dateFormat === 'DMY' ? [Number(b), Number(a)] : [Number(a), Number(b)];
    for (const [mo, d] of [first, [first[1], first[0]] as [number, number]]) {
      if (y !== undefined) {
        if (isValidDate(y, mo, d)) {
          result = { y, m: mo, d };
          break;
        }
      } else if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        result = upcoming(x, mo, d);
        if (result) break;
      }
    }
  }
  if (result) c.i++;
  return result;
}

/** "jan 27", "january 27th, 2027", "27 jan", "27th of january", "the 27th", "27/1", "2027-01-27" */
function absoluteDate(c: Cursor, x: ResolvedContext): CivilDate | null {
  return longest(
    c,
    () => numericDate(c, x),
    () => {
      const m = monthName(c);
      if (m === null) return null;
      c.accept('the');
      const d = dayOfMonth(c);
      if (d === null) return null;
      const y = year(c);
      return y === null ? upcoming(x, m, d) : isValidDate(y, m, d) ? { y, m, d } : null;
    },
    () => {
      c.accept('the');
      const d = dayOfMonth(c, true);
      if (d === null) return null;
      c.accept('of');
      const m = monthName(c);
      if (m === null) return null;
      const y = year(c);
      return y === null ? upcoming(x, m, d) : isValidDate(y, m, d) ? { y, m, d } : null;
    },
    () => {
      // "the 27th" / "27th": the next 27th that exists
      c.accept('the');
      const w = c.word();
      if (!w || !/^\d{1,2}(st|nd|rd|th)$/.test(w)) return null;
      const d = dayOfMonth(c);
      if (d === null) return null;
      for (let k = 0; k < 12; k++) {
        const base = addMonths({ ...x.today, d: 1 }, k);
        if (d <= daysInMonth(base.y, base.m) && (k > 0 || d >= x.today.d)) return { ...base, d };
      }
      return null;
    },
  );
}

/** Month qualifier after "of"/"in": a month name (+year), "month" (this one), "next month". */
interface MonthQualifier {
  y: number;
  m: number;
  /** An explicit year or "next month": don't roll forward. */
  fixed: boolean;
  /** "of the month": roll month by month rather than year by year. */
  monthly?: boolean;
}

function monthQualifier(c: Cursor, x: ResolvedContext): MonthQualifier | null {
  return attempt(c, () => {
    if (!c.accept('of', 'in')) return null;
    c.accept('the', 'this');
    if (c.accept('month')) return { y: x.today.y, m: x.today.m, fixed: false, monthly: true };
    if (c.acceptSeq(['next', 'month'])) {
      const n = addMonths({ ...x.today, d: 1 }, 1);
      return { y: n.y, m: n.m, fixed: true };
    }
    const m = monthName(c);
    if (m === null) return null;
    const y = year(c);
    return { y: y ?? x.today.y, m, fixed: y !== null };
  });
}

/**
 * Resolves a "day within a month" rule: in the given month (rolling to next year if past, unless the
 * year was explicit) or, without a month, this month if still ahead else next month.
 */
function inMonth(
  x: ResolvedContext,
  q: MonthQualifier | null,
  pick: (y: number, m: number) => CivilDate | null,
): CivilDate | null {
  const monthly = q === null || q.monthly === true;
  let y = q?.y ?? x.today.y;
  let m = q?.m ?? x.today.m;
  for (let k = 0; k < 24; k++) {
    const d = pick(y, m);
    if (d && (compareDates(d, x.today) >= 0 || q?.fixed)) return d;
    if (q?.fixed) return null;
    const next = monthly ? addMonths({ y, m, d: 1 }, 1) : { y: y + 1, m, d: 1 };
    y = next.y;
    m = next.m;
  }
  return null;
}

function relativeWords(c: Cursor, x: ResolvedContext): Hit | null {
  const w = c.word();
  if (w === undefined) return null;
  const day = (n: number, time: CivilTime | null = null): Hit => ({ date: addDays(x.today, n), time });
  let hit: Hit | null = null;
  if (TODAY_WORDS.has(w)) hit = day(0);
  else if (TOMORROW_WORDS.has(w)) hit = day(1);
  else if (YESTERDAY_WORDS.has(w)) hit = day(-1);
  else if (w === 'tonight') hit = day(0, { h: 22, mi: 0 });
  if (hit) {
    c.i++;
    return hit;
  }
  if (c.acceptSeq(['day', 'after', 'tomorrow'])) return day(2);
  if (c.acceptSeq(['day', 'before', 'yesterday'])) return day(-2);
  return null;
}

function nextOrThis(c: Cursor, x: ResolvedContext): Hit | null {
  const hit = (date: CivilDate | null) => (date ? { date, time: null } : null);
  return attempt(c, () => {
    const t = x.today;
    if (c.accept('next')) {
      if (c.accept('week')) return hit(nextWeekdayOnOrAfter(addDays(t, 1), x.nextWeekDay));
      if (c.accept('month')) return hit(addMonths({ ...t, d: 1 }, 1));
      if (c.accept('year')) return hit({ y: t.y + 1, m: 1, d: 1 });
      if (c.accept('weekend')) return hit(addDays(nextWeekdayOnOrAfter(t, x.weekendDay), 7));
      if (c.accept('workday', 'weekday')) {
        let d = addDays(t, 1);
        while (!isWorkday(d, x.daysOff) && x.daysOff.length < 7) d = addDays(d, 1);
        return hit(d);
      }
      const wd = weekdayName(c);
      return wd === null ? null : hit(nextWeekdayOnOrAfter(addDays(t, 1), wd));
    }
    if (c.accept('this')) {
      if (c.accept('weekend')) return hit(nextWeekdayOnOrAfter(t, x.weekendDay));
      const wd = weekdayName(c);
      return wd === null ? null : hit(nextWeekdayOnOrAfter(t, wd));
    }
    if (c.accept('weekend')) return hit(nextWeekdayOnOrAfter(t, x.weekendDay));
    if (c.acceptSeq(['later', 'this', 'week'])) {
      const endOfWeek = addDays(startOfWeek(t, x.startDay), 6);
      const d = addDays(t, 2);
      return hit(
        compareDates(d, endOfWeek) <= 0 ? d : compareDates(t, endOfWeek) < 0 ? endOfWeek : addDays(t, 1),
      );
    }
    if (c.accept('someday') || c.acceptSeq(['some', 'day'])) return hit(addMonths(t, 2));
    return null;
  });
}

function endOrMid(c: Cursor, x: ResolvedContext): Hit | null {
  const hit = (date: CivilDate | null) => (date ? { date, time: null } : null);
  return attempt(c, () => {
    const t = x.today;
    if (c.accept('eom')) return hit({ ...t, d: daysInMonth(t.y, t.m) });
    if (c.accept('eow')) return hit(addDays(startOfWeek(t, x.startDay), 6));
    if (c.accept('eoy')) return hit({ y: t.y, m: 12, d: 31 });
    if (c.acceptSeq(['end', 'of'])) {
      c.accept('the', 'this');
      if (c.accept('month')) return hit({ ...t, d: daysInMonth(t.y, t.m) });
      if (c.accept('week')) return hit(addDays(startOfWeek(t, x.startDay), 6));
      if (c.accept('year')) return hit({ y: t.y, m: 12, d: 31 });
      const m = monthName(c);
      if (m === null) return null;
      const y = year(c);
      return hit(y === null ? upcoming(x, m, daysInMonth(t.y, m)) : { y, m, d: daysInMonth(y, m) });
    }
    // "mid january", "mid-january", "mid month"
    const w = c.word();
    if (w?.startsWith('mid-')) {
      const m = lookupMonth(w.slice(4));
      if (m === null) return null;
      c.i++;
      return hit(upcoming(x, m, 15));
    }
    if (c.accept('mid')) {
      if (c.accept('month')) return hit(inMonth(x, null, (y, mo) => ({ y, m: mo, d: 15 })));
      const m = monthName(c);
      if (m === null) return null;
      const y = year(c);
      return hit(y === null ? upcoming(x, m, 15) : { y, m, d: 15 });
    }
    return null;
  });
}

/** "first day", "last workday of march", "3rd friday jan", "last fri of the month" */
function ordinalInMonth(c: Cursor, x: ResolvedContext): Hit | null {
  return attempt(c, () => {
    c.accept('the');
    const nth = weekOrdinal(c);
    if (nth === null) return null;
    let pick: ((y: number, m: number) => CivilDate | null) | null = null;
    const wd = weekdayName(c);
    if (wd !== null) {
      pick = (y, m) => nthWeekdayOfMonth(y, m, wd, nth);
    } else if (nth === 1 || nth === -1) {
      if (c.accept('day')) {
        pick = (y, m) => ({ y, m, d: nth === 1 ? 1 : daysInMonth(y, m) });
      } else if (c.accept('workday', 'weekday') || c.acceptSeq(['business', 'day'])) {
        pick = (y, m) => nthWorkdayOfMonth(y, m, nth, x.daysOff);
      }
    }
    if (!pick) return null;
    const q = attempt(c, () => monthQualifier(c, x) ?? bareMonth(c, x));
    const date = inMonth(x, q, pick);
    return date ? { date, time: null } : null;
  });
}

/** "jan" right after an ordinal weekday ("3rd fri jan"), optionally with a year. */
function bareMonth(c: Cursor, x: ResolvedContext): MonthQualifier | null {
  const m = monthName(c);
  if (m === null) return null;
  const y = year(c);
  return { y: y ?? x.today.y, m, fixed: y !== null };
}

export function nthWorkdayOfMonth(y: number, m: number, nth: number, daysOff: number[]): CivilDate | null {
  const dim = daysInMonth(y, m);
  if (nth === -1) {
    for (let d = dim; d >= 1; d--) if (isWorkday({ y, m, d }, daysOff)) return { y, m, d };
    return null;
  }
  let count = 0;
  for (let d = 1; d <= dim; d++) {
    if (isWorkday({ y, m, d }, daysOff) && ++count === nth) return { y, m, d };
  }
  return null;
}

function holiday(c: Cursor, x: ResolvedContext): Hit | null {
  for (const [words, m, d] of HOLIDAYS) {
    if (c.acceptSeq(words)) {
      const date = upcoming(x, m, d);
      return date ? { date, time: null } : null;
    }
  }
  return null;
}

function lonelyWeekday(c: Cursor, x: ResolvedContext): Hit | null {
  const wd = weekdayName(c);
  return wd === null ? null : { date: nextWeekdayOnOrAfter(x.today, wd), time: null };
}

/** "in 5 days", "+2h", "3 weeks from now", "-3 days" */
function relativeAmount(c: Cursor, x: ResolvedContext): Hit | null {
  return attempt(c, () => {
    let sign = 1;
    let amt: { n: number; unit: Unit } | null;
    if (c.accept('in', '+')) {
      amt = amount(c);
    } else if (c.accept('-')) {
      sign = -1;
      amt = amount(c, false);
    } else {
      amt = amount(c);
      if (!amt || !(c.acceptSeq(['from', 'now']) || c.accept('later'))) return null;
    }
    if (!amt) return null;
    const n = sign * amt.n;
    if (amt.unit === 'minute' || amt.unit === 'hour') {
      const ms = x.nowMs + n * (amt.unit === 'hour' ? 3_600_000 : 60_000);
      return instantToLocal(ms, x.timezone);
    }
    return shift({ date: x.today, time: null }, n, amt.unit, x);
  });
}

/** "50 days before new year's eve", "2 weeks after tomorrow" */
function offsetDate(c: Cursor, x: ResolvedContext): Hit | null {
  return attempt(c, () => {
    const amt = amount(c);
    if (!amt) return null;
    const dir = c.accept('before') ? -1 : c.accept('after', 'from') ? 1 : 0;
    if (dir === 0) return null;
    const base = dateThenTime(c, x, false);
    if (!base) return null;
    if ((amt.unit === 'minute' || amt.unit === 'hour') && !base.time) return null;
    return shift(base, dir * amt.n, amt.unit, x);
  });
}

export function baseDate(c: Cursor, x: ResolvedContext, allowOffset = true): Hit | null {
  return attempt(c, () => {
    c.accept('on', 'due');
    return longest<Hit>(
      c,
      () => relativeWords(c, x),
      () => nextOrThis(c, x),
      () => endOrMid(c, x),
      () => ordinalInMonth(c, x),
      () => holiday(c, x),
      () => lonelyWeekday(c, x),
      () => {
        const d = absoluteDate(c, x);
        return d ? { date: d, time: null } : null;
      },
      () => relativeAmount(c, x),
      () => (allowOffset ? offsetDate(c, x) : null),
    );
  });
}

function dateThenTime(c: Cursor, x: ResolvedContext, allowOffset = true): Hit | null {
  return attempt(c, () => {
    const base = baseDate(c, x, allowOffset);
    if (!base) return null;
    const t = attempt(c, () => {
      c.accept(',');
      return timeExpr(c);
    });
    return { date: base.date, time: t ?? base.time };
  });
}

function timeThenDate(c: Cursor, x: ResolvedContext): Hit | null {
  return attempt(c, () => {
    const t = timeExpr(c);
    if (!t) return null;
    const base = attempt(c, () => {
      c.accept(',');
      return baseDate(c, x);
    });
    if (base) return { date: base.date, time: t };
    // A time alone means today, or tomorrow once that time has passed.
    const passed = minutesOf(t) < minutesOf(x.nowTime);
    return { date: passed ? addDays(x.today, 1) : x.today, time: t };
  });
}

export type DateExpr = Hit | { clear: true };

export function dateExpr(c: Cursor, x: ResolvedContext): DateExpr | null {
  return longest<DateExpr>(
    c,
    () => (c.acceptSeq(['no', 'date']) || c.acceptSeq(['no', 'due', 'date']) ? { clear: true } : null),
    () => dateThenTime(c, x),
    () => timeThenDate(c, x),
  );
}
