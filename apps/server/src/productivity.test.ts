import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { addDays, weekStart, type Productivity } from './productivity.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function setup(start: string) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-prod-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  let now = Date.parse(start);
  const a = createApp(config, {
    db: openDatabase(':memory:'),
    clock: () => now,
    engine: { clock: () => new Date(now) },
  });
  let n = 0;
  const run = (type: string, args: Record<string, unknown>, tempId?: string) =>
    loose(a.engine.sync({ commands: [{ type, args, tempId, uuid: `u${n++}` }] }));
  const add = (content: string, extra: Record<string, unknown> = {}) =>
    run('task_add', { content, ...extra }, 't').tempIdMapping.t as string;
  const at = (iso: string) => {
    now = Date.parse(iso);
  };
  const stats = async () => (await (await a.request('/api/v1/productivity')).json()) as Productivity;
  run('settings_update', { timezone: 'America/New_York', dailyGoal: 2, weeklyGoal: 3, daysOff: [6, 7] });
  return { run, add, at, stats };
}

describe('productivity', () => {
  it('does date math in days', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekStart('2026-12-09', 1)).toBe('2026-12-07'); // Wed → Mon
    expect(weekStart('2026-12-09', 7)).toBe('2026-12-06'); // → Sun
  });

  it('counts completions per day and week in the person’s time zone, by project', async () => {
    const { run, add, at, stats } = setup('2026-12-07T15:00:00Z'); // Mon 10:00 New York
    const work = run('project_add', { name: 'Work' }, 'p').tempIdMapping.p as string;
    const a = add('a', { projectId: work });
    const b = add('b');
    run('task_complete', { id: a });
    // Tue 23:30 New York = Wed 04:30 UTC: still Tuesday for the person.
    at('2026-12-09T04:30:00Z');
    run('task_complete', { id: b });
    at('2026-12-09T15:00:00Z'); // Wed
    const s = await stats();
    expect(s.today).toMatchObject({ date: '2026-12-09', count: 0, goal: 2, reached: false, dayOff: false });
    expect(s.days.map((d) => d.total)).toEqual([0, 0, 0, 0, 1, 1, 0]);
    expect(s.days[4]!.byProject[work]).toBe(1);
    expect(s.week).toMatchObject({ start: '2026-12-07', count: 2, goal: 3, reached: false });
    expect(s.weeks.map((w) => w.start)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
    expect(s.totalCompleted).toBe(2);
  });

  it('gives karma for adding, finishing on time and goals, and takes it for long-overdue tasks', async () => {
    const { run, add, at, stats } = setup('2026-12-07T15:00:00Z');
    const ids = [add('a', { due: { date: '2026-12-07', string: 'today' } }), add('b'), add('c')];
    for (const id of ids) run('task_complete', { id });
    // 3 adds (+3), 3 completions (+6), one on time (+1), daily goal (+5), weekly goal (+20)
    let k = (await stats()).karma!;
    expect(k.points).toBe(35);
    expect(k.trend.at(-1)).toEqual({ date: '2026-12-07', points: 35, change: 35 });
    expect(k.level.name).toBe('Getting started');
    // A task due Dec 2 still open: 5 days late on Dec 7 → −2 (and +1 for adding it).
    add('late', { due: { date: '2026-12-02', string: 'dec 2' } });
    k = (await stats()).karma!;
    expect(k.points).toBe(34);
    at('2026-12-08T15:00:00Z');
    expect((await stats()).karma!.trend.at(-1)).toMatchObject({ date: '2026-12-08', points: 34, change: 0 });
  });

  it('never goes below zero', async () => {
    const { add, stats } = setup('2026-12-07T15:00:00Z');
    add('late', { due: { date: '2026-11-01', string: 'nov 1' } });
    expect((await stats()).karma!.points).toBe(1);
  });

  it('un-counts an undone completion', async () => {
    const { run, add, stats } = setup('2026-12-07T15:00:00Z');
    const id = add('a');
    run('task_complete', { id });
    expect((await stats()).today.count).toBe(1);
    run('task_uncomplete', { id });
    expect((await stats()).today.count).toBe(0);
  });

  it('leaves karma out when it is turned off, and marks days off', async () => {
    const { run, stats } = setup('2026-12-12T15:00:00Z'); // Saturday
    run('settings_update', { karmaEnabled: false });
    const s = await stats();
    expect(s.karma).toBeNull();
    expect(s.today.dayOff).toBe(true);
  });
});
