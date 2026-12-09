import { describe, expect, it } from 'vitest';
import type { Due } from '../model.js';
import { formatLocal, parseDueDate } from './civil.js';
import type { DateContext } from './context.js';
import { findDue, nextDue, parseDue } from './due.js';
import { occurrencesBetween, parseRecurrence } from './recurrence.js';

// Wednesday 2026-12-09, 10:30 in New York
const ctx: DateContext = { now: '2026-12-09T15:30:00Z', timezone: 'America/New_York' };

function first(text: string, extra: Partial<DateContext> = {}): string | null {
  const r = parseDue(text, { ...ctx, ...extra });
  if (!r || 'clear' in r) return null;
  expect(r.due.isRecurring).toBe(true);
  return r.due.date;
}

const FIRST: [string, string | null][] = [
  ['every day', '2026-12-09'],
  ['daily', '2026-12-09'],
  ['every day at 5pm', '2026-12-09T17:00:00'],
  ['every day at 9am', '2026-12-10T09:00:00'],
  ['every morning', '2026-12-10T09:00:00'],
  ['every evening', '2026-12-09T19:00:00'],
  ['ev day', '2026-12-09'],
  ['every weekday', '2026-12-09'],
  ['every workday', '2026-12-09'],
  ['every weekend', '2026-12-12'],
  ['every week', '2026-12-09'],
  ['weekly', '2026-12-09'],
  ['every month', '2026-12-09'],
  ['monthly', '2026-12-09'],
  ['every year', '2026-12-09'],
  ['yearly', '2026-12-09'],
  ['every quarter', '2026-12-09'],
  ['quarterly', '2026-12-09'],
  ['every hour', '2026-12-09T11:00:00'],
  ['hourly', '2026-12-09T11:00:00'],
  ['every 12 hours starting at 9pm', '2026-12-09T21:00:00'],
  ['every 2 hours starting at 9am', '2026-12-09T11:00:00'],
  ['every 3 days', '2026-12-09'],
  ['every 3 months', '2026-12-09'],
  ['every other week', '2026-12-09'],
  ['every other day', '2026-12-09'],
  ['every 3 workdays', '2026-12-09'],
  ['every mon', '2026-12-14'],
  ['every monday', '2026-12-14'],
  ['every mondays', '2026-12-14'],
  ['every wed', '2026-12-09'],
  ['every wed at 9am', '2026-12-16T09:00:00'],
  ['every mon, fri', '2026-12-11'],
  ['every mon and fri', '2026-12-11'],
  ['every mon, fri at 20:00', '2026-12-11T20:00:00'],
  ['every tue, thu at 8pm', '2026-12-10T20:00:00'],
  ['every other fri', '2026-12-18'],
  ['every other wed', '2026-12-16'],
  ['every 2, 15, 27', '2026-12-15'],
  ['every 27th', '2026-12-27'],
  ['every 9th', '2026-12-09'],
  ['every 1st', '2027-01-01'],
  ['every 31', '2026-12-31'],
  ['every last day', '2026-12-31'],
  ['every first day', '2027-01-01'],
  ['every 14 jan, 14 apr', '2027-01-14'],
  ['every jan 14', '2027-01-14'],
  ['every 25 dec', '2026-12-25'],
  ['every 1st wed jan, 3rd thu jul', '2027-01-06'],
  ['every 3rd friday', '2026-12-18'],
  ['every last fri', '2026-12-25'],
  ['every first monday of the month', '2027-01-04'],
  ['every 15th workday', '2026-12-21'],
  ['every first workday', '2027-01-01'],
  ['every last workday', '2026-12-31'],
  ['every last workday at 3pm', '2026-12-31T15:00:00'],
  ['every 15th workday, last workday', '2026-12-21'],
  ['every! 3 days', '2026-12-09'],
  ['every! day', '2026-12-09'],
  ['after 10 days', '2026-12-09'],
  ['every day except sat', '2026-12-09'],
  ['every day except wed, thu', '2026-12-11'],
  ['every day starting jan 4', '2027-01-04'],
  ['every mon starting jan 4', '2027-01-04'],
  ['every day from 10 may until 20 may', '2027-05-10'],
  ['every 3 days starting 2026-12-01', '2026-12-10'],
  ['every day until 2026-12-01', null],
  ['every banana', null],
  ['every', null],
];

describe('first occurrence', () => {
  it.each(FIRST)('%s → %s', (input, expected) => {
    expect(first(input)).toBe(expected);
  });

  it('is case-insensitive', () => {
    expect(first('Every Monday At 9AM')).toBe('2026-12-14T09:00:00');
  });
});

describe('stored string', () => {
  const s = (text: string) => parseRecurrence(text, ctx)?.string;
  it('keeps plain rules as typed', () => {
    expect(s('every mon, fri at 20:00')).toBe('every mon, fri at 20:00');
  });
  it('rewrites relative bounds to absolute dates', () => {
    expect(s('every day for 3 weeks')).toBe('every day until 2026-12-29');
    expect(s('every day until next friday')).toBe('every day until 2026-12-11');
    expect(s('every mon starting tomorrow')).toBe('every mon starting 2026-12-10');
    expect(s('every day starting jan 4 for 2 weeks')).toBe('every day starting 2027-01-04 until 2027-01-17');
    expect(s('every 12 hours starting at 9pm')).toBe('every 12 hours starting at 9pm');
  });
  it('round-trips the rewritten string', () => {
    const text = s('every day for 3 weeks')!;
    expect(parseRecurrence(text, { ...ctx, now: '2027-05-01T12:00:00Z' })?.rule.end).toEqual({
      y: 2026,
      m: 12,
      d: 29,
    });
  });
});

const due = (date: string, string: string, extra: Partial<Due> = {}): Due => ({
  date,
  string,
  timezone: null,
  lang: 'en',
  isRecurring: true,
  ...extra,
});

/** Complete `string` due on `date` at `completedAt` (UTC zone unless given). */
function next(string: string, date: string, completedAt: string, extra: Partial<DateContext> = {}) {
  return (
    nextDue(due(date, string), completedAt, { timezone: 'UTC', ...extra, now: completedAt })?.date ?? null
  );
}

const NEXT: [string, string, string, string | null][] = [
  // [rule, current due, completed at (UTC), expected next]
  ['every day', '2026-12-09', '2026-12-09T15:00:00Z', '2026-12-10'],
  ['every day', '2026-12-05', '2026-12-09T15:00:00Z', '2026-12-09'],
  ['every day', '2026-12-10', '2026-12-09T15:00:00Z', '2026-12-11'],
  ['every day at 9am', '2026-12-05T09:00:00', '2026-12-09T10:00:00Z', '2026-12-10T09:00:00'],
  ['every day at 9am', '2026-12-09T09:00:00', '2026-12-09T08:00:00Z', '2026-12-10T09:00:00'],
  ['every day at 9am', '2026-12-05T09:00:00', '2026-12-09T08:00:00Z', '2026-12-09T09:00:00'],
  ['every 3 days', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-12'],
  ['every 3 days', '2026-12-01', '2026-12-09T12:00:00Z', '2026-12-10'],
  ['every week', '2026-12-02', '2026-12-09T12:00:00Z', '2026-12-09'],
  ['every week', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-16'],
  ['every other week', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-23'],
  ['every month', '2026-01-31', '2026-01-30T12:00:00Z', '2026-02-28'],
  ['every month', '2026-12-09', '2026-12-09T12:00:00Z', '2027-01-09'],
  ['every year', '2028-02-29', '2028-02-29T12:00:00Z', '2029-02-28'],
  ['every quarter', '2026-11-30', '2026-11-30T12:00:00Z', '2027-02-28'],
  ['every mon', '2026-12-07', '2026-12-09T12:00:00Z', '2026-12-14'],
  ['every mon', '2026-12-14', '2026-12-09T12:00:00Z', '2026-12-21'],
  ['every mon, fri', '2026-12-11', '2026-12-11T12:00:00Z', '2026-12-14'],
  ['every mon, fri at 20:00', '2026-12-14T20:00:00', '2026-12-14T21:00:00Z', '2026-12-18T20:00:00'],
  ['every other fri', '2026-12-18', '2026-12-18T12:00:00Z', '2027-01-01'],
  ['every other mon, fri', '2026-12-14', '2026-12-14T12:00:00Z', '2026-12-18'],
  ['every other mon, fri', '2026-12-18', '2026-12-18T12:00:00Z', '2026-12-28'],
  ['every week on wed', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-16'],
  ['every other week on mon, fri', '2026-12-18', '2026-12-18T12:00:00Z', '2026-12-28'],
  ['every 3 weeks on mon, fri', '2026-12-14', '2026-12-14T12:00:00Z', '2026-12-18'],
  ['every 3 weeks on mon, fri', '2026-12-18', '2026-12-18T12:00:00Z', '2027-01-04'],
  ['every! 2 weeks on tue', '2026-12-08', '2026-12-10T12:00:00Z', '2026-12-22'],
  // The original app's wording (imported tasks): no "on".
  ['every 2 weeks Sun at 12:00 pm', '2026-12-13T12:00:00', '2026-12-13T18:00:00Z', '2026-12-27T12:00:00'],
  ['every 3 weeks Mon, Fri', '2026-12-18', '2026-12-18T12:00:00Z', '2027-01-04'],
  ['every week Sun at 12:00 pm', '2026-12-13T12:00:00', '2026-12-13T18:00:00Z', '2026-12-20T12:00:00'],
  ['every month on the 15th', '2026-12-15', '2026-12-15T12:00:00Z', '2027-01-15'],
  ['every 2 months on the 15th', '2026-12-15', '2026-12-15T12:00:00Z', '2027-02-15'],
  ['every 3 months on the last day', '2026-12-31', '2026-12-31T12:00:00Z', '2027-03-31'],
  ['every month on the last fri', '2026-12-25', '2026-12-25T12:00:00Z', '2027-01-29'],
  ['every 2 months on the 2nd tue', '2026-12-08', '2026-12-08T12:00:00Z', '2027-02-09'],
  ['every year on jan 5', '2027-01-05', '2027-01-05T12:00:00Z', '2028-01-05'],
  ['every weekday', '2026-12-11', '2026-12-11T12:00:00Z', '2026-12-14'],
  ['every workday', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-10'],
  ['every 3 workdays', '2026-12-10', '2026-12-10T12:00:00Z', '2026-12-15'],
  ['every 2, 15, 27', '2026-12-15', '2026-12-15T12:00:00Z', '2026-12-27'],
  ['every 2, 15, 27', '2026-12-27', '2026-12-27T12:00:00Z', '2027-01-02'],
  ['every 31', '2027-01-31', '2027-01-31T12:00:00Z', '2027-02-28'],
  ['every 31', '2027-02-28', '2027-02-28T12:00:00Z', '2027-03-31'],
  ['every 30', '2027-01-30', '2027-01-30T12:00:00Z', '2027-02-28'],
  ['every last day', '2027-01-31', '2027-01-31T12:00:00Z', '2027-02-28'],
  ['every 29 feb', '2028-02-29', '2028-02-29T12:00:00Z', '2029-02-28'],
  ['every 14 jan, 14 apr', '2027-01-14', '2027-01-14T12:00:00Z', '2027-04-14'],
  ['every 14 jan, 14 apr', '2027-04-14', '2027-04-14T12:00:00Z', '2028-01-14'],
  ['every 1st wed jan, 3rd thu jul', '2027-01-06', '2027-01-06T12:00:00Z', '2027-07-15'],
  ['every 3rd friday', '2026-12-18', '2026-12-18T12:00:00Z', '2027-01-15'],
  ['every last fri', '2026-12-25', '2026-12-25T12:00:00Z', '2027-01-29'],
  ['every 15th workday', '2026-12-21', '2026-12-21T12:00:00Z', '2027-01-21'],
  ['every last workday', '2026-12-31', '2026-12-31T12:00:00Z', '2027-01-29'],
  ['every first workday', '2027-01-01', '2027-01-01T12:00:00Z', '2027-02-01'],
  ['every 12 hours', '2026-12-09T21:00:00', '2026-12-09T21:30:00Z', '2026-12-10T09:00:00'],
  ['every 12 hours', '2026-12-09T21:00:00', '2026-12-09T20:00:00Z', '2026-12-10T09:00:00'],
  ['every hour', '2026-12-09T09:00:00', '2026-12-09T12:10:00Z', '2026-12-09T13:00:00'],
  ['every! 3 days', '2026-12-01', '2026-12-09T12:00:00Z', '2026-12-12'],
  ['every! 3 days', '2026-12-20', '2026-12-09T12:00:00Z', '2026-12-12'],
  ['every! week', '2026-12-01', '2026-12-09T12:00:00Z', '2026-12-16'],
  ['every! 2 hours', '2026-12-09T09:00:00', '2026-12-09T12:10:00Z', '2026-12-09T14:10:00'],
  ['every! day at 9am', '2026-12-05T09:00:00', '2026-12-09T12:00:00Z', '2026-12-10T09:00:00'],
  ['after 10 days', '2026-12-01', '2026-12-09T12:00:00Z', '2026-12-19'],
  ['every! mon', '2026-12-07', '2026-12-09T12:00:00Z', '2026-12-14'],
  ['every day until 2026-12-10', '2026-12-10', '2026-12-10T12:00:00Z', null],
  ['every day until 2026-12-10', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-10'],
  ['every week until 2026-12-20', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-16'],
  ['every week until 2026-12-20', '2026-12-16', '2026-12-16T12:00:00Z', null],
  ['every day starting 2027-01-04', '2026-12-30', '2026-12-30T12:00:00Z', '2027-01-04'],
  ['every day except sat, sun', '2026-12-11', '2026-12-11T12:00:00Z', '2026-12-14'],
  // single-occurrence reschedules: absolute patterns snap back, relative ones re-anchor
  ['every mon', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-14'],
  ['every 12 days', '2026-12-09', '2026-12-09T12:00:00Z', '2026-12-21'],
  ['every 15', '2026-12-17', '2026-12-17T12:00:00Z', '2027-01-15'],
];

describe('next occurrence on completion', () => {
  it.each(NEXT)('%s due %s, done %s → %s', (rule, current, completed, expected) => {
    expect(next(rule, current, completed)).toBe(expected);
  });

  it('uses the user time zone for floating dues', () => {
    // 2026-12-10T02:00Z is still Dec 9 in New York but already Dec 10 in Tokyo
    expect(next('every day', '2026-12-08', '2026-12-10T02:00:00Z', { timezone: 'America/New_York' })).toBe(
      '2026-12-09',
    );
    expect(next('every day', '2026-12-08', '2026-12-10T02:00:00Z', { timezone: 'Asia/Tokyo' })).toBe(
      '2026-12-10',
    );
  });

  it('advances fixed-timezone dues in their own zone, across DST', () => {
    const ny = { timezone: 'America/New_York' };
    const d1 = due('2026-12-09T14:00:00Z', 'every day at 9am', ny);
    expect(nextDue(d1, '2026-12-09T15:00:00Z', { timezone: 'UTC', now: 0 })?.date).toBe(
      '2026-12-10T14:00:00Z',
    );
    // DST starts in New York on 2027-03-14: 9am EST (14:00Z) → 9am EDT (13:00Z)
    const d2 = due('2027-03-13T14:00:00Z', 'every day at 9am', ny);
    expect(nextDue(d2, '2027-03-13T15:00:00Z', { timezone: 'UTC', now: 0 })?.date).toBe(
      '2027-03-14T13:00:00Z',
    );
  });

  it('keeps the rest of the due object', () => {
    const d = due('2026-12-09', 'every day', { lang: 'en' });
    expect(nextDue(d, '2026-12-09T12:00:00Z', { timezone: 'UTC', now: 0 })).toEqual({
      ...d,
      date: '2026-12-10',
    });
  });

  it('rejects strings that are not recurring dates', () => {
    expect(() =>
      nextDue(due('2026-12-09', 'tomorrow'), '2026-12-09T12:00:00Z', { timezone: 'UTC', now: 0 }),
    ).toThrow(/Not a recurring date/);
  });

  it('honors days off for workday rules', () => {
    expect(next('every workday', '2026-12-10', '2026-12-10T12:00:00Z', { daysOff: [5, 6] })).toBe(
      '2026-12-13',
    );
  });
});

describe('occurrencesBetween', () => {
  const opts = { daysOff: [6, 7], startDay: 1 };
  const between = (text: string, current: string, from: string, to: string) => {
    const rule = parseRecurrence(text, ctx)!.rule;
    const cur = parseDueDate(current)!.local;
    return occurrencesBetween(
      rule,
      cur,
      parseDueDate(from)!.local.date,
      parseDueDate(to)!.local.date,
      opts,
    ).map(formatLocal);
  };
  it('lists future occurrences in a window', () => {
    expect(between('every mon, fri', '2026-12-11', '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-11',
      '2026-12-14',
      '2026-12-18',
      '2026-12-21',
      '2026-12-25',
      '2026-12-28',
    ]);
    expect(between('every month', '2026-12-09', '2027-01-01', '2027-03-31')).toEqual([
      '2027-01-09',
      '2027-02-09',
      '2027-03-09',
    ]);
    expect(between('every day until 2026-12-12', '2026-12-10', '2026-12-01', '2026-12-31')).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
  });
});

describe('findDue', () => {
  it('prefers a recurring date inside text', () => {
    const r = findDue('Water plants every mon, fri at 9am #Home', ctx);
    expect(r && 'due' in r ? [r.due.string, r.due.date] : null).toEqual([
      'every mon, fri at 9am',
      '2026-12-11T09:00:00',
    ]);
  });
  it('falls back to one-off dates', () => {
    const r = findDue('Call Sam tomorrow 5pm', ctx);
    expect(r && 'due' in r ? [r.due.string, r.due.isRecurring] : null).toEqual(['tomorrow 5pm', false]);
  });
});
