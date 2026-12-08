/** Text edits behind the Quick Add buttons: they write the same tokens you could type. */
import type { CivilDate, HighlightType, QuickAddResult } from '@todontist/core';
import { monthShort } from '../format.js';

/** Replaces the first recognised part of this type with `token` (or adds it at the end). */
export function setToken(text: string, parsed: QuickAddResult, type: HighlightType, token: string): string {
  const h = parsed.highlights.find((x) => x.type === type);
  if (h) return tidy(text.slice(0, h.start) + token + text.slice(h.end));
  return token ? `${text.replace(/\s+$/, '')}${text.trim() ? ' ' : ''}${token}` : text;
}

/** Removes one recognised part. */
export function removeRange(text: string, start: number, end: number): string {
  return tidy(text.slice(0, start) + text.slice(end));
}

const tidy = (s: string) => s.replace(/ {2,}/g, ' ').replace(/^ /, '');

export const append = (text: string, token: string) =>
  `${text.replace(/\s+$/, '')}${text.trim() ? ' ' : ''}${token}`;

/** "dec 20", or "dec 20 2027" outside this year: text the date parser reads back. */
export function dayPhrase(d: CivilDate, today: CivilDate): string {
  return `${monthShort(d.m).toLowerCase()} ${d.d}${d.y === today.y ? '' : ` ${d.y}`}`;
}
