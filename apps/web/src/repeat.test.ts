import { describe, expect, it } from 'vitest';
import { formatDate, parseRecurrence, type CivilDate } from '@todontist/core';
import {
  ordinal,
  presetSpec,
  repeatString,
  specFromRule,
  withRepeatTime,
  type RepeatSpec,
} from './repeat.js';

// Monday Dec 7 2026, 10:00 in New York
const ctx = { now: '2026-12-07T15:00:00Z', timezone: 'America/New_York' };
const today: CivilDate = { y: 2026, m: 12, d: 7 };
const d = (s: string): CivilDate => {
  const [y, m, dd] = s.split('-').map(Number);
  return { y: y!, m: m!, d: dd! };
};
const spec = (p: Partial<RepeatSpec>): RepeatSpec => ({
  fromCompletion: false,
  every: 1,
  unit: 'day',
  weekdays: [],
  monthMode: 'date',
  start: today,
  time: null,
  end: null,
  ...p,
});

describe('repeat builder text', () => {
  const cases: [Partial<RepeatSpec>, string, string][] = [
    [{}, 'every day starting 2026-12-07', '2026-12-07'],
    [{ every: 2 }, 'every other day starting 2026-12-07', '2026-12-07'],
    [{ every: 3, start: d('2026-12-10') }, 'every 3 days starting 2026-12-10', '2026-12-10'],
    [{ unit: 'workday' }, 'every workday', '2026-12-07'],
    [{ unit: 'workday', every: 2 }, 'every 2 workdays starting 2026-12-07', '2026-12-07'],
    [{ unit: 'week' }, 'every mon', '2026-12-07'],
    [{ unit: 'week', weekdays: [5, 1] }, 'every mon, fri', '2026-12-07'],
    [
      { unit: 'week', every: 2, weekdays: [1, 5] },
      'every other week on mon, fri starting 2026-12-07',
      '2026-12-07',
    ],
    [
      { unit: 'week', every: 3, weekdays: [3], start: d('2026-12-09') },
      'every 3 weeks on wed starting 2026-12-09',
      '2026-12-09',
    ],
    [{ unit: 'week', start: d('2026-12-18') }, 'every fri starting 2026-12-18', '2026-12-18'],
    [{ unit: 'month', start: d('2026-12-15') }, 'every 15th starting 2026-12-15', '2026-12-15'],
    [{ unit: 'month' }, 'every 7th', '2026-12-07'],
    [{ unit: 'month', monthMode: 'last' }, 'every last day', '2026-12-31'],
    [
      { unit: 'month', monthMode: 'weekday', start: d('2026-12-18') },
      'every 3rd fri starting 2026-12-18',
      '2026-12-18',
    ],
    [
      { unit: 'month', monthMode: 'weekday', start: d('2026-12-28') },
      'every 4th mon starting 2026-12-28',
      '2026-12-28',
    ],
    [
      { unit: 'month', monthMode: 'lastWeekday', start: d('2026-12-28') },
      'every last mon starting 2026-12-28',
      '2026-12-28',
    ],
    [
      { unit: 'month', monthMode: 'weekday', start: d('2026-12-29') },
      'every last tue starting 2026-12-29',
      '2026-12-29',
    ],
    [{ unit: 'month', every: 3, start: d('2027-01-15') }, 'every 3 months starting 2027-01-15', '2027-01-15'],
    [{ unit: 'year', start: d('2026-12-25') }, 'every dec 25 starting 2026-12-25', '2026-12-25'],
    [{ unit: 'year', every: 2 }, 'every 2 years starting 2026-12-07', '2026-12-07'],
    [{ fromCompletion: true, every: 3 }, 'every! 3 days starting 2026-12-07', '2026-12-07'],
    [
      { time: { h: 17, mi: 30 }, end: d('2027-01-31') },
      'every day at 17:30 starting 2026-12-07 until 2027-01-31',
      '2026-12-07',
    ],
  ];
  it.each(cases)('%j → %s', (p, text, first) => {
    const s = repeatString(spec(p), today);
    expect(s).toBe(text);
    const r = parseRecurrence(s, ctx);
    expect(r).not.toBeNull();
    expect(formatDate(r!.first!.date)).toBe(first);
    // Reads back into the same spec (weekly from-start fills in the weekday).
    const back = specFromRule(r!.rule, r!.first!.date, null, [6, 7]);
    expect(back).not.toBeNull();
    expect(repeatString(back!, today)).toBe(repeatString(spec({ ...p, start: r!.first!.date }), today));
  });

  it('presets', () => {
    const fri = d('2026-12-11');
    const t = { h: 9, mi: 0 };
    expect(repeatString(presetSpec('week', fri, t), today)).toBe('every fri at 09:00 starting 2026-12-11');
    expect(repeatString(presetSpec('month', today, null), today)).toBe('every 7th');
    expect(repeatString(presetSpec('year', today, null), today)).toBe('every dec 7');
    expect(repeatString(presetSpec('workday', today, null), today)).toBe('every workday');
  });

  it('ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '31st',
    ]);
  });

  it('sets the time inside a repeat text', () => {
    const nine = { h: 9, mi: 0 };
    expect(withRepeatTime('every day', nine)).toBe('every day at 09:00');
    expect(withRepeatTime('every mon at 5pm', nine)).toBe('every mon at 09:00');
    expect(withRepeatTime('every 3 days starting 2026-12-10 until 2027-01-01', nine)).toBe(
      'every 3 days at 09:00 starting 2026-12-10 until 2027-01-01',
    );
    expect(withRepeatTime('every day at 17:30 starting 2026-12-07', null)).toBe(
      'every day starting 2026-12-07',
    );
    for (const s of ['every 3 days at 09:00 starting 2026-12-10 until 2027-01-01', 'every mon at 09:00']) {
      expect(parseRecurrence(s, ctx)?.rule.time).toEqual(nine);
    }
  });
});
