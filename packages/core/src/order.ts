import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * Fractional order keys: siblings sort by plain string comparison, and inserting between two
 * siblings never renumbers the others. https://observablehq.com/@dgreensp/implementing-fractional-indexing
 */

export function keyBetween(before: string | null | undefined, after: string | null | undefined): string {
  return generateKeyBetween(before ?? null, after ?? null);
}

export function keyAfter(last: string | null | undefined): string {
  return generateKeyBetween(last ?? null, null);
}

export function keyBefore(first: string | null | undefined): string {
  return generateKeyBetween(null, first ?? null);
}

export function keysAfter(last: string | null | undefined, n: number): string[] {
  return generateNKeysBetween(last ?? null, null, n);
}

export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
