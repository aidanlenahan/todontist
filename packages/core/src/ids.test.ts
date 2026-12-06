import { describe, expect, it } from 'vitest';
import { isUlid, ulid } from './ids.js';
import { keyAfter, keyBefore, keyBetween, keysAfter } from './order.js';

describe('ulid', () => {
  it('is 26 Crockford chars and sorts by time', () => {
    const a = ulid(1_700_000_000_000);
    const b = ulid(1_700_000_000_001);
    expect(isUlid(a)).toBe(true);
    expect(a < b).toBe(true);
  });

  it('is monotonic within the same millisecond', () => {
    const ids = Array.from({ length: 50 }, () => ulid(1_800_000_000_000));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(50);
  });
});

describe('order keys', () => {
  it('inserts between, before and after with string ordering', () => {
    const a = keyAfter(null);
    const c = keyAfter(a);
    const b = keyBetween(a, c);
    const z = keyBefore(a);
    expect([c, a, b, z].sort()).toEqual([z, a, b, c]);
  });

  it('generates n ascending keys', () => {
    const keys = keysAfter(null, 5);
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(5);
  });
});
