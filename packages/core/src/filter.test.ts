import { describe, expect, it } from 'vitest';
import type { DateContext } from './dates/context.js';
import {
  compileFilter,
  FilterSyntaxError,
  renameInFilter,
  runFilter,
  type FilterableTask,
  type FilterLookup,
} from './filter.js';

// Wednesday 2026-12-09, 10:30 in New York
const ctx: DateContext = { now: '2026-12-09T15:30:00Z', timezone: 'America/New_York' };

const lookup: FilterLookup = {
  projects: new Map([
    ['inbox', { name: 'Inbox', parentId: null }],
    ['work', { name: 'Work', parentId: null }],
    ['client', { name: 'Client A', parentId: 'work' }],
    ['home', { name: 'Home', parentId: null }],
  ]),
  sections: new Map([['meet', { name: 'Meetings' }]]),
};

const base: FilterableTask = {
  id: '',
  content: '',
  description: '',
  projectId: 'inbox',
  sectionId: null,
  parentId: null,
  priority: 4,
  labels: [],
  due: null,
  deadline: null,
  createdAt: '2026-12-05T15:00:00Z',
};
const due = (date: string, string = date, isRecurring = false) => ({
  date,
  string,
  isRecurring,
  timezone: null,
  lang: 'en',
});

const TASKS: FilterableTask[] = [
  {
    ...base,
    id: 't1',
    content: 'Write report',
    projectId: 'work',
    due: due('2026-12-09'),
    priority: 1,
    labels: ['deep work'],
  },
  {
    ...base,
    id: 't2',
    content: 'Call client',
    projectId: 'client',
    due: due('2026-12-08'),
    priority: 2,
    labels: ['phone'],
  },
  { ...base, id: 't3', content: 'Groceries', projectId: 'home' },
  {
    ...base,
    id: 't4',
    content: 'Standup',
    projectId: 'work',
    sectionId: 'meet',
    due: due('2026-12-09T09:00:00', 'every weekday at 9am', true),
    priority: 3,
  },
  {
    ...base,
    id: 't5',
    content: 'Proofread report',
    projectId: 'work',
    parentId: 't1',
    due: due('2026-12-10T15:00:00'),
    labels: ['errand'],
  },
  {
    ...base,
    id: 't6',
    content: '* Flight',
    projectId: 'home',
    due: due('2026-12-15'),
    deadline: { date: '2026-12-20' },
  },
  {
    ...base,
    id: 't7',
    content: 'Taxes',
    deadline: { date: '2026-12-11' },
    createdAt: '2026-12-01T15:00:00Z',
  },
  {
    ...base,
    id: 't8',
    content: 'Read book',
    description: 'The chapter on gardens',
    projectId: 'home',
    due: due('2026-12-12'),
    labels: ['a&b', 'x*'],
  },
  { ...base, id: 't9', content: 'Fixed zone call', due: { ...due('2026-12-09T14:00:00Z'), timezone: 'UTC' } },
];

function ids(query: string): string[][] {
  return runFilter(compileFilter(query, ctx), TASKS, lookup).map((g) => g.tasks.map((t) => t.id));
}
const one = (query: string) => ids(query)[0];

const CASES: [string, string[]][] = [
  ['today', ['t1', 't4', 't9']],
  ['Today', ['t1', 't4', 't9']],
  ['tomorrow', ['t5']],
  ['yesterday', ['t2']],
  ['overdue', ['t2', 't4', 't9']],
  ['od', ['t2', 't4', 't9']],
  ['today | overdue', ['t1', 't2', 't4', 't9']],
  ['no date', ['t3', 't7']],
  ['!no date', ['t1', 't2', 't4', 't5', 't6', 't8', 't9']],
  ['no time', ['t1', 't2', 't6', 't8']],
  ['no deadline', ['t1', 't2', 't3', 't4', 't5', 't8', 't9']],
  ['recurring', ['t4']],
  ['subtask', ['t5']],
  ['no labels', ['t3', 't4', 't6', 't7', 't9']],
  ['uncompletable', ['t6']],
  ['p1', ['t1']],
  ['P2', ['t2']],
  ['no priority', ['t3', 't5', 't6', 't7', 't8', 't9']],
  ['view all', TASKS.map((t) => t.id)],
  ['search: report', ['t1', 't5']],
  ['search: GARDENS', ['t8']],
  ['#Work', ['t1', 't4', 't5']],
  ['#work', ['t1', 't4', 't5']],
  ['##Work', ['t1', 't2', 't4', 't5']],
  ['#Client A', ['t2']],
  ['#client*', ['t2']],
  ['#*a', ['t2']],
  ['#Nope', []],
  ['/Meetings', ['t4']],
  ['/meet*', ['t4']],
  ['/*', ['t4']],
  ['!/*', ['t1', 't2', 't3', 't5', 't6', 't7', 't8', 't9']],
  ['%phone', ['t2']],
  ['@phone', ['t2']],
  ['%*work', ['t1']],
  ['%deep work', ['t1']],
  ['%*', ['t1', 't2', 't5', 't8']],
  ['%a\\&b', ['t8']],
  ['%x\\*', ['t8']],
  ['%x\\*y', []],
  ['#Work & p1', ['t1']],
  ['(today | overdue) & #Work', ['t1', 't4']],
  ['#Work & !subtask', ['t1', 't4']],
  ['##Work & !#Work', ['t2']],
  ['!(p1 | p2) & !no date', ['t4', 't5', 't6', 't8', 't9']],
  ['p1 | p2 & #Client A', ['t1', 't2']],
  ['date: tomorrow', ['t5']],
  ['date: dec 15', ['t6']],
  ['sat', ['t8']],
  ['dec 12', ['t8']],
  ['date before: today', ['t2']],
  ['date after: dec 12', ['t6']],
  ['date before: +4 hours', ['t2', 't4', 't9']],
  ['date after: +4 hours', ['t1', 't5', 't6', 't8']],
  ['deadline before: dec 15', ['t7']],
  ['deadline: dec 20', ['t6']],
  ['due: dec 11', ['t7']],
  ['due before: dec 13', ['t1', 't2', 't4', 't5', 't7', 't8', 't9']],
  ['created: 2026-12-01', ['t7']],
  ['created before: 2026-12-03', ['t7']],
  ['created: dec 1', ['t7']],
  ['created after: dec 2', ['t1', 't2', 't3', 't4', 't5', 't6', 't8', 't9']],
  ['3 days', ['t1', 't4', 't5', 't9']],
  ['next 7 days', ['t1', 't4', 't5', 't6', 't8', 't9']],
  ['-3 days', ['t2']],
  ['date: next 3 days', ['t1', 't4', 't5', 't9']],
];

describe('filters', () => {
  it.each(CASES)('%s', (query, expected) => {
    expect(one(query)).toEqual(expected);
  });

  it('splits comma-separated queries into separate lists', () => {
    const groups = runFilter(compileFilter('today, overdue & #Work', ctx), TASKS, lookup);
    expect(groups.map((g) => g.query)).toEqual(['today', 'overdue & #Work']);
    expect(groups.map((g) => g.tasks.map((t) => t.id))).toEqual([['t1', 't4', 't9'], ['t4']]);
  });
});

describe('filter errors', () => {
  const error = (query: string) => {
    try {
      compileFilter(query, ctx);
    } catch (e) {
      if (e instanceof FilterSyntaxError) return [e.message, e.position, e.length];
      throw e;
    }
    return null;
  };
  it('reports friendly messages with positions', () => {
    expect(error('')).toEqual(['The query is empty', 0, 1]);
    expect(error('(today')).toEqual(['Missing ")"', 0, 1]);
    expect(error('today &')).toEqual(['The query ends too early', 7, 1]);
    expect(error('banana')).toEqual(['Unknown filter "banana"', 0, 6]);
    expect(error('today | banana split')).toEqual(['Unknown filter "banana split"', 8, 12]);
    expect(error('today )')).toEqual(['Unexpected ")"', 6, 1]);
    expect(error('date: blah')?.[0]).toBe('Can\'t understand the date "blah"');
    expect(error('assigned to: me')?.[0]).toMatch(/shared projects/);
    expect(error('search:')?.[0]).toMatch(/needs some words/);
    expect(error('#')?.[0]).toBe('A name is missing');
    expect(error('today\\')?.[0]).toMatch(/escape/);
  });
});

describe('renameInFilter', () => {
  it.each([
    ['#Work & p1', 'project', 'Work', 'Office', '#Office & p1'],
    ['##work | today', 'project', 'Work', 'Office', '##Office | today'],
    ['#Wo* & p1', 'project', 'Work', 'Office', '#Wo* & p1'],
    ['#Workshop', 'project', 'Work', 'Office', '#Workshop'],
    ['(#Work, #Home) & !%waiting', 'label', 'waiting', 'blocked', '(#Work, #Home) & !%blocked'],
    ['@waiting | %waiting', 'label', 'waiting', 'later', '@later | %later'],
    ['/Routines & #Home', 'section', 'Routines', 'Habits', '/Habits & #Home'],
    ['#Home', 'project', 'Home', 'R&D (lab)', '#R\\&D \\(lab\\)'],
    ['#My Projects & p2', 'project', 'My Projects', 'Side', '#Side & p2'],
    ['%home & (', 'label', 'home', 'house', '%house & ('],
    ['#Home \\', 'project', 'Home', 'House', '#Home \\'],
  ] as const)('%s', (query, kind, from, to, expected) => {
    expect(renameInFilter(query, kind, from, to)).toBe(expected);
  });

  it('still parses and matches after a rename with special characters', () => {
    const q = renameInFilter('#Home', 'project', 'Home', 'R&D (lab)');
    expect(() => compileFilter(q, ctx)).not.toThrow();
  });
});
