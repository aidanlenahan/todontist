import { describe, expect, it } from 'vitest';
import { getProjection, INDENT_PX, type FlatItem } from './dnd.js';
import { parseRoute, routePath, type Route } from './router.js';
import { formatTheme, parseTheme } from './theme.js';

describe('routes', () => {
  const cases: [string, string, Route][] = [
    ['/', '', { name: 'home' }],
    ['/app', '', { name: 'home' }],
    ['/app/', '', { name: 'home' }],
    ['/app/today', '', { name: 'today' }],
    ['/app/inbox', '', { name: 'inbox' }],
    ['/app/upcoming', '?date=2026-12-24', { name: 'upcoming', date: '2026-12-24' }],
    ['/app/project/01ABC', '', { name: 'project', id: '01ABC' }],
    ['/app/task/01XYZ', '', { name: 'task', id: '01XYZ' }],
    ['/app/label/to%20read', '', { name: 'label', label: 'to read' }],
    ['/app/filter/f1', '', { name: 'filter', id: 'f1' }],
    ['/app/search', '?q=milk', { name: 'search', q: 'milk' }],
    ['/app/nope', '', { name: 'not-found' }],
    ['/other', '', { name: 'not-found' }],
  ];
  it.each(cases)('parses %s%s', (path, search, route) => {
    expect(parseRoute(path, search)).toEqual(route);
  });
  it('round-trips paths', () => {
    for (const [, , route] of cases) {
      if (route.name === 'not-found' || route.name === 'home') continue;
      const p = routePath(route);
      const [path, search = ''] = p.split('?');
      expect(parseRoute(path!, search ? `?${search}` : '')).toEqual(route);
    }
  });
});

describe('theme setting', () => {
  it('reads old and new formats', () => {
    expect(parseTheme('system')).toEqual({ mode: 'auto', accent: 'teal' });
    expect(parseTheme('dark:rose')).toEqual({ mode: 'dark', accent: 'rose' });
    expect(parseTheme('light:nonsense')).toEqual({ mode: 'light', accent: 'teal' });
    expect(formatTheme({ mode: 'auto', accent: 'blue' })).toBe('system:blue');
  });
});

describe('tree drag projection', () => {
  const item = (id: string, depth: number, parentId: string | null): FlatItem => ({
    id,
    kind: 'item',
    depth,
    parentId,
  });
  const header = (group: string): FlatItem => ({
    id: `h:${group}`,
    kind: 'header',
    depth: 0,
    parentId: null,
    group,
  });
  const opts = { maxDepth: 4, nesting: true };
  // a
  //   a1
  // b
  // [section s]
  // c
  const items = [item('a', 0, null), item('a1', 1, 'a'), item('b', 0, null), header('s'), item('c', 0, null)];

  it('reorders among roots', () => {
    const p = getProjection(items, 'b', 'a', 0, opts)!;
    expect(p).toMatchObject({ depth: 0, parentId: null, group: null, beforeId: null, afterId: 'a' });
  });

  it('nests under the item above when dragged right', () => {
    const p = getProjection(items, 'b', 'b', INDENT_PX, opts)!;
    expect(p).toMatchObject({ depth: 1, parentId: 'a', beforeId: 'a1', afterId: null });
  });

  it('cannot nest deeper than one level below the item above', () => {
    const p = getProjection(items, 'b', 'b', INDENT_PX * 5, opts)!;
    expect(p.depth).toBe(2);
    expect(p.parentId).toBe('a1');
  });

  it('respects the depth limit with the moved sub-tree', () => {
    const p = getProjection(items, 'b', 'b', INDENT_PX * 5, { ...opts, maxDepth: 2, subtreeHeight: 1 })!;
    expect(p.depth).toBe(1);
  });

  it('moves into a section when dropped below its header', () => {
    const p = getProjection(items, 'b', 'c', 0, opts)!;
    expect(p).toMatchObject({ depth: 0, parentId: null, group: 's', beforeId: 'c', afterId: null });
  });

  it('never nests right below a header', () => {
    const p = getProjection(items, 'b', 'h:s', INDENT_PX * 2, opts)!;
    expect(p.depth).toBe(0);
    expect(p.group).toBe('s');
  });

  it('ignores horizontal movement in flat lists', () => {
    const p = getProjection(items, 'b', 'b', INDENT_PX * 2, { maxDepth: 4, nesting: false })!;
    expect(p.depth).toBe(0);
  });
});
