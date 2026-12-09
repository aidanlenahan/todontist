/**
 * Filter query language: `(today | overdue) & #Work & !%waiting, p1 & no date`.
 * Operators: | (or), & (and), ! (not), ( ), and "," which splits the query into separate lists.
 * `\` escapes the next character (so names can contain operators), `*` is a wildcard in names.
 * Dates are resolved when the query is compiled, i.e. when the view is opened.
 */
import {
  addDays,
  addMonths,
  compareDates,
  instantToLocal,
  localMinutes,
  parseDueDate,
  type CivilDate,
  type LocalDateTime,
} from './dates/civil.js';
import { resolveContext, type DateContext } from './dates/context.js';
import { parseDate } from './dates/due.js';
import type { Deadline, Due, Id, Priority } from './model.js';
import { isUncompletable } from './task-rules.js';

export class FilterSyntaxError extends Error {
  constructor(
    message: string,
    /** Character offset in the query */
    readonly position: number,
    readonly length = 1,
  ) {
    super(message);
    this.name = 'FilterSyntaxError';
  }
}

type DateField = 'date' | 'due' | 'deadline' | 'created';

export type FilterTerm =
  | { kind: 'all' }
  | { kind: 'overdue' }
  | { kind: 'noDate' }
  | { kind: 'noTime' }
  | { kind: 'noDeadline' }
  | { kind: 'recurring' }
  | { kind: 'subtask' }
  | { kind: 'noLabels' }
  | { kind: 'uncompletable' }
  | { kind: 'priority'; priority: Priority }
  | { kind: 'search'; text: string }
  | { kind: 'project'; pattern: RegExp; withChildren: boolean }
  | { kind: 'section'; pattern: RegExp }
  | { kind: 'label'; pattern: RegExp }
  | { kind: 'date'; field: DateField; op: 'on' | 'before' | 'after'; value: LocalDateTime }
  | { kind: 'dateRange'; from: CivilDate; to: CivilDate };

export type FilterNode =
  | { type: 'or' | 'and'; left: FilterNode; right: FilterNode }
  | { type: 'not'; operand: FilterNode }
  | { type: 'term'; term: FilterTerm; text: string; start: number; end: number };

export interface CompiledFilter {
  groups: { query: string; node: FilterNode }[];
  /** "Now" the dates were resolved against, in the user's zone. */
  now: LocalDateTime;
  timezone: string;
}

// ---------------------------------------------------------------------------------------------
// Lexer

type Tok =
  | { type: '|' | '&' | '!' | '(' | ')' | ','; pos: number }
  | { type: 'term'; text: string; pos: number; end: number };

/** Stands for an escaped "*" inside a term, so it isn't treated as a wildcard. */
const LITERAL_STAR = String.fromCharCode(2);

function lex(query: string): Tok[] {
  const out: Tok[] = [];
  let buf = '';
  let bufStart = -1;
  let bufEnd = -1;
  const flush = () => {
    const text = buf.trim();
    if (text) {
      const lead = buf.length - buf.trimStart().length;
      out.push({ type: 'term', text, pos: bufStart + lead, end: bufEnd });
    }
    buf = '';
    bufStart = -1;
  };
  for (let i = 0; i < query.length; i++) {
    const ch = query[i]!;
    if (ch === '\\') {
      const next = query[i + 1];
      if (next === undefined) throw new FilterSyntaxError('Nothing to escape after "\\"', i);
      if (bufStart === -1) bufStart = i;
      buf += next === '*' ? LITERAL_STAR : next;
      bufEnd = i + 2;
      i++;
      continue;
    }
    if ('|&!(),'.includes(ch)) {
      flush();
      out.push({ type: ch as '|', pos: i });
      continue;
    }
    if (bufStart === -1) {
      if (/\s/.test(ch)) continue;
      bufStart = i;
    }
    buf += ch;
    if (!/\s/.test(ch)) bufEnd = i + 1;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------
// Parser

/** Compiles a query. Throws FilterSyntaxError with a position for the editor. */
export type NamedKind = 'project' | 'section' | 'label';

const PREFIXES: Record<NamedKind, string[]> = { project: ['##', '#'], section: ['/'], label: ['%', '@'] };

/**
 * A saved query with every exact reference to a renamed project, section or label updated
 * (`#Work` → `#Office`, `##Work`, `%home` …). Wildcards (`#Wo*`) and everything else are left as
 * written. A query that can't even be split into terms is returned unchanged.
 */
export function renameInFilter(query: string, kind: NamedKind, from: string, to: string): string {
  let toks: Tok[];
  try {
    toks = lex(query);
  } catch {
    return query;
  }
  const old = from.trim().toLowerCase();
  const escaped = to.trim().replace(/[\\|&!(),*]/g, (ch) => `\\${ch}`);
  let out = '';
  let last = 0;
  for (const t of toks) {
    if (t.type !== 'term') continue;
    const prefix = PREFIXES[kind].find((p) => t.text.startsWith(p));
    if (!prefix) continue;
    const name = t.text.slice(prefix.length);
    if (name.includes('*') || name.replaceAll(LITERAL_STAR, '*').trim().toLowerCase() !== old) continue;
    out += query.slice(last, t.pos) + prefix + escaped;
    last = t.end;
  }
  return last === 0 ? query : out + query.slice(last);
}

export function compileFilter(query: string, ctx: DateContext): CompiledFilter {
  const x = resolveContext(ctx);
  const now: LocalDateTime = { date: x.today, time: x.nowTime };
  const toks = lex(query);
  let i = 0;
  const peek = () => toks[i];
  const fail = (msg: string, at = peek()): never => {
    const pos = at ? at.pos : query.length;
    throw new FilterSyntaxError(msg, pos, at?.type === 'term' ? at.end - at.pos : 1);
  };

  const expr = (): FilterNode => {
    let left = and();
    while (peek()?.type === '|') {
      i++;
      left = { type: 'or', left, right: and() };
    }
    return left;
  };
  const and = (): FilterNode => {
    let left = unary();
    while (peek()?.type === '&') {
      i++;
      left = { type: 'and', left, right: unary() };
    }
    return left;
  };
  const unary = (): FilterNode => {
    const t = peek();
    if (!t) return fail('The query ends too early');
    if (t.type === '!') {
      i++;
      return { type: 'not', operand: unary() };
    }
    if (t.type === '(') {
      i++;
      const inner = expr();
      if (peek()?.type !== ')') fail('Missing ")"', peek() ?? t);
      i++;
      return inner;
    }
    if (t.type === 'term') {
      i++;
      return {
        type: 'term',
        term: interpret(t.text, t.pos, t.end, ctx),
        text: t.text,
        start: t.pos,
        end: t.end,
      };
    }
    return fail(`Unexpected "${t.type}"`);
  };

  const groups: CompiledFilter['groups'] = [];
  if (toks.length === 0) throw new FilterSyntaxError('The query is empty', 0);
  for (;;) {
    const startTok = peek();
    const node = expr();
    const endTok = peek();
    const from = startTok ? startTok.pos : 0;
    const to = endTok ? endTok.pos : query.length;
    groups.push({ query: query.slice(from, to).trim(), node });
    if (!endTok) break;
    if (endTok.type !== ',')
      fail(`Unexpected "${endTok.type === 'term' ? endTok.text : endTok.type}"`, endTok);
    i++;
  }
  return { groups, now, timezone: x.timezone };
}

function wildcard(name: string): RegExp {
  const src = name
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replaceAll(LITERAL_STAR, '\\*');
  return new RegExp(`^${src}$`, 'i');
}

const SIMPLE: Record<string, FilterTerm> = {
  all: { kind: 'all' },
  'view all': { kind: 'all' },
  overdue: { kind: 'overdue' },
  od: { kind: 'overdue' },
  'no date': { kind: 'noDate' },
  'no due date': { kind: 'noDate' },
  'no time': { kind: 'noTime' },
  'no deadline': { kind: 'noDeadline' },
  'no labels': { kind: 'noLabels' },
  'no label': { kind: 'noLabels' },
  recurring: { kind: 'recurring' },
  subtask: { kind: 'subtask' },
  subtasks: { kind: 'subtask' },
  uncompletable: { kind: 'uncompletable' },
  'no priority': { kind: 'priority', priority: 4 },
};

const UNSUPPORTED = /^(assigned|shared|workspace|added by|assigned to|assigned by)\b/;

function interpret(raw: string, start: number, end: number, ctx: DateContext): FilterTerm {
  const text = raw.replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  const err = (msg: string) => new FilterSyntaxError(msg, start, end - start);

  const simple = SIMPLE[lower];
  if (simple) return simple;
  const prio = /^(?:p|priority )([1-4])$/.exec(lower);
  if (prio) return { kind: 'priority', priority: Number(prio[1]) as Priority };
  if (lower.startsWith('search:')) {
    const q = text.slice(7).trim().replaceAll(LITERAL_STAR, '*');
    if (!q) throw err('"search:" needs some words');
    return { kind: 'search', text: q.toLowerCase() };
  }
  if (text.startsWith('##')) return { kind: 'project', pattern: nameOf(text.slice(2)), withChildren: true };
  if (text.startsWith('#')) return { kind: 'project', pattern: nameOf(text.slice(1)), withChildren: false };
  if (text.startsWith('/')) return { kind: 'section', pattern: nameOf(text.slice(1)) };
  if (text.startsWith('%') || text.startsWith('@')) return { kind: 'label', pattern: nameOf(text.slice(1)) };
  if (UNSUPPORTED.test(lower)) throw err(`"${text}" is for shared projects, which aren't supported`);

  const field = /^(date|due|deadline|created)\s*(before|after)?\s*:\s*(.*)$/.exec(lower);
  if (field) {
    const value = text.slice(text.indexOf(':') + 1).trim();
    const f = field[1] as DateField;
    const op = (field[2] ?? 'on') as 'on' | 'before' | 'after';
    if (!value) throw err(`"${field[1]}:" needs a date`);
    const range = rangeOf(value.toLowerCase(), ctx);
    if (range && op === 'on' && (f === 'date' || f === 'due')) return range;
    const d = parseDate(value, ctx);
    if (!d || 'clear' in d) throw err(`Can't understand the date "${value}"`);
    // Creation dates are in the past: "created: dec 1" means the last Dec 1, not the next one.
    const today = resolveContext(ctx).today;
    if (f === 'created' && compareDates(d.date, today) > 0 && !/\d{4}/.test(value)) {
      d.date = addMonths(d.date, -12);
    }
    return { kind: 'date', field: f, op, value: d };
  }

  const range = rangeOf(lower, ctx);
  if (range) return range;
  const d = parseDate(text, ctx);
  if (d && !('clear' in d)) return { kind: 'date', field: 'date', op: 'on', value: d };
  throw err(`Unknown filter "${text}"`);

  function nameOf(name: string): RegExp {
    if (!name.trim()) throw err('A name is missing');
    return wildcard(name);
  }
}

/** "3 days" / "next 3 days" (today … +2) and "-3 days" (the 3 days before today). */
function rangeOf(lower: string, ctx: DateContext): FilterTerm | null {
  const today = resolveContext(ctx).today;
  const ahead = /^(?:next )?(\d{1,3}) days?$/.exec(lower);
  if (ahead) return { kind: 'dateRange', from: today, to: addDays(today, Number(ahead[1]) - 1) };
  const back = /^-(\d{1,3}) days?$/.exec(lower);
  if (back) return { kind: 'dateRange', from: addDays(today, -Number(back[1])), to: addDays(today, -1) };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Evaluation

export interface FilterableTask {
  id: Id;
  content: string;
  description: string;
  projectId: Id;
  sectionId: Id | null;
  parentId: Id | null;
  priority: Priority;
  labels: string[];
  due: Due | null;
  deadline: Deadline | null;
  createdAt: string;
}

export interface FilterLookup {
  projects: Map<Id, { name: string; parentId: Id | null }>;
  sections: Map<Id, { name: string }>;
}

/** A due in the user's wall time (fixed-zone dues are converted). */
function dueLocal(due: Due, tz: string): LocalDateTime | null {
  const p = parseDueDate(due.date);
  if (!p) return null;
  return p.utc ? instantToLocal(Date.parse(due.date), tz) : p.local;
}

function compareTo(value: LocalDateTime, op: 'on' | 'before' | 'after', target: LocalDateTime): boolean {
  if (op === 'on') return compareDates(value.date, target.date) === 0;
  if (!target.time) {
    const c = compareDates(value.date, target.date);
    return op === 'before' ? c < 0 : c > 0;
  }
  // Against a time, an all-day value counts as the end of its day.
  const v = value.time ? localMinutes(value) : localMinutes({ date: value.date, time: null }) + 1439;
  const t = localMinutes(target);
  return op === 'before' ? v < t : v > t;
}

export function matchesFilter(
  node: FilterNode,
  task: FilterableTask,
  lookup: FilterLookup,
  compiled: Pick<CompiledFilter, 'now' | 'timezone'>,
): boolean {
  switch (node.type) {
    case 'or':
      return (
        matchesFilter(node.left, task, lookup, compiled) || matchesFilter(node.right, task, lookup, compiled)
      );
    case 'and':
      return (
        matchesFilter(node.left, task, lookup, compiled) && matchesFilter(node.right, task, lookup, compiled)
      );
    case 'not':
      return !matchesFilter(node.operand, task, lookup, compiled);
    case 'term':
      return matchesTerm(node.term, task, lookup, compiled);
  }
}

function matchesTerm(
  term: FilterTerm,
  task: FilterableTask,
  lookup: FilterLookup,
  { now, timezone }: Pick<CompiledFilter, 'now' | 'timezone'>,
): boolean {
  const due = task.due ? dueLocal(task.due, timezone) : null;
  switch (term.kind) {
    case 'all':
      return true;
    case 'overdue':
      if (!due) return false;
      return due.time ? localMinutes(due) < localMinutes(now) : compareDates(due.date, now.date) < 0;
    case 'noDate':
      return !task.due;
    case 'noTime':
      return due !== null && due.time === null;
    case 'noDeadline':
      return !task.deadline;
    case 'recurring':
      return task.due?.isRecurring === true;
    case 'subtask':
      return task.parentId !== null;
    case 'noLabels':
      return task.labels.length === 0;
    case 'uncompletable':
      return isUncompletable(task.content);
    case 'priority':
      return task.priority === term.priority;
    case 'search':
      return `${task.content}\n${task.description}`.toLowerCase().includes(term.text);
    case 'project': {
      for (let id: Id | null = task.projectId, depth = 0; id && depth < 10; depth++) {
        const p = lookup.projects.get(id);
        if (!p) return false;
        if (term.pattern.test(p.name)) return true;
        if (!term.withChildren) return false;
        id = p.parentId;
      }
      return false;
    }
    case 'section': {
      const s = task.sectionId ? lookup.sections.get(task.sectionId) : undefined;
      return s !== undefined && term.pattern.test(s.name);
    }
    case 'label':
      return task.labels.some((l) => term.pattern.test(l));
    case 'dateRange':
      return due !== null && compareDates(due.date, term.from) >= 0 && compareDates(due.date, term.to) <= 0;
    case 'date': {
      let value: LocalDateTime | null;
      if (term.field === 'created') value = instantToLocal(task.createdAt, timezone);
      else if (term.field === 'deadline') value = deadlineLocal(task.deadline);
      else if (term.field === 'due') value = due ?? deadlineLocal(task.deadline);
      else value = due;
      return value !== null && compareTo(value, term.op, term.value);
    }
  }
}

function deadlineLocal(deadline: Deadline | null): LocalDateTime | null {
  const p = deadline ? parseDueDate(deadline.date) : null;
  return p ? { date: p.local.date, time: null } : null;
}

/** Runs a compiled filter: one list of matching tasks per comma-separated group. */
export function runFilter<T extends FilterableTask>(
  compiled: CompiledFilter,
  tasks: T[],
  lookup: FilterLookup,
): { query: string; tasks: T[] }[] {
  return compiled.groups.map((g) => ({
    query: g.query,
    tasks: tasks.filter((t) => matchesFilter(g.node, t, lookup, compiled)),
  }));
}
