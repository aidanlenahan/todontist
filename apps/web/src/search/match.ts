/** Text matching for search (word prefixes, ranked) and the command palette (fuzzy, highlighted). */

/** Lowercase without accents: "Café Ü" → "cafe u". */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

const WORD = /[\p{L}\p{N}]+/gu;

export function words(s: string): string[] {
  return fold(s).match(WORD) ?? [];
}

/**
 * Every query word must start a word in the text (or appear inside it, for 3+ letters).
 * Returns a score (higher is better) or 0 for no match.
 */
export function matchScore(query: string | string[], text: string): number {
  const q = typeof query === 'string' ? words(query) : query;
  if (!q.length) return 0;
  const t = words(text);
  if (!t.length) return 0;
  let score = 0;
  for (const w of q) {
    let best = 0;
    for (let i = 0; i < t.length; i++) {
      const tw = t[i]!;
      let s = 0;
      if (tw === w) s = 10;
      else if (tw.startsWith(w)) s = 6 + Math.min(3, (w.length / tw.length) * 3);
      else if (w.length >= 3 && tw.includes(w)) s = 3;
      if (s) best = Math.max(best, s - Math.min(i, 10) * 0.1);
    }
    if (!best) return 0;
    score += best;
  }
  // Whole phrase in order is a strong signal.
  if (q.length > 1 && fold(text).includes(q.join(' '))) score += 5;
  // Shorter texts are closer matches.
  return score + 2 / (1 + t.length / 4);
}

export interface Fuzzy {
  score: number;
  /** Matched character positions in the original text */
  indices: number[];
}

/**
 * Fuzzy subsequence match ("tdy" → "Today"), preferring word starts and runs.
 * Accents are ignored only for precomposed letters, so `indices` line up with the text.
 */
export function fuzzy(query: string, text: string): Fuzzy | null {
  const q = fold(query).replace(/\s+/g, '');
  if (!q) return { score: 0, indices: [] };
  const t = fold(text);
  if (t.length !== text.length) return wordFallback(query, text);
  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    // Prefer the next occurrence at a word start, else the next one at all.
    let at = -1;
    for (let i = ti; i < t.length; i++) {
      if (t[i] !== ch) continue;
      if (at < 0) at = i;
      const start = i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]!);
      if (start || i === prev + 1) {
        at = i;
        break;
      }
    }
    if (at < 0) return null;
    const start = at === 0 || !/[\p{L}\p{N}]/u.test(t[at - 1]!);
    score += 1 + (start ? 3 : 0) + (at === prev + 1 ? 2 : 0) - Math.min(at - ti, 8) * 0.1;
    indices.push(at);
    prev = at;
    ti = at + 1;
  }
  if (t.startsWith(q)) score += 4;
  return { score: score - t.length * 0.02, indices };
}

function wordFallback(query: string, text: string): Fuzzy | null {
  const s = matchScore(query, text);
  return s ? { score: s, indices: [] } : null;
}

/** Splits text into plain and highlighted runs for rendering. */
export function highlightRuns(text: string, indices: number[]): { text: string; hit: boolean }[] {
  if (!indices.length) return [{ text, hit: false }];
  const set = new Set(indices);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    const last = out.at(-1);
    if (last && last.hit === hit) last.text += text[i];
    else out.push({ text: text[i]!, hit });
  }
  return out;
}

const FILTER_WORDS =
  /^(today|tomorrow|yesterday|overdue|od|recurring|subtasks?|no (date|due date|time|deadline|labels?|priority)|view all|p[1-4]|priority [1-4]|(next )?\d+ days?|-\d+ days?|(date|due|deadline|created)( before| after)? ?:.*|search:.*)$/i;

/**
 * Whether a search looks like filter syntax ("#Work & p1", "today | overdue", "@waiting").
 * Plain words ("buy milk") are left to text search even though "milk" alone isn't a filter.
 */
export function looksLikeFilter(q: string): boolean {
  const s = q.trim();
  if (!s) return false;
  if (/[&|()]/.test(s) || /^[#@%/!]/.test(s) || /(^|\s)[#@%][^\s]/.test(s)) return true;
  return s.split(',').every((part) => FILTER_WORDS.test(part.trim()));
}

// ── Recent searches ───────────────────────────────────────────────────────

const RECENT_KEY = 'todontist:recent-searches';

export function recentSearches(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

export function rememberSearch(q: string): void {
  const s = q.trim();
  if (!s) return;
  const next = [s, ...recentSearches().filter((x) => x.toLowerCase() !== s.toLowerCase())].slice(0, 5);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: recents are a nicety.
  }
}

export function forgetSearches(): void {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    // ignore
  }
}
