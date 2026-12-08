import { describe, expect, it } from 'vitest';
import { fold, fuzzy, highlightRuns, looksLikeFilter, matchScore } from './match.js';

describe('matchScore', () => {
  it('matches word prefixes, ignoring case and accents', () => {
    expect(matchScore('buy mi', 'Buy milk')).toBeGreaterThan(0);
    expect(matchScore('cafe', 'Café receipts')).toBeGreaterThan(0);
    expect(matchScore('milk buy', 'Buy milk')).toBeGreaterThan(0);
    expect(matchScore('ilk', 'Buy milk')).toBeGreaterThan(0); // inside a word, 3+ letters
    expect(matchScore('il', 'Buy milk')).toBe(0);
    expect(matchScore('bread', 'Buy milk')).toBe(0);
    expect(matchScore('', 'Buy milk')).toBe(0);
  });

  it('ranks exact words, phrases and short texts higher', () => {
    expect(matchScore('milk', 'Buy milk')).toBeGreaterThan(matchScore('milk', 'Buy milkshake'));
    expect(matchScore('buy milk', 'Buy milk today')).toBeGreaterThan(matchScore('buy milk', 'Milk: buy it'));
    expect(matchScore('tax', 'Taxes')).toBeGreaterThan(
      matchScore('tax', 'Ask the accountant about taxes for next year'),
    );
  });
});

describe('fuzzy', () => {
  it('matches subsequences and prefers word starts', () => {
    expect(fuzzy('tdy', 'Today')?.indices).toEqual([0, 2, 4]);
    expect(fuzzy('fl', 'Filters & Labels')?.indices).toEqual([0, 10]);
    expect(fuzzy('xyz', 'Today')).toBeNull();
    expect(fuzzy('up', 'Upcoming')!.score).toBeGreaterThan(fuzzy('up', 'Sync now (pull updates)')!.score);
  });

  it('splits text into highlighted runs', () => {
    expect(highlightRuns('Today', [0, 1, 4])).toEqual([
      { text: 'To', hit: true },
      { text: 'da', hit: false },
      { text: 'y', hit: true },
    ]);
  });

  it('folds accents', () => {
    expect(fold('Crème Brûlée')).toBe('creme brulee');
  });
});

describe('looksLikeFilter', () => {
  it('spots filter syntax but leaves plain words to text search', () => {
    for (const q of [
      '#Work',
      'today | overdue',
      '@waiting',
      'p1',
      'today, tomorrow',
      'next 7 days',
      'due before: friday',
      '!#Work',
    ])
      expect(looksLikeFilter(q), q).toBe(true);
    for (const q of ['buy milk', 'today meeting notes', 'p1 report', ''])
      expect(looksLikeFilter(q), q).toBe(false);
  });
});
