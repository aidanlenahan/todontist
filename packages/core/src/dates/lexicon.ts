/** Word lists for the date grammar. Matching is case-insensitive; apostrophes are dropped. */

/** Marks masked characters (e.g. text Quick Add already used); date matches never span one. */
export const MASK = String.fromCharCode(1);

export interface Token {
  /** Lower-cased, apostrophes removed, "a.m." → "am" */
  norm: string;
  raw: string;
  start: number;
  end: number;
}

const TOKEN_RE = /[\p{L}\p{N}]+(?:[:./'’-][\p{L}\p{N}]+)*!?|[^\s\p{L}\p{N}]/gu;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const raw = m[0];
    let norm = raw.toLowerCase().replace(/['’]/g, '');
    if (norm === 'a.m' || norm === 'p.m') norm = norm.replace('.', '');
    out.push({ norm, raw, start: m.index, end: m.index + raw.length });
  }
  return out;
}

const WEEKDAY_FULL = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const WEEKDAY_ALIASES: Record<string, number> = {
  tues: 2,
  tu: 2,
  weds: 3,
  thur: 4,
  thurs: 4,
  th: 4,
  thr: 4,
  thu: 4,
};

const MONTH_FULL = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_ALIASES: Record<string, number> = { sept: 9 };

/** Full name, a listed alias, or a prefix of at least 3 letters ("wed", "wednes", "sept"). */
function lookupName(word: string, full: string[], aliases: Record<string, number>): number | null {
  if (aliases[word] !== undefined) return aliases[word];
  if (word.length < 3) return null;
  const i = full.findIndex((name) => name.startsWith(word));
  return i === -1 ? null : i + 1;
}

export const lookupWeekday = (w: string | undefined) =>
  w === undefined ? null : lookupName(w, WEEKDAY_FULL, WEEKDAY_ALIASES);
export const lookupMonth = (w: string | undefined) =>
  w === undefined ? null : lookupName(w, MONTH_FULL, MONTH_ALIASES);

export const TODAY_WORDS = new Set(['today', 'tod', 'tdy', 'tday', 'todya', 'toady']);
export const TOMORROW_WORDS = new Set([
  'tomorrow',
  'tom',
  'tmr',
  'tmrw',
  'tmw',
  'tomo',
  'tomorow',
  'tommorow',
  'tommorrow',
  'tomorrrow',
]);
export const YESTERDAY_WORDS = new Set(['yesterday', 'yday', 'yest']);

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};

/** A plain count: digits or a small number word. `a`/`an` count as 1 when `allowArticle`. */
export function lookupNumber(w: string | undefined, allowArticle = false): number | null {
  if (w === undefined) return null;
  if (/^\d{1,4}$/.test(w)) return Number(w);
  if (allowArticle && (w === 'a' || w === 'an')) return 1;
  return NUMBER_WORDS[w] ?? null;
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  last: -1,
};

/** "1st", "22nd", "third", "last" (-1). Plain numbers are not ordinals. */
export function lookupOrdinal(w: string | undefined): number | null {
  if (w === undefined) return null;
  const m = /^(\d{1,2})(st|nd|rd|th)$/.exec(w);
  if (m) return Number(m[1]);
  return ORDINAL_WORDS[w] ?? null;
}

export type Unit = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year' | 'quarter' | 'workday';

const UNIT_WORDS: Record<string, Unit> = {
  minute: 'minute',
  minutes: 'minute',
  min: 'minute',
  mins: 'minute',
  hour: 'hour',
  hours: 'hour',
  hr: 'hour',
  hrs: 'hour',
  h: 'hour',
  day: 'day',
  days: 'day',
  d: 'day',
  week: 'week',
  weeks: 'week',
  wk: 'week',
  wks: 'week',
  w: 'week',
  month: 'month',
  months: 'month',
  mo: 'month',
  mos: 'month',
  mth: 'month',
  mths: 'month',
  year: 'year',
  years: 'year',
  yr: 'year',
  yrs: 'year',
  y: 'year',
  quarter: 'quarter',
  quarters: 'quarter',
  workday: 'workday',
  workdays: 'workday',
  businessday: 'workday',
  businessdays: 'workday',
};

export const lookupUnit = (w: string | undefined): Unit | null =>
  w === undefined ? null : (UNIT_WORDS[w] ?? null);

/** "5d", "2h", "30min", "3w", "2mo", "1y" */
export function compactAmount(w: string | undefined): { n: number; unit: Unit } | null {
  if (w === undefined) return null;
  const m = /^(\d{1,4})(min|mins|m|h|hr|hrs|d|w|wk|mo|y|yr)$/.exec(w);
  if (!m) return null;
  const unit: Unit = m[2]!.startsWith('m') ? (m[2] === 'mo' ? 'month' : 'minute') : lookupUnit(m[2])!;
  return { n: Number(m[1]), unit };
}

/** Holidays as [token sequence, month, day]. Longest sequences first. Extend freely. */
export const HOLIDAYS: [string[], number, number][] = [
  [['new', 'years', 'eve'], 12, 31],
  [['new', 'year', 'eve'], 12, 31],
  [['new', 'years', 'day'], 1, 1],
  [['new', 'year', 'day'], 1, 1],
  [['valentines', 'day'], 2, 14],
  [['valentine', 'day'], 2, 14],
  [['christmas', 'eve'], 12, 24],
  [['christmas', 'day'], 12, 25],
  [['new', 'years'], 1, 1],
  [['new', 'year'], 1, 1],
  [['nye'], 12, 31],
  [['valentines'], 2, 14],
  [['valentine'], 2, 14],
  [['halloween'], 10, 31],
  [['christmas'], 12, 25],
  [['xmas'], 12, 25],
];
