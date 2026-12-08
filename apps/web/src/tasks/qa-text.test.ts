import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from '@todontist/core';
import { append, dayPhrase, removeRange, setToken } from './qa-text.js';

const ctx = {
  now: new Date('2026-12-08T15:00:00Z'),
  timezone: 'America/New_York',
  labels: ['home', 'deep work'],
};
const parse = (t: string) => parseQuickAdd(t, ctx);

describe('Quick Add button edits', () => {
  it('adds a token, then replaces it', () => {
    let t = setToken('Pay rent', parse('Pay rent'), 'priority', 'p1');
    expect(t).toBe('Pay rent p1');
    t = setToken(t, parse(t), 'priority', 'p3');
    expect(t).toBe('Pay rent p3');
    expect(parse(t).priority).toBe(3);
    t = setToken(t, parse(t), 'priority', '');
    expect(t).toBe('Pay rent ');
    expect(parse(t).priority).toBeNull();
  });

  it('swaps the date and keeps the rest', () => {
    const t = 'Call mom tomorrow p2';
    const next = setToken(t, parse(t), 'date', 'dec 20');
    expect(next).toBe('Call mom dec 20 p2');
    expect(parse(next).due?.date).toBe('2026-12-20');
  });

  it('writes deadlines and durations the parser reads back', () => {
    let t = setToken(
      'Report',
      parse('Report'),
      'deadline',
      `{${dayPhrase({ y: 2027, m: 1, d: 5 }, { y: 2026, m: 12, d: 8 })}}`,
    );
    expect(t).toBe('Report {jan 5 2027}');
    expect(parse(t).deadline).toBe('2027-01-05');
    t = setToken(t, parse(t), 'duration', 'for 90m');
    expect(parse(t).duration).toEqual({ amount: 90, unit: 'minute' });
  });

  it('adds and removes labels, names with spaces included', () => {
    let t = append('Write', '@deep work');
    expect(parse(t).labels).toEqual(['deep work']);
    const h = parse(t).highlights.find((x) => x.type === 'label')!;
    t = removeRange(t, h.start, h.end);
    expect(t).toBe('Write ');
    expect(parse(t).labels).toEqual([]);
  });

  it('adds reminders the parser understands', () => {
    const t = append('Dentist tomorrow 3pm', '!1hb');
    expect(parse(t).reminders).toEqual([{ type: 'relative', minuteOffset: 60 }]);
  });
});
