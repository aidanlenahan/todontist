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
  const snapshot = (takenAt: string, data: Record<string, unknown>) =>
    a.db
      .prepare('INSERT INTO imported_stats (owner_id, source, taken_at, data) VALUES (?, ?, ?, ?)')
      .run(a.engine.ownerId, 'todoist', takenAt, JSON.stringify(data));
  run('settings_update', { timezone: 'America/New_York', dailyGoal: 2, weeklyGoal: 3, daysOff: [6, 7] });
  const get = async (url: string) => {
    const r = await a.request(`/api/v1${url}`);
    return { status: r.status, body: loose(await r.json()) };
  };
  return { run, add, at, stats, snapshot, get };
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

  it('starts from karma carried over from another app, counting only what comes after', async () => {
    const { run, add, at, stats, snapshot } = setup('2026-12-05T15:00:00Z');
    run('task_complete', { id: add('before the move') }); // already in the other app's number
    snapshot('2026-12-06T12:00:00Z', {
      karma: 10_587,
      karmaHistory: [{ date: '2026-12-05', points: 10_541 }],
      completedCount: 723,
    });
    at('2026-12-07T15:00:00Z');
    run('task_complete', { id: add('after') }); // +1 add, +2 done
    const p = await stats();
    expect(p.karma!.points).toBe(10_590);
    expect(p.karma!.carriedOver).toEqual({ source: 'todoist', points: 10_587, date: '2026-12-06' });
    expect(p.karma!.level.name).toBe('Expert');
    expect(p.karma!.trend.slice(-3)).toEqual([
      { date: '2026-12-05', points: 10_541, change: 0 },
      { date: '2026-12-06', points: 10_587, change: 46 },
      { date: '2026-12-07', points: 10_590, change: 3 },
    ]);
    expect(p.karma!.trend[0]).toMatchObject({ points: 10_541, change: 0 }); // flat before the history starts
    expect(p.imported[0]).toMatchObject({ source: 'todoist', completedCount: 723 });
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

  it('karma page: series since the carry-over, totals by reason, recent days', async () => {
    const { run, add, at, snapshot, get } = setup('2026-12-07T15:00:00Z');
    snapshot('2026-12-06T12:00:00Z', { karma: 500, karmaHistory: [{ date: '2026-12-05', points: 490 }] });
    run('task_complete', { id: add('a', { due: { date: '2026-12-07', string: 'today' } }) });
    run('task_complete', { id: add('b') }); // daily goal (2) reached: +5
    at('2026-12-08T15:00:00Z');
    const { body: k } = await get('/karma');
    // +2 adds, +4 done, +1 on time, +5 daily goal
    expect(k.points).toBe(512);
    expect(k.series.map((x: { points: number }) => x.points)).toEqual([490, 500, 512, 512]);
    expect(k.totals.allTime).toMatchObject({ added: 2, completed: 4, onTime: 1, dailyGoal: 5, overdue: 0 });
    expect(k.recent).toEqual([
      { date: '2026-12-07', change: 12, byReason: { added: 2, completed: 4, onTime: 1, dailyGoal: 5 } },
    ]);
    expect(k.levels.length).toBeGreaterThan(3);
  });

  it('reports: completions by day, project, label, priority, weekday and hour, in the person’s zone', async () => {
    const { run, add, at, get } = setup('2026-12-07T15:00:00Z'); // 10:00 in New York, a Monday
    run('label_add', { name: 'calls' });
    run('task_complete', {
      id: add('a', { priority: 1, labels: ['calls'], due: { date: '2026-12-08', string: 'tomorrow' } }),
    });
    at('2026-12-09T03:30:00Z'); // still Dec 8, 22:30 in New York
    run('task_complete', { id: add('b', { due: { date: '2026-12-07', string: 'dec 7' } }) });
    const { body: r } = await get('/reports?from=2026-12-07&to=2026-12-08');
    expect(r).toMatchObject({ completed: 2, added: 2, activeDays: 2, onTime: { withDate: 2, byDate: 1 } });
    expect(r.perDay).toEqual([
      { date: '2026-12-07', completed: 1, added: 1 },
      { date: '2026-12-08', completed: 1, added: 1 },
    ]);
    expect(r.byLabel).toEqual([{ label: 'calls', total: 1 }]);
    expect(r.byPriority).toEqual({ '1': 1, '2': 0, '3': 0, '4': 1 });
    expect(r.byWeekday.slice(0, 2)).toEqual([1, 1]);
    expect(r.byHour[10]).toBe(1);
    expect(r.byHour[22]).toBe(1);
    expect(r.byProject).toHaveLength(1);
    expect((await get('/reports?from=2026-12-08&to=2026-12-07')).status).toBe(400);
  });
});
