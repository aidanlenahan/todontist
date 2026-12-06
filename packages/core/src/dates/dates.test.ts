import { describe, expect, it } from 'vitest';
import { instantToLocal, isoWeekday, localToInstant, formatLocal } from './civil.js';
import type { DateContext } from './context.js';
import { findDate, parseDate } from './due.js';

// Wednesday 2026-12-09, 10:30 in New York
const ctx: DateContext = { now: '2026-12-09T15:30:00Z', timezone: 'America/New_York' };

function p(text: string, extra: Partial<DateContext> = {}): string | null {
  const r = parseDate(text, { ...ctx, ...extra });
  if (!r) return null;
  return 'clear' in r ? 'clear' : formatLocal(r);
}

const CASES: [string, string | null][] = [
  // relative words and typos
  ['today', '2026-12-09'],
  ['tod', '2026-12-09'],
  ['tdy', '2026-12-09'],
  ['Today', '2026-12-09'],
  ['tomorrow', '2026-12-10'],
  ['tom', '2026-12-10'],
  ['tmr', '2026-12-10'],
  ['tmrw', '2026-12-10'],
  ['tomorow', '2026-12-10'],
  ['tommorow', '2026-12-10'],
  ['yesterday', '2026-12-08'],
  ['tonight', '2026-12-09T22:00:00'],
  ['day after tomorrow', '2026-12-11'],
  // next / this
  ['next week', '2026-12-14'],
  ['next month', '2027-01-01'],
  ['next year', '2027-01-01'],
  ['next friday', '2026-12-11'],
  ['next fri', '2026-12-11'],
  ['next wed', '2026-12-16'],
  ['next weekend', '2026-12-19'],
  ['next workday', '2026-12-10'],
  ['this weekend', '2026-12-12'],
  ['weekend', '2026-12-12'],
  ['this friday', '2026-12-11'],
  ['later this week', '2026-12-11'],
  ['someday', '2027-02-09'],
  // weekdays
  ['wed', '2026-12-09'],
  ['wednesday', '2026-12-09'],
  ['wednes', '2026-12-09'],
  ['thurs', '2026-12-10'],
  ['thu', '2026-12-10'],
  ['fri', '2026-12-11'],
  ['Friday', '2026-12-11'],
  ['sat', '2026-12-12'],
  ['sun', '2026-12-13'],
  ['mon', '2026-12-14'],
  ['on monday', '2026-12-14'],
  ['tue', '2026-12-15'],
  ['tues', '2026-12-15'],
  // ends and middles
  ['end of month', '2026-12-31'],
  ['end of the month', '2026-12-31'],
  ['eom', '2026-12-31'],
  ['end of week', '2026-12-13'],
  ['end of year', '2026-12-31'],
  ['end of february', '2027-02-28'],
  ['mid january', '2027-01-15'],
  ['mid jan', '2027-01-15'],
  ['mid-january', '2027-01-15'],
  ['mid month', '2026-12-15'],
  ['mid december', '2026-12-15'],
  // ordinals within months
  ['3rd friday jan', '2027-01-15'],
  ['3rd friday of january', '2027-01-15'],
  ['the third friday in january', '2027-01-15'],
  ['last friday of march', '2027-03-26'],
  ['last fri', '2026-12-25'],
  ['first monday', '2027-01-04'],
  ['2nd tuesday', '2027-01-12'],
  ['first day', '2027-01-01'],
  ['last day', '2026-12-31'],
  ['last day of february', '2027-02-28'],
  ['last day of feb 2028', '2028-02-29'],
  ['first workday', '2027-01-01'],
  ['last workday', '2026-12-31'],
  ['first workday of february', '2027-02-01'],
  ['last workday of january', '2027-01-29'],
  ['first day of next month', '2027-01-01'],
  // absolute
  ['27th', '2026-12-27'],
  ['the 27th', '2026-12-27'],
  ['the 5th', '2027-01-05'],
  ['9th', '2026-12-09'],
  ['31st', '2026-12-31'],
  ['jan 27', '2027-01-27'],
  ['Jan 27th', '2027-01-27'],
  ['january 27', '2027-01-27'],
  ['27 jan', '2027-01-27'],
  ['27th of january', '2027-01-27'],
  ['27 january 2028', '2028-01-27'],
  ['jan 27 2028', '2028-01-27'],
  ['jan 27, 2028', '2028-01-27'],
  ['dec 25', '2026-12-25'],
  ['dec 9', '2026-12-09'],
  ['dec 1', '2027-12-01'],
  ['sept 3', '2027-09-03'],
  ['sep 3', '2027-09-03'],
  ['feb 29', '2028-02-29'],
  ['feb 29 2027', null],
  ['jan 32', null],
  ['27/1', '2027-01-27'],
  ['1/27', '2027-01-27'],
  ['1/27/2023', '2023-01-27'],
  ['01/27/2023', '2023-01-27'],
  ['27/01/2023', '2023-01-27'],
  ['1/27/23', '2023-01-27'],
  ['2023-01-27', '2023-01-27'],
  ['2023/01/27', '2023-01-27'],
  ['27.01.2023', '2023-01-27'],
  ['12/25', '2026-12-25'],
  // holidays
  ['halloween', '2027-10-31'],
  ['valentines day', '2027-02-14'],
  ["valentine's day", '2027-02-14'],
  ["new year's day", '2027-01-01'],
  ['new year day', '2027-01-01'],
  ["new year's eve", '2026-12-31'],
  ['new year eve', '2026-12-31'],
  ['christmas', '2026-12-25'],
  ['christmas eve', '2026-12-24'],
  ['xmas', '2026-12-25'],
  // times
  ['at 10', '2026-12-10T10:00:00'],
  ['at 11', '2026-12-09T11:00:00'],
  ['16:00', '2026-12-09T16:00:00'],
  ['at 16:00', '2026-12-09T16:00:00'],
  ['7pm', '2026-12-09T19:00:00'],
  ['7 pm', '2026-12-09T19:00:00'],
  ['7:30pm', '2026-12-09T19:30:00'],
  ['7.30pm', '2026-12-09T19:30:00'],
  ['7p', '2026-12-09T19:00:00'],
  ['9am', '2026-12-10T09:00:00'],
  ['10:30am', '2026-12-09T10:30:00'],
  ['10:29am', '2026-12-10T10:29:00'],
  ['12pm', '2026-12-09T12:00:00'],
  ['12am', '2026-12-10T00:00:00'],
  ['noon', '2026-12-09T12:00:00'],
  ['at noon', '2026-12-09T12:00:00'],
  ['midnight', '2026-12-10T00:00:00'],
  ['in the evening', '2026-12-09T19:00:00'],
  ['evening', '2026-12-09T19:00:00'],
  ['morning', '2026-12-10T09:00:00'],
  ['tom morning', '2026-12-10T09:00:00'],
  ['tomorrow morning', '2026-12-10T09:00:00'],
  ['tom afternoon', '2026-12-10T12:00:00'],
  ['tom night', '2026-12-10T22:00:00'],
  ['tomorrow at 5pm', '2026-12-10T17:00:00'],
  ['tomorrow 5pm', '2026-12-10T17:00:00'],
  ['5pm tomorrow', '2026-12-10T17:00:00'],
  ['fri 7:30am', '2026-12-11T07:30:00'],
  ['fri at 9', '2026-12-11T09:00:00'],
  ['next monday at 9am', '2026-12-14T09:00:00'],
  ['jan 27 at 3pm', '2027-01-27T15:00:00'],
  ['today at 8am', '2026-12-09T08:00:00'],
  ['1300', null],
  ['13pm', null],
  ['25:00', null],
  ['10', null],
  // relative amounts
  ['in 5 days', '2026-12-14'],
  ['+5 days', '2026-12-14'],
  ['+5d', '2026-12-14'],
  ['in 3 weeks', '2026-12-30'],
  ['in 2 months', '2027-02-09'],
  ['in a year', '2027-12-09'],
  ['in a week', '2026-12-16'],
  ['in 2 hours', '2026-12-09T12:30:00'],
  ['in an hour', '2026-12-09T11:30:00'],
  ['in 30 min', '2026-12-09T11:00:00'],
  ['in 30 minutes', '2026-12-09T11:00:00'],
  ['+4 hours', '2026-12-09T14:30:00'],
  ['in 14 hours', '2026-12-10T00:30:00'],
  ['5 days from now', '2026-12-14'],
  ['-3 days', '2026-12-06'],
  ['in 2 workdays', '2026-12-11'],
  ['in 3 workdays', '2026-12-14'],
  ['in five days', '2026-12-14'],
  ['in 5 days at 9am', '2026-12-14T09:00:00'],
  // offsets
  ["50 days before new year's eve", '2026-11-11'],
  ['6 weeks before 21 jul', '2027-06-09'],
  ['28 days after 21 july', '2027-08-18'],
  ['2 days after tomorrow', '2026-12-12'],
  ['1 week before christmas', '2026-12-18'],
  ['3 days before jan 1 at 9am', '2026-12-29T09:00:00'],
  // clearing and junk
  ['no date', 'clear'],
  ['no due date', 'clear'],
  ['hello', null],
  ['at', null],
  ['', null],
  ['buy milk tomorrow', null],
];

describe('parseDate', () => {
  it.each(CASES)('%s → %s', (input, expected) => {
    expect(p(input)).toBe(expected);
  });

  it('respects the D/M date format setting', () => {
    expect(p('3/4')).toBe('2027-03-04');
    expect(p('3/4', { dateFormat: 'DMY' })).toBe('2027-04-03');
    expect(p('13/4', { dateFormat: 'MDY' })).toBe('2027-04-13');
    expect(p('3/4/2027', { dateFormat: 'DMY' })).toBe('2027-04-03');
  });

  it('respects next-week and weekend settings', () => {
    expect(p('next week', { nextWeekDay: 7 })).toBe('2026-12-13');
    expect(p('this weekend', { weekendDay: 7 })).toBe('2026-12-13');
    expect(p('end of week', { startDay: 7 })).toBe('2026-12-12');
  });

  it('uses days off for workday arithmetic', () => {
    expect(p('in 2 workdays', { daysOff: [5, 6] })).toBe('2026-12-13');
    expect(p('next workday', { daysOff: [4, 5, 6, 7] })).toBe('2026-12-14');
  });

  it('interprets "now" in the user time zone', () => {
    // 01:00 UTC on Dec 10 is still Dec 9 in New York
    expect(p('today', { now: '2026-12-10T01:00:00Z' })).toBe('2026-12-09');
    expect(p('today', { now: '2026-12-10T01:00:00Z', timezone: 'Asia/Tokyo' })).toBe('2026-12-10');
    expect(p('today', { timezone: 'Not/AZone' })).toBe('2026-12-09');
  });

  it('crosses DST correctly for hour offsets', () => {
    // Berlin: clocks jump 02:00 → 03:00 on 2027-03-28
    const berlin = { now: '2027-03-27T12:00:00Z', timezone: 'Europe/Berlin' };
    expect(p('in 24 hours', berlin)).toBe('2027-03-28T14:00:00');
    expect(p('tomorrow at 2:30am', berlin)).toBe('2027-03-28T02:30:00');
    // New York: clocks fall back on 2026-11-01
    expect(p('in 3 hours', { now: '2026-11-01T04:30:00Z' })).toBe('2026-11-01T02:30:00');
  });
});

describe('findDate', () => {
  const f = (text: string) => {
    const r = findDate(text, ctx);
    return r ? [text.slice(r.start, r.end), 'clear' in r ? 'clear' : formatLocal(r)] : null;
  };
  it('finds the longest date expression in a sentence', () => {
    expect(f('Buy milk tomorrow at 5pm please')).toEqual(['tomorrow at 5pm', '2026-12-10T17:00:00']);
    expect(f('Call mom next friday')).toEqual(['next friday', '2026-12-11']);
    expect(f('Pay rent jan 1')).toEqual(['jan 1', '2027-01-01']);
    expect(f('Dentist 3rd friday jan at 9am')).toEqual(['3rd friday jan at 9am', '2027-01-15T09:00:00']);
    expect(f('Nothing to see here')).toBeNull();
    expect(f('Buy 2 apples')).toBeNull();
  });
  it('does not cross masked characters', () => {
    expect(f('tomorrow \u0001\u0001 5pm')).toEqual(['tomorrow', '2026-12-10']);
  });
});

describe('civil time zone helpers', () => {
  it('converts instants to wall time and back', () => {
    const l = instantToLocal('2026-12-09T15:30:00Z', 'America/New_York');
    expect(formatLocal(l)).toBe('2026-12-09T10:30:00');
    expect(new Date(localToInstant(l, 'America/New_York')).toISOString()).toBe('2026-12-09T15:30:00.000Z');
  });
  it('resolves times skipped by DST forward', () => {
    const ms = localToInstant({ date: { y: 2027, m: 3, d: 28 }, time: { h: 2, mi: 30 } }, 'Europe/Berlin');
    expect(new Date(ms).toISOString()).toBe('2027-03-28T01:30:00.000Z');
  });
  it('computes ISO weekdays', () => {
    expect(isoWeekday({ y: 2026, m: 12, d: 6 })).toBe(7);
    expect(isoWeekday({ y: 2026, m: 12, d: 9 })).toBe(3);
    expect(isoWeekday({ y: 1969, m: 12, d: 31 })).toBe(3);
  });
});
