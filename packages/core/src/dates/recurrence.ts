/**
 * Recurring dates: grammar → rule AST, first occurrence, next occurrence on completion, and ranges.
 * The due's `string` stays the source of truth; rules are re-parsed from it whenever needed, so any
 * relative bound ("until next friday", "for 3 weeks") is rewritten to an absolute date when parsing.
 */
import {
  addDays,
  compareDates,
  compareLocal,
  daysInMonth,
  dayNumber,
  formatDate,
  fromLocalMinutes,
  isoWeekday,
  localMinutes,
  minutesOf,
  nthWeekdayOfMonth,
  sameDate,
  startOfWeek,
  type CivilDate,
  type CivilTime,
  type LocalDateTime,
} from './civil.js';
import { resolveContext, type DateContext, type ResolvedContext } from './context.js';
import {
  amount,
  attempt,
  Cursor,
  dateExpr,
  dayOfMonth,
  isWorkday,
  longest,
  monthName,
  nthWorkdayOfMonth,
  shift,
  timeExpr,
  weekdayName,
  weekOrdinal,
  type Hit,
} from './grammar.js';
import {
  lookupOrdinal,
  lookupUnit,
  lookupWeekday,
  MASK,
  tokenize,
  type Token,
  type Unit,
} from './lexicon.js';

export type IntervalUnit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year' | 'workday';

export type RecurrencePattern =
  | { type: 'interval'; unit: IntervalUnit; n: number }
  /** Weekly on these ISO weekdays; n = 2 for "every other …" */
  | { type: 'weekdays'; days: number[]; n: number }
  /** Monthly on these days; -1 = last day. Days past the month's end clamp to its last day. */
  | { type: 'monthDays'; days: number[]; n?: number }
  | { type: 'yearDates'; dates: { m: number; d: number }[] }
  /** nth (1–5, -1 = last) weekday, in a given month or every month */
  | { type: 'nthWeekday'; items: { nth: number; weekday: number; month: number | null }[]; n?: number }
  /** nth workday of each month (-1 = last) */
  | { type: 'workdays'; items: number[] };

export interface RecurrenceRule {
  /** `every!` / `after`: count from the completion date instead of the scheduled date. */
  fromCompletion: boolean;
  pattern: RecurrencePattern;
  time: CivilTime | null;
  /** Inclusive lower bound (and anchor for intervals). */
  start: CivilDate | null;
  /** Inclusive upper bound. */
  end: CivilDate | null;
}

export interface RecurrenceOptions {
  daysOff: number[];
  startDay: number;
}

// ---------------------------------------------------------------------------------------------
// Grammar

const PRESETS: Record<string, RecurrencePattern> = {
  daily: { type: 'interval', unit: 'day', n: 1 },
  weekly: { type: 'interval', unit: 'week', n: 1 },
  fortnightly: { type: 'interval', unit: 'week', n: 2 },
  biweekly: { type: 'interval', unit: 'week', n: 2 },
  monthly: { type: 'interval', unit: 'month', n: 1 },
  quarterly: { type: 'interval', unit: 'month', n: 3 },
  yearly: { type: 'interval', unit: 'year', n: 1 },
  annually: { type: 'interval', unit: 'year', n: 1 },
  hourly: { type: 'interval', unit: 'hour', n: 1 },
};

export const RECURRENCE_HEADS = new Set<string | undefined>([
  'every',
  'every!',
  'ev',
  'ev!',
  'each',
  'after',
  ...Object.keys(PRESETS),
]);

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

function interval(unit: Unit, n: number): RecurrencePattern | null {
  if (n < 1) return null;
  if (unit === 'quarter') return { type: 'interval', unit: 'month', n: 3 * n };
  return { type: 'interval', unit, n };
}

function list<T>(c: Cursor, item: () => T | null): T[] | null {
  const first = item();
  if (first === null) return null;
  const out = [first];
  for (;;) {
    const next = attempt(c, () => {
      if (!c.accept(',', 'and', '&')) return null;
      c.accept('and');
      return item();
    });
    if (next === null) return out;
    out.push(next);
  }
}

/** Weekday name, also plural ("mondays"). */
function weekdayItem(c: Cursor): number | null {
  const w = weekdayName(c);
  if (w !== null) return w;
  const word = c.word();
  if (word?.endsWith('s')) {
    const plural = lookupWeekday(word.slice(0, -1));
    if (plural !== null) {
      c.i++;
      return plural;
    }
  }
  return null;
}

const weekdayList = (c: Cursor) => list(c, () => weekdayItem(c));

function workdayWord(c: Cursor): boolean {
  return c.accept('workday', 'workdays', 'weekday', 'weekdays') || c.acceptSeq(['business', 'day']);
}

// every 1st wed jan, 3rd thu jul / every last fri
function nthWeekdayPattern(c: Cursor): RecurrencePattern | null {
  const items = list(c, () =>
    attempt(c, () => {
      c.accept('the');
      const nth = weekOrdinal(c);
      if (nth === null) return null;
      const weekday = weekdayItem(c);
      if (weekday === null) return null;
      const month = attempt(c, () => {
        c.accept('of', 'in');
        c.accept('the', 'each', 'every');
        return c.accept('month') ? 0 : monthName(c);
      });
      return { nth, weekday, month: month || null };
    }),
  );
  return items ? { type: 'nthWeekday', items } : null;
}

// every 2, 15, 27 / every 27th / every last day
function monthDaysPattern(c: Cursor): RecurrencePattern | null {
  const days = list(c, () =>
    attempt(c, () => {
      c.accept('the');
      if (c.acceptSeq(['last', 'day'])) return -1;
      if (c.acceptSeq(['first', 'day'])) return 1;
      return dayOfMonth(c);
    }),
  );
  if (!days) return null;
  attempt(c, () => {
    c.accept('of');
    c.accept('the', 'each', 'every');
    return c.accept('month') || null;
  });
  return { type: 'monthDays', days };
}

// every 14 jan, 14 apr / every jan 14
function yearDatesPattern(c: Cursor): RecurrencePattern | null {
  const dates = list(c, () =>
    longest(
      c,
      () => {
        const m = monthName(c);
        if (m === null) return null;
        const d = dayOfMonth(c);
        return d === null ? null : { m, d };
      },
      () => {
        c.accept('the');
        const d = dayOfMonth(c, true);
        if (d === null) return null;
        c.accept('of');
        const m = monthName(c);
        return m === null ? null : { m, d };
      },
    ),
  );
  return dates ? { type: 'yearDates', dates } : null;
}

function body(c: Cursor, x: ResolvedContext): RecurrencePattern | null {
  const workdays = ALL_DAYS.filter((d) => !x.daysOff.includes(d));
  return longest<RecurrencePattern>(
    c,
    // every week on mon / every other week on mon, fri / every 3 weeks on tue
    () => {
      let n: number | null = null;
      const a = attempt(c, () => {
        const r = amount(c, false);
        return r?.unit === 'week' ? r : null;
      });
      if (a) n = a.n;
      else if (c.accept('other')) n = c.accept('week', 'weeks') ? 2 : null;
      else if (c.accept('week')) n = 1;
      if (n === null || n < 1) return null;
      c.accept('on'); // optional: the original app writes "every 2 weeks Sun at 12:00 pm"
      const days = weekdayList(c);
      return days ? { type: 'weekdays', days, n } : null;
    },
    // every month on the 15th / every 2 months on the last fri (the original app's wording)
    () => {
      let n = 1;
      const a = attempt(c, () => {
        const r = amount(c, false);
        return r?.unit === 'month' ? r : null;
      });
      if (a) n = a.n;
      else if (c.accept('other')) n = c.accept('month', 'months') ? 2 : 0;
      else if (!c.accept('month')) return null;
      if (n < 1) return null;
      c.accept('on');
      const p = longest<RecurrencePattern>(
        c,
        () => monthDaysPattern(c),
        () => nthWeekdayPattern(c),
      );
      if (!p) return null;
      if (p.type === 'nthWeekday' && p.items.some((it) => it.month !== null)) return null;
      return n > 1 ? { ...p, n } : p;
    },
    // every year on jan 5
    () => {
      if (!c.accept('year')) return null;
      c.accept('on');
      return yearDatesPattern(c);
    },
    // every other week / every other fri
    () => {
      if (!c.accept('other')) return null;
      const unit = lookupUnit(c.word());
      if (unit && unit !== 'workday') {
        c.i++;
        return interval(unit, 2);
      }
      const days = weekdayList(c);
      return days ? { type: 'weekdays', days, n: 2 } : null;
    },
    // every 3 days / every 2 workdays
    () => {
      const a = amount(c, false);
      return a ? interval(a.unit, a.n) : null;
    },
    // every day [except sat] / week / month / workday / weekend
    () => {
      if (workdayWord(c)) return { type: 'weekdays', days: workdays, n: 1 };
      if (c.accept('weekend', 'weekends')) return { type: 'weekdays', days: [...x.daysOff], n: 1 };
      const unit = lookupUnit(c.word());
      if (!unit || unit === 'workday' || c.word()!.length === 1) return null;
      c.i++;
      if (unit === 'day') {
        const except = attempt(c, () => (c.accept('except', 'excluding', 'but') ? weekdayList(c) : null));
        if (except) return { type: 'weekdays', days: ALL_DAYS.filter((d) => !except.includes(d)), n: 1 };
      }
      return interval(unit, 1);
    },
    () => {
      const days = weekdayList(c);
      return days ? { type: 'weekdays', days, n: 1 } : null;
    },
    () => nthWeekdayPattern(c),
    // every 15th workday, first workday, last workday
    () => {
      const items = list(c, () =>
        attempt(c, () => {
          c.accept('the');
          const nth = lookupOrdinal(c.word());
          if (nth === null || nth === 0 || nth > 23) return null;
          c.i++;
          return workdayWord(c) ? nth : null;
        }),
      );
      return items ? { type: 'workdays', items } : null;
    },
    () => monthDaysPattern(c),
    () => yearDatesPattern(c),
  );
}

interface Clause {
  kind: 'start' | 'end';
  from: number;
  to: number;
  date: CivilDate | null;
}

interface RawRecurrence {
  rule: RecurrenceRule;
  forSpan: { n: number; unit: Unit } | null;
  clauses: Clause[];
}

function recurrenceExpr(c: Cursor, x: ResolvedContext): RawRecurrence | null {
  return attempt(c, () => {
    let fromCompletion = false;
    let pattern: RecurrencePattern | null = null;
    const head = c.word();
    if (head === undefined) return null;
    if (PRESETS[head]) {
      c.i++;
      pattern = PRESETS[head];
    } else if (c.accept('after')) {
      const a = amount(c);
      if (!a) return null;
      fromCompletion = true;
      pattern = interval(a.unit, a.n);
    } else if (c.accept('every!', 'ev!')) {
      fromCompletion = true;
      pattern = body(c, x);
    } else if (c.accept('every', 'ev', 'each')) {
      fromCompletion = c.accept('!');
      pattern = body(c, x);
    }
    // "every 5pm" / "every morning": daily, with the time picked up by the modifier loop
    if (!pattern && RECURRENCE_HEADS.has(head)) {
      const save = c.i;
      if (timeExpr(c)) pattern = { type: 'interval', unit: 'day', n: 1 };
      c.i = save;
    }
    if (!pattern) return null;

    const rule: RecurrenceRule = { fromCompletion, pattern, time: null, start: null, end: null };
    let forSpan: RawRecurrence['forSpan'] = null;
    const clauses: Clause[] = [];

    for (;;) {
      if (!rule.time) {
        const t = attempt(c, () => {
          c.accept(',');
          return timeExpr(c);
        });
        if (t) {
          rule.time = t;
          continue;
        }
      }
      const from = c.i;
      const start = attempt(c, () => {
        if (!c.accept('starting', 'start', 'starts', 'from', 'beginning', 'begin', 'commencing')) return null;
        return longest<{ date: CivilDate | null; time: CivilTime | null }>(
          c,
          () => {
            const t = timeExpr(c);
            return t ? { date: null, time: t } : null;
          },
          () => {
            const d = dateExpr(c, x);
            return d && 'date' in d ? d : null;
          },
        );
      });
      if (start) {
        if (start.date) rule.start = start.date;
        if (start.time && !rule.time) rule.time = start.time;
        if (start.date) clauses.push({ kind: 'start', from, to: c.i, date: start.date });
        continue;
      }
      const end = attempt(c, () => {
        if (!c.accept('ending', 'until', 'till', 'til', 'end', 'ends', 'through')) return null;
        const d = dateExpr(c, x);
        return d && 'date' in d ? d : null;
      });
      if (end) {
        rule.end = end.date;
        clauses.push({ kind: 'end', from, to: c.i, date: end.date });
        continue;
      }
      const span = attempt(c, () => (c.accept('for') ? amount(c) : null));
      if (span) {
        forSpan = span;
        clauses.push({ kind: 'end', from, to: c.i, date: null });
        continue;
      }
      return { rule, forSpan, clauses };
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Occurrence math

function matches(p: RecurrencePattern, d: CivilDate, o: RecurrenceOptions): boolean {
  const dim = daysInMonth(d.y, d.m);
  switch (p.type) {
    case 'interval':
      return true;
    case 'weekdays':
      return p.days.includes(isoWeekday(d));
    case 'monthDays':
      return p.days.some((day) => (day === -1 ? d.d === dim : d.d === Math.min(day, dim)));
    case 'yearDates':
      return p.dates.some((x) => x.m === d.m && d.d === Math.min(x.d, dim));
    case 'nthWeekday':
      return p.items.some((it) => {
        if (it.month !== null && it.month !== d.m) return false;
        const hit = nthWeekdayOfMonth(d.y, d.m, it.weekday, it.nth);
        return hit !== null && sameDate(hit, d);
      });
    case 'workdays':
      return p.items.some((nth) => {
        const hit = nthWorkdayOfMonth(d.y, d.m, nth, o.daysOff);
        return hit !== null && sameDate(hit, d);
      });
  }
}

const weekDiff = (a: CivilDate, b: CivilDate, startDay: number) =>
  Math.round((dayNumber(startOfWeek(b, startDay)) - dayNumber(startOfWeek(a, startDay))) / 7);

/** Scan limit for pattern rules: enough to reach Feb 29 eight years out. */
const SCAN_DAYS = 366 * 9;

/** The first occurrence strictly after `from` (by date for patterns, by time for sub-day intervals). */
function step(rule: RecurrenceRule, from: LocalDateTime, o: RecurrenceOptions): LocalDateTime | null {
  const p = rule.pattern;
  const time = rule.time ?? from.time;
  if (p.type === 'interval') {
    if (p.unit === 'minute' || p.unit === 'hour') {
      const mins = p.n * (p.unit === 'hour' ? 60 : 1);
      return fromLocalMinutes(
        localMinutes({ date: from.date, time: from.time ?? time ?? { h: 0, mi: 0 } }) + mins,
      );
    }
    const x = { daysOff: o.daysOff } as ResolvedContext;
    return { date: shift({ date: from.date, time: null }, p.n, p.unit, x).date, time };
  }
  for (let k = 1; k <= SCAN_DAYS; k++) {
    const d = addDays(from.date, k);
    if (!matches(p, d, o)) continue;
    if (p.type === 'weekdays' && p.n > 1 && weekDiff(from.date, d, o.startDay) % p.n !== 0) continue;
    if ((p.type === 'monthDays' || p.type === 'nthWeekday') && (p.n ?? 1) > 1) {
      if ((d.y * 12 + d.m - (from.date.y * 12 + from.date.m)) % p.n! !== 0) continue;
    }
    return { date: d, time };
  }
  return null;
}

const isFuture = (cand: LocalDateTime, now: LocalDateTime) =>
  cand.time ? localMinutes(cand) > localMinutes(now) : compareDates(cand.date, now.date) >= 0;

const MAX_STEPS = 100_000;

/**
 * The due after `current` once the task is completed at `completedAt` (both local wall time).
 * The result is always in the future: missed occurrences are skipped, and weekday rules snap to the
 * next matching day. Returns null once the rule's end date has passed.
 */
export function nextOccurrence(
  rule: RecurrenceRule,
  current: LocalDateTime,
  completedAt: LocalDateTime,
  o: RecurrenceOptions,
): LocalDateTime | null {
  const p = rule.pattern;
  const subDay = p.type === 'interval' && (p.unit === 'minute' || p.unit === 'hour');
  const base: LocalDateTime = rule.fromCompletion
    ? subDay
      ? completedAt
      : { date: completedAt.date, time: rule.time ?? current.time }
    : current;
  let cand = step(rule, base, o);
  for (let i = 0; cand && i < MAX_STEPS; i++) {
    const beforeStart = rule.start && compareDates(cand.date, rule.start) < 0;
    if (isFuture(cand, completedAt) && !beforeStart) break;
    cand = step(rule, cand, o);
  }
  if (!cand || (rule.end && compareDates(cand.date, rule.end) > 0)) return null;
  return cand;
}

/** First occurrence of a freshly typed rule, on or after now (or its start date). */
export function firstOccurrence(rule: RecurrenceRule, x: ResolvedContext): LocalDateTime | null {
  const p = rule.pattern;
  const o = { daysOff: x.daysOff, startDay: x.startDay };
  const now: LocalDateTime = { date: x.today, time: x.nowTime };
  const time = rule.time;
  const passedToday = (d: CivilDate) =>
    time !== null && sameDate(d, x.today) && minutesOf(time) < minutesOf(x.nowTime);
  let cand: LocalDateTime | null;

  if (p.type === 'interval') {
    const anchor = rule.start ?? x.today;
    if (p.unit === 'minute' || p.unit === 'hour') {
      const nextHour = fromLocalMinutes(Math.ceil((localMinutes(now) + 1) / 60) * 60);
      cand = rule.start || time ? { date: anchor, time: time ?? { h: 0, mi: 0 } } : nextHour;
    } else {
      let date = anchor;
      if (p.unit === 'workday')
        while (!isWorkday(date, x.daysOff) && x.daysOff.length < 7) date = addDays(date, 1);
      cand = { date, time };
    }
    const unitDaily = p.unit === 'day' || p.unit === 'workday';
    for (let i = 0; cand && i < MAX_STEPS; i++) {
      const behind =
        p.unit === 'minute' || p.unit === 'hour'
          ? compareLocal(cand, now) < 0
          : compareDates(cand.date, x.today) < 0 || (unitDaily && passedToday(cand.date));
      if (!behind) break;
      cand = step(rule, cand, o);
    }
  } else {
    let lower = rule.start && compareDates(rule.start, x.today) > 0 ? rule.start : x.today;
    // "every other fri" starts on the second Friday
    if (p.type === 'weekdays' && p.n > 1 && !rule.start) lower = addDays(lower, 7);
    cand = null;
    for (let k = 0; k <= SCAN_DAYS; k++) {
      const d = addDays(lower, k);
      if (matches(p, d, o) && !passedToday(d)) {
        cand = { date: d, time };
        break;
      }
    }
  }
  if (!cand || (rule.end && compareDates(cand.date, rule.end) > 0)) return null;
  return cand;
}

/** Occurrences from `current` onwards whose date falls within [from, to]. */
export function occurrencesBetween(
  rule: RecurrenceRule,
  current: LocalDateTime,
  from: CivilDate,
  to: CivilDate,
  o: RecurrenceOptions,
  limit = 500,
): LocalDateTime[] {
  const out: LocalDateTime[] = [];
  let cand: LocalDateTime | null = current;
  for (let i = 0; cand && out.length < limit && i < MAX_STEPS; i++) {
    if (compareDates(cand.date, to) > 0 || (rule.end && compareDates(cand.date, rule.end) > 0)) break;
    if (compareDates(cand.date, from) >= 0) out.push(cand);
    cand = step(rule, cand, o);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Public parsing API

export interface ParsedRecurrence {
  rule: RecurrenceRule;
  /** The first due; null if the bounds leave no occurrence. */
  first: LocalDateTime | null;
  /** The text to store as `due.string`, with relative bounds made absolute. */
  string: string;
  /** Character range of the match within the input. */
  start: number;
  end: number;
}

function build(
  text: string,
  toks: Token[],
  from: number,
  raw: RawRecurrence,
  x: ResolvedContext,
  to: number,
) {
  const { rule, forSpan, clauses } = raw;
  const first = firstOccurrence(rule, x);
  if (forSpan && first) {
    const until = shift({ date: first.date, time: null }, forSpan.n, forSpan.unit, x).date;
    rule.end = addDays(until, -1);
  }
  // Rebuild the string with bound clauses replaced by absolute dates.
  const startChar = toks[from]!.start;
  const endChar = toks[to - 1]!.end;
  let out = '';
  let pos = startChar;
  for (const cl of clauses) {
    out += text.slice(pos, toks[cl.from]!.start);
    pos = toks[cl.to - 1]!.end;
    out += cl.kind === 'start' ? `starting ${formatDate(cl.date!)}` : `until ${formatDate(rule.end!)}`;
  }
  out += text.slice(pos, endChar);
  return {
    rule,
    first: first && rule.end && compareDates(first.date, rule.end) > 0 ? null : first,
    string: out.replace(/\s+/g, ' ').trim(),
    start: startChar,
    end: endChar,
  };
}

/** Parses text that is entirely a recurring date ("every mon, fri at 9am"). */
export function parseRecurrence(text: string, ctx: DateContext): ParsedRecurrence | null {
  const x = resolveContext(ctx);
  const toks = tokenize(text);
  if (toks.length === 0) return null;
  const c = new Cursor(toks);
  const raw = recurrenceExpr(c, x);
  if (!raw || !c.done) return null;
  return build(text, toks, 0, raw, x, c.i);
}

/** Finds the first recurring date inside longer text (for Quick Add). */
export function findRecurrence(text: string, ctx: DateContext): ParsedRecurrence | null {
  const toks = tokenize(text);
  for (let i = 0; i < toks.length; i++) {
    const r = recurrenceAt(text, toks, i, ctx);
    if (r) return r;
  }
  return null;
}

/**
 * Matches a recurring date starting exactly at token `i` (tokens from `tokenize(text)`).
 * Tokens containing U+0001 (masked text) end the match. `next` is the index after the last token used.
 */
export function recurrenceAt(
  text: string,
  toks: Token[],
  i: number,
  ctx: DateContext,
): (ParsedRecurrence & { next: number }) | null {
  if (!RECURRENCE_HEADS.has(toks[i]?.norm ?? '')) return null;
  let limit = i;
  while (limit < toks.length && !toks[limit]!.raw.includes(MASK)) limit++;
  const x = resolveContext(ctx);
  const c = new Cursor(toks, i, limit);
  const raw = recurrenceExpr(c, x);
  return raw ? { ...build(text, toks, i, raw, x, c.i), next: c.i } : null;
}

export type { Hit };
