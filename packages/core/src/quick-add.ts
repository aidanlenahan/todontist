/**
 * Quick Add: one line of text → task fields.
 * "Pay rent every 1st #Home /Bills %finance p1 !1d {jan 5} for 30m"
 * Tokens inside URLs, code spans and markdown links are left alone, as are ranges the user
 * un-highlighted (`ignore`). Every recognised token is reported as a highlight for the editor.
 */
import {
  formatDate,
  fromLocalMinutes,
  instantToLocal,
  localMinutes,
  minutesOf,
  type CivilTime,
  type LocalDateTime,
} from './dates/civil.js';
import { resolveContext, type DateContext, type ResolvedContext } from './dates/context.js';
import { findDue, makeDue, parseDate } from './dates/due.js';
import { amount, Cursor, dateExpr } from './dates/grammar.js';
import { MASK, tokenize } from './dates/lexicon.js';
import { recurrenceAt } from './dates/recurrence.js';
import type { Due, Duration, Priority } from './model.js';
import { isUncompletable } from './task-rules.js';

export interface QuickAddContext extends DateContext {
  projects?: { id: string; name: string }[];
  sections?: { id: string; name: string; projectId: string }[];
  labels?: string[];
  /**
   * Leave #names and /names that match no project or section in the text (API and email: nobody is
   * there to see "#1234" turn into a project).
   */
  existingOnly?: boolean;
  /** Character ranges the user un-highlighted: kept as plain text. */
  ignore?: Range[];
  /** Setting "smart date recognition"; false leaves dates in the text. */
  smartDates?: boolean;
}

export interface Range {
  start: number;
  end: number;
}

export type HighlightType =
  'date' | 'deadline' | 'project' | 'section' | 'label' | 'priority' | 'reminder' | 'duration';

export interface Highlight extends Range {
  type: HighlightType;
  text: string;
}

export type ReminderSpec = { type: 'relative'; minuteOffset: number } | { type: 'absolute'; due: Due };

export interface QuickAddResult {
  content: string;
  uncompletable: boolean;
  due: Due | null;
  /** True when the text said "no date". */
  dueCleared: boolean;
  /** "YYYY-MM-DD" */
  deadline: string | null;
  /** id is null when the project doesn't exist yet (create it, or reject). */
  project: { id: string | null; name: string } | null;
  section: { id: string | null; name: string; projectId: string | null } | null;
  labels: string[];
  priority: Priority | null;
  reminders: ReminderSpec[];
  duration: Duration | null;
  highlights: Highlight[];
}

const PROTECTED = [
  /\[[^\]\n]*\]\([^)\s]*\)/g, // markdown link
  /`[^`\n]*`/g, // code span
  /\b(?:https?:\/\/|www\.)[^\s<>]+/gi, // URL
  /[\w.+-]+@[\w-]+\.[\w.-]+/g, // email address
];

/** Characters that end a #project / %label / /section name that isn't an existing one. */
const NAME_RE = /^[^\s#@%/!{}()[\],]+/u;

const isBoundary = (ch: string | undefined) => ch === undefined || /[\s(]/.test(ch);
const isNameEnd = (ch: string | undefined) => ch === undefined || /[\s,.;:!?)]/.test(ch);

export function parseQuickAdd(input: string, ctx: QuickAddContext): QuickAddResult {
  const x = resolveContext(ctx);
  const blocked: Range[] = [...(ctx.ignore ?? [])];
  for (const re of PROTECTED) {
    for (const m of input.matchAll(re)) blocked.push({ start: m.index, end: m.index + m[0].length });
  }
  const taken: Range[] = [];
  const highlights: Highlight[] = [];
  const free = (start: number, end: number) =>
    !blocked.some((r) => start < r.end && end > r.start) &&
    !taken.some((r) => start < r.end && end > r.start);
  const take = (type: HighlightType, start: number, end: number) => {
    taken.push({ start, end });
    highlights.push({ type, start, end, text: input.slice(start, end) });
  };
  /** The input with blocked/taken characters masked, so later matches can't use or span them. */
  const masked = () => {
    const chars = input.split(''); // UTF-16 units, matching regex indices
    for (const r of [...blocked, ...taken]) for (let i = r.start; i < r.end; i++) chars[i] = MASK;
    return chars.join('');
  };

  const result: QuickAddResult = {
    content: '',
    uncompletable: false,
    due: null,
    dueCleared: false,
    deadline: null,
    project: null,
    section: null,
    labels: [],
    priority: null,
    reminders: [],
    duration: null,
    highlights,
  };

  // {deadline}
  for (const m of input.matchAll(/\{([^{}\n]+)\}/g)) {
    const end = m.index + m[0].length;
    if (!free(m.index, end)) continue;
    const d = parseDate(m[1]!, ctx);
    if (!d || 'clear' in d) continue;
    result.deadline = formatDate(d.date);
    take('deadline', m.index, end);
    break;
  }

  // #project (first one wins)
  const projects = [...(ctx.projects ?? [])].sort((a, b) => b.name.length - a.name.length);
  for (const at of prefixPositions(input, '#')) {
    const hit = matchName(input, at + 1, projects);
    if (!hit || (ctx.existingOnly && !hit.item) || !free(at, hit.end)) continue;
    result.project = { id: hit.item?.id ?? null, name: hit.name };
    take('project', at, hit.end);
    break;
  }

  // /section, within the chosen project when there is one
  const sections = [...(ctx.sections ?? [])]
    .filter((s) => !result.project || s.projectId === result.project.id)
    .sort((a, b) => b.name.length - a.name.length);
  for (const at of prefixPositions(input, '/')) {
    const hit = matchName(input, at + 1, sections);
    if (!hit || (ctx.existingOnly && !hit.item) || !free(at, hit.end)) continue;
    result.section = { id: hit.item?.id ?? null, name: hit.name, projectId: hit.item?.projectId ?? null };
    take('section', at, hit.end);
    break;
  }

  // %label / @label (any number)
  const labels = [...(ctx.labels ?? [])]
    .map((name) => ({ name }))
    .sort((a, b) => b.name.length - a.name.length);
  for (const at of [...prefixPositions(input, '%'), ...prefixPositions(input, '@')].sort((a, b) => a - b)) {
    const hit = matchName(input, at + 1, labels);
    if (!hit || !free(at, hit.end)) continue;
    if (!result.labels.some((l) => l.toLowerCase() === hit.name.toLowerCase())) result.labels.push(hit.name);
    take('label', at, hit.end);
  }

  // p1–p4 (last one wins)
  for (const m of input.matchAll(/(?<=^|\s)p([1-4])(?=\s|$)/gi)) {
    if (!free(m.index, m.index + 2)) continue;
    result.priority = Number(m[1]) as Priority;
    take('priority', m.index, m.index + 2);
  }

  // !reminders
  for (const at of prefixPositions(input, '!')) {
    if (!free(at, at + 1)) continue;
    const r = reminderAt(masked(), at + 1, x, ctx);
    if (!r || !free(at, r.end)) continue;
    result.reminders.push(r.spec);
    take('reminder', at, r.end);
  }

  // durations: "for 45m", "from 9:00 to 10:00", "9:30-10:00"
  let rangeStart: CivilTime | null = null;
  for (const m of input.matchAll(DURATION_RE)) {
    const start = m.index + m[1]!.length;
    const end = m.index + m[0].length;
    if (!free(start, end)) continue;
    const d = durationOf(m[2]!);
    if (!d) continue;
    result.duration = d;
    take('duration', start, end);
    break;
  }
  if (!result.duration) {
    for (const m of input.matchAll(RANGE_RE)) {
      const start = m.index + m[1]!.length;
      const end = m.index + m[0].length;
      if (!free(start, end)) continue;
      const from = clockOf(m[3]!, m[4] ?? m[6]);
      const to = clockOf(m[5]!, m[6]);
      if (!from || !to || !(m[3]!.includes(':') || m[4] || m[6])) continue;
      const mins = (minutesOf(to) - minutesOf(from) + 1440) % 1440;
      if (mins === 0) continue;
      result.duration = { amount: mins, unit: 'minute' };
      rangeStart = from;
      take('duration', start, end);
      break;
    }
  }

  // the date (recurring or not)
  if (ctx.smartDates !== false) {
    const found = findDue(masked(), ctx);
    if (found) {
      take('date', found.start, found.end);
      if ('clear' in found) result.dueCleared = true;
      else result.due = found.due;
    }
  }
  if (rangeStart) {
    const at = (date: LocalDateTime['date']): LocalDateTime => ({ date, time: rangeStart });
    const t = `${String(rangeStart.h).padStart(2, '0')}:${String(rangeStart.mi).padStart(2, '0')}`;
    if (result.due && !result.due.date.includes('T')) {
      result.due = {
        ...result.due,
        date: `${result.due.date}T${t}:00`,
        string: `${result.due.string} at ${t}`,
      };
    } else if (!result.due) {
      const passed = minutesOf(rangeStart) < minutesOf(x.nowTime);
      const day = passed
        ? fromLocalMinutes(localMinutes({ date: x.today, time: null }) + 1440).date
        : x.today;
      result.due = makeDue(at(day), `${passed ? 'tomorrow' : 'today'} at ${t}`, false);
    }
  }

  // what's left is the content
  const cut = [...taken].sort((a, b) => a.start - b.start);
  let content = '';
  let pos = 0;
  for (const r of cut) {
    content += input.slice(pos, r.start);
    pos = Math.max(pos, r.end);
  }
  content += input.slice(pos);
  result.content = content.replace(/[ \t]{2,}/g, ' ').trim();
  result.uncompletable = isUncompletable(result.content);
  highlights.sort((a, b) => a.start - b.start);
  return result;
}

/** Positions of `ch` that start a token (start of text, or after whitespace / "("). */
function prefixPositions(input: string, ch: string): number[] {
  const out: number[] = [];
  for (let i = input.indexOf(ch); i !== -1; i = input.indexOf(ch, i + 1)) {
    if (isBoundary(input[i - 1]) && input[i + 1] !== undefined && !/\s/.test(input[i + 1]!)) out.push(i);
  }
  return out;
}

/** Longest existing name at `from` (case-insensitive, may contain spaces), else a new single word. */
function matchName<T extends { name: string }>(
  input: string,
  from: number,
  items: T[],
): { item: T | null; name: string; end: number } | null {
  const rest = input.slice(from).toLowerCase();
  for (const item of items) {
    const n = item.name.toLowerCase();
    if (n && rest.startsWith(n) && isNameEnd(input[from + n.length])) {
      return { item, name: item.name, end: from + item.name.length };
    }
  }
  const m = NAME_RE.exec(input.slice(from));
  if (!m) return null;
  const name = m[0].replace(/[.,;:?]+$/, '');
  return name ? { item: null, name, end: from + name.length } : null;
}

// ---------------------------------------------------------------------------------------------
// Durations

const DURATION_RE =
  /(^|\s)(for\s+(?:\d+\s*(?:h|hr|hrs|hours?)(?:\s*\d+\s*(?:m|min|mins|minutes?))?|\d+\s*(?:m|min|mins|minutes?)|\d+\s*(?:d|days?)))(?=$|[\s.,;!])/gi;

const TIME_PART = String.raw`\d{1,2}(?::\d{2})?`;
const RANGE_RE = new RegExp(
  String.raw`(^|\s)((?:from\s+)?(${TIME_PART})\s*(am|pm)?\s*(?:-|–|to)\s*(${TIME_PART})\s*(am|pm)?)(?=$|[\s.,;!])`,
  'gi',
);

function durationOf(text: string): Duration | null {
  const t = text.toLowerCase();
  const days = /(\d+)\s*d/.exec(t);
  if (days && !/h|m/.test(t.replace(/^for\s+/, '').replace(/days?/, ''))) {
    const n = Number(days[1]);
    return n > 0 ? { amount: n, unit: 'day' } : null;
  }
  const h = /(\d+)\s*h/.exec(t);
  const m = /(\d+)\s*m/.exec(t.replace(/(\d+)\s*h\w*/, ''));
  const mins = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  return mins > 0 && mins <= 1440 ? { amount: mins, unit: 'minute' } : null;
}

function clockOf(text: string, suffix: string | undefined): CivilTime | null {
  const [hs, ms] = text.split(':');
  let h = Number(hs);
  const mi = ms === undefined ? 0 : Number(ms);
  if (mi > 59) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (suffix.toLowerCase() === 'pm' ? 12 : 0);
  } else if (h > 23) return null;
  return { h, mi };
}

// ---------------------------------------------------------------------------------------------
// Reminders: !30m, !2h30m, !1hb, !0mb, !1h before, !later, !6pm, !tmr 3pm, !every sat 9am

const DEFAULT_REMINDER_TIME: CivilTime = { h: 9, mi: 0 };

function reminderAt(
  text: string,
  from: number,
  x: ResolvedContext,
  ctx: DateContext,
): { spec: ReminderSpec; end: number } | null {
  const toks = tokenize(text.slice(from)).map((t) => ({ ...t, start: t.start + from, end: t.end + from }));
  if (toks.length === 0 || toks[0]!.start !== from) return null;
  let limit = 0;
  while (limit < toks.length && !toks[limit]!.raw.includes(MASK)) limit++;
  const c = new Cursor(toks, 0, limit);
  const endAt = (i: number) => toks[i - 1]!.end;
  const absolute = (at: LocalDateTime, i: number, recurring = false, string?: string) => ({
    spec: { type: 'absolute' as const, due: makeDue(at, string ?? text.slice(from, endAt(i)), recurring) },
    end: endAt(i),
  });

  // 30m, 2h30m, 1hb, 0mb, 1h before, 30 min before
  const compact = /^(?:(\d+)h)?(?:(\d+)m(?:in)?)?(b)?$/.exec(c.word() ?? '');
  let minutes: number | null = null;
  let before = false;
  if (compact && (compact[1] !== undefined || compact[2] !== undefined)) {
    c.i++;
    minutes = Number(compact[1] ?? 0) * 60 + Number(compact[2] ?? 0);
    before = compact[3] === 'b';
  } else {
    const a = amount(c, false);
    if (a && (a.unit === 'minute' || a.unit === 'hour' || a.unit === 'day')) {
      minutes = a.n * (a.unit === 'minute' ? 1 : a.unit === 'hour' ? 60 : 1440);
    } else c.i = 0;
  }
  if (minutes !== null) {
    if (!before && c.accept('before')) before = true;
    if (before) return { spec: { type: 'relative', minuteOffset: minutes }, end: endAt(c.i) };
    return absolute(instantToLocal(x.nowMs + minutes * 60_000, x.timezone), c.i);
  }

  if (c.accept('later')) {
    const at = instantToLocal(x.nowMs + 4 * 3_600_000, x.timezone);
    return absolute({ date: at.date, time: { h: at.time!.h, mi: 0 } }, c.i);
  }

  const rec = recurrenceAt(text, toks, 0, ctx);
  if (rec?.first) {
    const p = rec.rule.pattern;
    const subDay = p.type === 'interval' && (p.unit === 'hour' || p.unit === 'minute');
    if (rec.first.time || subDay) return absolute(rec.first, rec.next, true, rec.string);
    const withTime = recurrenceAt(`${rec.string} at 9am`, tokenize(`${rec.string} at 9am`), 0, ctx);
    if (withTime?.first) {
      return {
        spec: { type: 'absolute', due: makeDue(withTime.first, withTime.string, true) },
        end: endAt(rec.next),
      };
    }
  }

  const d = dateExpr(c, x);
  if (d && !('clear' in d)) return absolute({ date: d.date, time: d.time ?? DEFAULT_REMINDER_TIME }, c.i);
  return null;
}
