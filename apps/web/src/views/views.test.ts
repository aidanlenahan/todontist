import { describe, expect, it } from 'vitest';
import type { Label, Project, Task } from '@todontist/core';
import { DEFAULT_SETTINGS } from '@todontist/sync';
import {
  boardProjection,
  cardId,
  comparator,
  groupTasks,
  sectionBuckets,
  sortTasks,
  sortTree,
  type ArrangeCtx,
  type Bucket,
} from './arrange.js';
import { calendarItems, layoutLanes, visibleDays, type CalItem } from './calmath.js';
import { DEFAULTS, isCustomized, normalizeOptions } from './options.js';

let n = 0;
function task(p: Partial<Task> = {}): Task {
  n++;
  return {
    id: p.id ?? `t${n}`,
    ownerId: 'u',
    createdAt: `2026-12-0${(n % 9) + 1}T00:00:00Z`,
    updatedAt: '2026-12-01T00:00:00Z',
    deletedAt: null,
    content: `Task ${n}`,
    description: '',
    projectId: 'p1',
    sectionId: null,
    parentId: null,
    orderKey: `a${String(n).padStart(3, '0')}`,
    dayOrderKey: null,
    priority: 4,
    labels: [],
    due: null,
    deadline: null,
    duration: null,
    isCollapsed: false,
    checked: false,
    completedAt: null,
    ...p,
  };
}
const due = (date: string, isRecurring = false, string = date) => ({
  date,
  timezone: null,
  string,
  lang: 'en',
  isRecurring,
});

const project = (id: string, name: string, extra: Partial<Project> = {}) =>
  ({ id, name, color: 'blue', isInbox: false, ...extra }) as Project;
const ctx: ArrangeCtx = {
  timezone: 'UTC',
  dateFormat: 'MDY',
  today: { y: 2026, m: 12, d: 7 },
  projects: {
    p1: project('p1', 'Home'),
    p2: project('p2', 'Work'),
    inbox: project('inbox', 'Inbox', { isInbox: true }),
  },
  projectOrder: ['inbox', 'p2', 'p1'],
  labels: [
    { id: 'l1', name: 'errand', color: 'red' } as Label,
    { id: 'l2', name: 'calls', color: 'blue' } as Label,
  ],
};

describe('display options', () => {
  it('falls back to defaults and drops what the view does not offer', () => {
    expect(normalizeOptions(undefined, 'today')).toEqual(DEFAULTS);
    const o = normalizeOptions(
      { layout: 'board', groupBy: 'date', sortBy: 'bogus', showCompleted: 'yes' },
      'today',
    );
    expect(o.layout).toBe('board');
    expect(o.groupBy).toBe('default'); // Today has no "date" grouping
    expect(o.sortBy).toBe('manual');
    expect(o.showCompleted).toBe(false);
    expect(normalizeOptions({ groupBy: 'date' }, 'project').groupBy).toBe('date');
  });
  it('knows when a view is customized', () => {
    expect(isCustomized(DEFAULTS)).toBe(false);
    expect(isCustomized({ ...DEFAULTS, calRange: 'month' })).toBe(false);
    expect(isCustomized({ ...DEFAULTS, sortBy: 'name' })).toBe(true);
  });
});

describe('grouping', () => {
  it('groups by date: overdue, each day, no date', () => {
    const a = task({ due: due('2026-12-05') });
    const b = task({ due: due('2026-12-09T10:00:00') });
    const c = task({ due: due('2026-12-07') });
    const d = task();
    const g = groupTasks([a, b, c, d], 'date', ctx);
    expect(g.map((x) => [x.key, x.tasks.map((t) => t.id)])).toEqual([
      ['overdue', [a.id]],
      ['2026-12-07', [c.id]],
      ['2026-12-09', [b.id]],
      ['none', [d.id]],
    ]);
    expect(g[0]!.drop).toBeNull();
    expect(g[1]!.drop).toEqual({ kind: 'date', date: '2026-12-07' });
    expect(g[1]!.title).toContain('Today');
    expect(g[3]!.drop).toEqual({ kind: 'date', date: null });
  });

  it('groups by priority, keeping all four as drop targets', () => {
    const g = groupTasks([task({ priority: 1 }), task({ priority: 4 })], 'priority', ctx);
    expect(g.map((x) => x.tasks.length)).toEqual([1, 0, 0, 1]);
    expect(g[1]!.drop).toEqual({ kind: 'priority', priority: 2 });
  });

  it('groups by label (a task can be in several) and adds unknown labels and "No label"', () => {
    const a = task({ labels: ['Errand', 'calls'] });
    const b = task({ labels: ['adhoc'] });
    const c = task();
    const g = groupTasks([a, b, c], 'label', ctx);
    expect(g.map((x) => [x.title, x.tasks.length])).toEqual([
      ['errand', 1],
      ['calls', 1],
      ['adhoc', 1],
      ['No label', 1],
    ]);
    expect(g[0]!.add).toEqual({ label: 'errand' });
  });

  it('groups by project in sidebar order', () => {
    const g = groupTasks(
      [task({ projectId: 'p1' }), task({ projectId: 'inbox' }), task({ projectId: 'p2' })],
      'project',
      ctx,
    );
    expect(g.map((x) => x.title)).toEqual(['Inbox', 'Work', 'Home']);
    expect(g[1]!.drop).toEqual({ kind: 'project', projectId: 'p2' });
  });

  it('makes section columns with "No section" first', () => {
    const s1 = { id: 's1', name: 'Doing' } as never;
    const b = sectionBuckets('p1', [task({ sectionId: 's1' }), task()], [s1]);
    expect(b.map((x) => [x.key, x.tasks.length])).toEqual([
      ['none', 1],
      ['s1', 1],
    ]);
    expect(b[1]!.drop).toEqual({ kind: 'section', projectId: 'p1', sectionId: 's1' });
  });
});

describe('sorting', () => {
  it('sorts by name, numbers naturally, stable on ties', () => {
    const items = [task({ content: 'b10' }), task({ content: 'B2' }), task({ content: 'a' })];
    expect(sortTasks(items, comparator('name', 'asc', 'UTC'), (t) => t).map((t) => t.content)).toEqual([
      'a',
      'B2',
      'b10',
    ]);
    expect(sortTasks(items, comparator('name', 'desc', 'UTC'), (t) => t).map((t) => t.content)).toEqual([
      'b10',
      'B2',
      'a',
    ]);
  });
  it('sorts by date with time, undated last in both directions', () => {
    const a = task({ due: due('2026-12-08T09:00:00') });
    const b = task({ due: due('2026-12-08') });
    const c = task();
    const d = task({ due: due('2026-12-07') });
    const asc = sortTasks([a, b, c, d], comparator('date', 'asc', 'UTC'), (t) => t);
    expect(asc.map((t) => t.id)).toEqual([d.id, a.id, b.id, c.id]);
    const desc = sortTasks([a, b, c, d], comparator('date', 'desc', 'UTC'), (t) => t);
    expect(desc.map((t) => t.id)).toEqual([b.id, a.id, d.id, c.id]);
  });
  it('sorts by priority and keeps manual order for manual', () => {
    const a = task({ priority: 3 });
    const b = task({ priority: 1 });
    expect(sortTasks([a, b], comparator('priority', 'asc', 'UTC'), (t) => t)[0]).toBe(b);
    expect(sortTasks([a, b], comparator('manual', 'asc', 'UTC'), (t) => t)[0]).toBe(a);
  });
  it('sorts trees level by level', () => {
    const p = task({ content: 'z' });
    const k1 = task({ content: 'b', parentId: p.id });
    const k2 = task({ content: 'a', parentId: p.id });
    const q = task({ content: 'y' });
    const tree = sortTree(
      [
        {
          task: p,
          children: [
            { task: k1, children: [] },
            { task: k2, children: [] },
          ],
        },
        { task: q, children: [] },
      ],
      comparator('name', 'asc', 'UTC'),
    );
    expect(tree.map((x) => x.task.content)).toEqual(['y', 'z']);
    expect(tree[1]!.children.map((x) => x.task.content)).toEqual(['a', 'b']);
  });
});

describe('board drops', () => {
  const a = task();
  const b = task();
  const c = task();
  const d = task();
  const cols: Bucket[] = [
    { key: 'x', title: 'X', tasks: [a, b, c], drop: null },
    { key: 'y', title: 'Y', tasks: [d], drop: null },
  ];
  it('lands before the card it is over when coming from another column', () => {
    expect(boardProjection(cols, 'B', cardId('y', d.id), cardId('x', b.id))).toMatchObject({
      group: 'x',
      beforeId: a.id,
      afterId: b.id,
    });
  });
  it('lands after the card when moving down its own column', () => {
    expect(boardProjection(cols, 'B', cardId('x', a.id), cardId('x', b.id))).toMatchObject({
      group: 'x',
      beforeId: b.id,
      afterId: c.id,
    });
    expect(boardProjection(cols, 'B', cardId('x', c.id), cardId('x', a.id))).toMatchObject({
      beforeId: null,
      afterId: a.id,
    });
  });
  it('goes to the end when dropped on the column itself', () => {
    expect(boardProjection(cols, 'B', cardId('x', a.id), 'col:B:y')).toMatchObject({
      group: 'y',
      beforeId: d.id,
      afterId: null,
    });
  });
});

describe('calendar', () => {
  it('lays out weeks from the configured start day', () => {
    const wed = { y: 2026, m: 12, d: 9 };
    expect(visibleDays('week', wed, 1)[0]).toEqual({ y: 2026, m: 12, d: 7 }); // Monday
    expect(visibleDays('week', wed, 7)[0]).toEqual({ y: 2026, m: 12, d: 6 }); // Sunday
    expect(visibleDays('3day', wed, 1).map((d) => d.d)).toEqual([9, 10, 11]);
    const month = visibleDays('month', wed, 1);
    expect(month.length % 7).toBe(0);
    expect(month[0]).toEqual({ y: 2026, m: 11, d: 30 });
    expect(month.at(-1)).toEqual({ y: 2027, m: 1, d: 3 });
  });

  it('lists tasks in range with times, durations and future occurrences', () => {
    const settings = { ...DEFAULT_SETTINGS, timezone: 'UTC' };
    const timed = task({ due: due('2026-12-08T09:30:00'), duration: { amount: 90, unit: 'minute' } });
    const daily = task({ due: due('2026-12-07', true, 'every day') });
    const outside = task({ due: due('2027-01-20') });
    const items = calendarItems(
      [timed, daily, outside],
      settings,
      { y: 2026, m: 12, d: 7 },
      { y: 2026, m: 12, d: 9 },
      true,
      new Date('2026-12-07T08:00:00Z'),
    );
    const t = items.find((i) => i.task === timed)!;
    expect([t.date, t.start, t.duration]).toEqual(['2026-12-08', 570, 90]);
    expect(items.filter((i) => i.task === daily).map((i) => [i.date, i.occurrence])).toEqual([
      ['2026-12-07', false],
      ['2026-12-08', true],
      ['2026-12-09', true],
    ]);
    expect(items.some((i) => i.task === outside)).toBe(false);
    const noOcc = calendarItems(
      [daily],
      settings,
      { y: 2026, m: 12, d: 7 },
      { y: 2026, m: 12, d: 9 },
      false,
      new Date(),
    );
    expect(noOcc).toHaveLength(1);
  });

  it('puts overlapping events side by side', () => {
    const it = (key: string, start: number, duration: number) =>
      ({ key, start, duration, date: 'd', occurrence: false, task: task() }) as CalItem;
    const lanes = layoutLanes([it('a', 540, 60), it('b', 570, 60), it('c', 660, 30), it('d', 545, 10)]);
    // d (9:05–9:15) ends before b (9:30) starts, so they share the second lane.
    expect(lanes.get('a')).toEqual({ lane: 0, lanes: 2 });
    expect(lanes.get('d')).toEqual({ lane: 1, lanes: 2 });
    expect(lanes.get('b')).toEqual({ lane: 1, lanes: 2 });
    expect(lanes.get('c')).toEqual({ lane: 0, lanes: 1 });
  });
});
