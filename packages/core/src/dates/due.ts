/** High-level date API: text → Due, finding dates inside text, and advancing recurring dues. */
import type { Due } from '../model.js';
import { formatLocal, instantToLocal, localToInstant, parseDueDate, type LocalDateTime } from './civil.js';
import { resolveContext, type DateContext } from './context.js';
import { Cursor, dateExpr } from './grammar.js';
import { MASK, tokenize } from './lexicon.js';
import { findRecurrence, nextOccurrence, parseRecurrence, type RecurrenceRule } from './recurrence.js';

export type DateParse = LocalDateTime | { clear: true };
/** A date found in longer text, with its character range. */
export type DateMatch = DateParse & { start: number; end: number };

/** Parses text that is entirely a one-off date ("tom 5pm"). `{clear: true}` for "no date". */
export function parseDate(text: string, ctx: DateContext): DateParse | null {
  const toks = tokenize(text).filter((t) => t.norm !== '.');
  if (toks.length === 0) return null;
  const c = new Cursor(toks);
  const r = dateExpr(c, resolveContext(ctx));
  return r && c.done ? r : null;
}

/**
 * Finds the longest one-off date inside longer text (earliest wins ties).
 * Masked characters (MASK) break expressions apart.
 */
export function findDate(text: string, ctx: DateContext): DateMatch | null {
  const x = resolveContext(ctx);
  const toks = tokenize(text);
  let best: DateMatch | null = null;
  for (let i = 0; i < toks.length; i++) {
    let limit = i;
    while (limit < toks.length && !toks[limit]!.raw.includes(MASK)) limit++;
    if (limit === i) continue;
    const c = new Cursor(toks, i, limit);
    const r = dateExpr(c, x);
    if (!r) continue;
    const start = toks[i]!.start;
    const end = toks[c.i - 1]!.end;
    if (!best || end - start > best.end - best.start) best = { ...r, start, end };
  }
  return best;
}

export type DueParse = { due: Due } | { clear: true };

/** Text typed into a date field → a Due (recurring or not), `{clear}` for "no date", or null. */
export function parseDue(text: string, ctx: DateContext): DueParse | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const rec = parseRecurrence(trimmed, ctx);
  if (rec) {
    if (!rec.first) return null;
    return { due: makeDue(rec.first, rec.string, true) };
  }
  const d = parseDate(trimmed, ctx);
  if (!d) return null;
  if ('clear' in d) return d;
  return { due: makeDue(d, trimmed, false) };
}

/** Like parseDue, but finds the date inside longer text (recurring dates win). */
export function findDue(text: string, ctx: DateContext): (DueParse & { start: number; end: number }) | null {
  const rec = findRecurrence(text, ctx);
  if (rec?.first) return { due: makeDue(rec.first, rec.string, true), start: rec.start, end: rec.end };
  const d = findDate(text, ctx);
  if (!d) return null;
  if ('clear' in d) return d;
  return { due: makeDue(d, text.slice(d.start, d.end), false), start: d.start, end: d.end };
}

export function makeDue(at: LocalDateTime, string: string, isRecurring: boolean): Due {
  return { date: formatLocal(at), timezone: null, string, lang: 'en', isRecurring };
}

export class RecurrenceError extends Error {}

/**
 * The next due after completing a recurring task at `completedAt`, or null when the recurrence has
 * ended. Floating dues use the user's zone; fixed-zone ("…Z") dues are advanced in their own zone.
 */
export function nextDue(due: Due, completedAt: Date | string | number, ctx: DateContext): Due | null {
  const parsed = parseDueDate(due.date);
  if (!parsed) throw new RecurrenceError(`Invalid due date "${due.date}"`);
  const zone = parsed.utc ? (due.timezone ?? 'UTC') : ctx.timezone;
  const x = resolveContext({ ...ctx, timezone: zone, now: completedAt });
  const rec = parseRecurrence(due.string, { ...ctx, timezone: zone, now: completedAt });
  if (!rec) throw new RecurrenceError(`Not a recurring date: "${due.string}"`);
  const current = parsed.utc ? instantToLocal(Date.parse(due.date), zone) : parsed.local;
  if (parsed.utc && !parsed.local.time) current.time = null;
  const next = nextOccurrence(rec.rule, current, { date: x.today, time: x.nowTime }, x);
  if (!next) return null;
  const date = parsed.utc
    ? new Date(localToInstant(next, zone)).toISOString().replace(/\.\d{3}Z$/, 'Z')
    : formatLocal(next);
  return { ...due, date };
}

/** The parsed rule of a recurring due (null for one-off dues or unparseable strings). */
export function dueRule(due: Due, ctx: DateContext): RecurrenceRule | null {
  return due.isRecurring ? (parseRecurrence(due.string, ctx)?.rule ?? null) : null;
}
