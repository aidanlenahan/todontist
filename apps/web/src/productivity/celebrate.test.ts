import { describe, expect, it } from 'vitest';
import { shouldCelebrate } from './celebrate.js';
import type { Productivity } from './store.js';

const stats = (today: number, week: number, extra: Partial<Productivity['today']> = {}): Productivity => ({
  today: { date: '2026-12-09', count: today, goal: 3, dayOff: false, reached: today >= 3, ...extra },
  week: { start: '2026-12-07', count: week, goal: 10, reached: week >= 10 },
  vacation: false,
  days: [],
  weeks: [],
  totalCompleted: week,
  karma: null,
});

describe('goal celebrations', () => {
  it('celebrates reaching the daily goal while the app is open, once', () => {
    expect(shouldCelebrate(stats(2, 5), stats(3, 6), {})).toEqual(['daily']);
    expect(shouldCelebrate(stats(2, 5), stats(3, 6), { daily: '2026-12-09' })).toEqual([]);
    // Not on first load, and not when it was already reached.
    expect(shouldCelebrate(null, stats(3, 6), {})).toEqual([]);
    expect(shouldCelebrate(stats(3, 6), stats(4, 7), {})).toEqual([]);
  });
  it('celebrates the week instead when both are reached together', () => {
    expect(shouldCelebrate(stats(2, 9), stats(3, 10), {})).toEqual(['weekly']);
  });
  it('stays quiet on days off and on vacation', () => {
    expect(shouldCelebrate(stats(2, 5, { dayOff: true }), stats(3, 6, { dayOff: true }), {})).toEqual([]);
    expect(shouldCelebrate(stats(2, 5), { ...stats(3, 6), vacation: true }, {})).toEqual([]);
  });
});
