import { describe, expect, it } from 'vitest';
import { getProjection, INDENT_PX, type FlatItem } from './dnd.js';
import { parseRoute, routePath, type Route } from './router.js';
import { formatTheme, parseTheme } from './theme.js';
import { dueChip, longDate, relativeDay, shortDate } from './format.js';
import { parseTextSize } from './text-size.js';
import { isOutside } from './ui/dialog.js';
import { keyboardInset } from './viewport.js';
import { DEFAULT_SETTINGS } from '@todontist/sync';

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
    ['/app/profile', '', { name: 'profile' }],
    ['/app/profile/stats', '', { name: 'stats' }],
    ['/app/profile/karma', '', { name: 'karma' }],
    ['/app/profile/nope', '', { name: 'not-found' }],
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

describe('keyboard inset', () => {
  const page = 800;
  it('is what the keyboard covers at the bottom', () => {
    expect(keyboardInset({ page, height: 500, top: 0, scale: 1 })).toBe(300);
    // iOS slid the page up by 100: that much less is covered.
    expect(keyboardInset({ page, height: 500, top: 100, scale: 1 })).toBe(200);
  });
  it('ignores browser bars and zooming', () => {
    expect(keyboardInset({ page, height: 750, top: 0, scale: 1 })).toBe(0);
    expect(keyboardInset({ page, height: 400, top: 0, scale: 2 })).toBe(0);
    expect(keyboardInset({ page, height: 820, top: 0, scale: 1 })).toBe(0);
  });
});

describe('dialog backdrop', () => {
  const box = { left: 10, right: 110, top: 20, bottom: 220 };
  it('counts only presses outside the box, not on its padding', () => {
    expect(isOutside(box, 12, 22)).toBe(false);
    expect(isOutside(box, 110, 220)).toBe(false);
    expect(isOutside(box, 5, 100)).toBe(true);
    expect(isOutside(box, 50, 221)).toBe(true);
  });
});

describe('text size', () => {
  it('falls back to the default', () => {
    expect(parseTextSize('large')).toBe('large');
    expect(parseTextSize('huge')).toBe('default');
    expect(parseTextSize(null)).toBe('default');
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

describe('date labels', () => {
  const today = { y: 2026, m: 12, d: 7 };
  it('follows the date format', () => {
    expect(shortDate({ y: 2026, m: 12, d: 20 }, 'MDY', 2026)).toBe('Dec 20');
    expect(shortDate({ y: 2026, m: 12, d: 20 }, 'DMY', 2026)).toBe('20 Dec');
    expect(shortDate({ y: 2027, m: 1, d: 4 }, 'DMY', 2026)).toBe('4 Jan 2027');
    expect(shortDate({ y: 2027, m: 1, d: 4 }, 'YMD', 2026)).toBe('2027 Jan 4');
    expect(longDate({ y: 2026, m: 12, d: 11 }, 'MDY', 2026)).toBe('Fri, Dec 11');
  });
  it('uses relative words near today', () => {
    expect(relativeDay({ y: 2026, m: 12, d: 6 }, today)).toBe('Yesterday');
    expect(relativeDay({ y: 2026, m: 12, d: 8 }, today)).toBe('Tomorrow');
    expect(relativeDay({ y: 2026, m: 12, d: 11 }, today)).toBe('Friday');
    expect(relativeDay({ y: 2026, m: 12, d: 20 }, today, 'DMY')).toBe('20 Dec');
  });
  it('says how overdue a task is', () => {
    const settings = { ...DEFAULT_SETTINGS, timezone: 'America/New_York' };
    const chip = dueChip(
      { date: '2026-12-04', timezone: null, string: 'dec 4', lang: 'en', isRecurring: false },
      settings,
      new Date('2026-12-07T15:00:00Z'),
    );
    expect(chip?.tone).toBe('overdue');
    expect(chip?.title).toContain('overdue by 3 days');
  });
});
