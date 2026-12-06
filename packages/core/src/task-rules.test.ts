import { describe, expect, it } from 'vitest';
import { isUncompletable, priorityLabel } from './task-rules.js';

describe('isUncompletable', () => {
  it('is true only for a leading "* " prefix', () => {
    expect(isUncompletable('* Flight check-in')).toBe(true);
    expect(isUncompletable('*Flight')).toBe(false);
    expect(isUncompletable('Buy * milk')).toBe(false);
    expect(isUncompletable('')).toBe(false);
  });
});

describe('priorityLabel', () => {
  it('maps 1..4 to p1..p4', () => {
    expect([1, 2, 3, 4].map((p) => priorityLabel(p as 1 | 2 | 3 | 4))).toEqual(['p1', 'p2', 'p3', 'p4']);
  });
});
