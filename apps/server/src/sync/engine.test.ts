import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@todontist/sync';
import { SyncRequestError } from './engine.js';
import { setup } from './test-helpers.js';

describe('sync protocol', () => {
  it('full sync on a fresh database returns the Inbox and default settings', () => {
    const { full } = setup();
    const res = full();
    expect(res.fullSync).toBe(true);
    expect(res.projects).toHaveLength(1);
    expect(res.projects![0]).toMatchObject({ name: 'Inbox', isInbox: true, isArchived: false });
    expect(res.settings).toEqual(DEFAULT_SETTINGS);
    expect(res.tasks).toEqual([]);
    expect(Number(res.syncToken)).toBeGreaterThan(0);
  });

  it('resolves temp ids between commands in one request', () => {
    const { batch, full } = setup();
    const { res, statuses } = batch([
      { type: 'project_add', tempId: 'P', args: { name: 'Work' } },
      { type: 'section_add', tempId: 'S', args: { name: 'Admin', projectId: 'P' } },
      { type: 'task_add', tempId: 'T', args: { content: 'Parent', projectId: 'P', sectionId: 'S' } },
      { type: 'task_add', tempId: 'C', args: { content: 'Child', parentId: 'T' } },
    ]);
    expect(statuses).toEqual(['ok', 'ok', 'ok', 'ok']);
    const m = res.tempIdMapping;
    const tasks = full().tasks!;
    const child = tasks.find((t) => t.id === m.C)!;
    expect(child).toMatchObject({ parentId: m.T, projectId: m.P, sectionId: m.S });
  });

  it('resolves temp ids from an earlier request', () => {
    const { batch } = setup();
    const first = batch([{ type: 'project_add', tempId: 'P1', args: { name: 'Home' } }]);
    const second = batch([{ type: 'task_add', args: { content: 'Water plants', projectId: 'P1' } }]);
    expect(second.statuses).toEqual(['ok']);
    expect(first.res.tempIdMapping.P1).toBeTruthy();
  });

  it('is idempotent: a replayed uuid is skipped but still maps its temp id', () => {
    const { batch, activeTasks } = setup();
    const cmd = { type: 'task_add', uuid: 'same', tempId: 'T', args: { content: 'Once' } };
    const a = batch([cmd]);
    const b = batch([cmd]);
    expect(b.statuses).toEqual(['ok']);
    expect(b.res.tempIdMapping.T).toBe(a.res.tempIdMapping.T);
    expect(activeTasks()).toHaveLength(1);
  });

  it('replaying an entire batch twice leaves the same state', () => {
    const { batch, full } = setup();
    const cmds = [
      { type: 'project_add', uuid: 'a', tempId: 'P', args: { name: 'X' } },
      { type: 'task_add', uuid: 'b', tempId: 'T', args: { content: 'one', projectId: 'P' } },
      { type: 'task_add', uuid: 'c', args: { content: 'two', parentId: 'T' } },
      { type: 'task_complete', uuid: 'd', args: { id: 'T' } },
      { type: 'task_uncomplete', uuid: 'e', args: { id: 'T' } },
    ];
    batch(cmds);
    const once = full();
    batch(cmds);
    const twice = full();
    expect(twice.tasks).toEqual(once.tasks);
    expect(twice.projects).toEqual(once.projects);
    expect(twice.syncToken).toBe(once.syncToken);
  });

  it('runs commands independently: a failure does not undo the others', () => {
    const { batch, activeTasks } = setup();
    const { statuses } = batch([
      { type: 'task_add', args: { content: 'a' } },
      { type: 'task_add', args: { content: '' } },
      { type: 'task_add', args: { content: 'c' } },
    ]);
    expect(statuses[0]).toBe('ok');
    expect(statuses[1]).toMatchObject({
      errorTag: 'INVALID_ARGUMENT_VALUE',
      errorExtra: { argument: 'content' },
    });
    expect(statuses[2]).toBe('ok');
    expect(activeTasks().map((t) => t.content)).toEqual(['a', 'c']);
  });

  it('rejects unknown commands, unknown args and oversized batches', () => {
    const { fail, engine } = setup();
    expect(fail('task_explode', {}).errorTag).toBe('INVALID_COMMAND');
    expect(fail('task_add', { content: 'x', bogus: 1 }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    const many = Array.from({ length: 101 }, (_, i) => ({
      type: 'task_add',
      uuid: `u${i}`,
      args: { content: 'x' },
    }));
    expect(() => engine.sync({ commands: many })).toThrow(SyncRequestError);
    expect(() => engine.sync({ commands: [{ type: 'task_add', args: {} }] })).toThrow(SyncRequestError);
  });

  it('incremental sync returns only what changed, including deletions', () => {
    const { engine, ok } = setup();
    const a = ok('task_add', { content: 'a' });
    const token = engine.sync({}).syncToken;
    expect(engine.sync({ syncToken: token }).tasks).toEqual([]);

    const b = ok('task_add', { content: 'b' });
    ok('task_delete', { id: a });
    const inc = engine.sync({ syncToken: token });
    expect(inc.fullSync).toBe(false);
    expect(inc.tasks!.map((t) => [t.id, t.deletedAt !== null]).sort()).toEqual(
      [
        [a, true],
        [b, false],
      ].sort(),
    );
    expect(inc.projects).toEqual([]);
    expect(inc.settings).toBeUndefined();
  });

  it('treats an unknown or future token as a full sync', () => {
    const { engine } = setup();
    expect(engine.sync({ syncToken: 'garbage' }).fullSync).toBe(true);
    expect(engine.sync({ syncToken: '999999' }).fullSync).toBe(true);
  });

  it('filters resource types', () => {
    const { engine } = setup();
    const res = engine.sync({ resourceTypes: ['projects'] });
    expect(res.projects).toHaveLength(1);
    expect(res.tasks).toBeUndefined();
    expect(() => engine.sync({ resourceTypes: ['nope'] })).toThrow(SyncRequestError);
  });

  it('notifies listeners only when something changed', () => {
    const seqs: number[] = [];
    const { engine } = setup({ onChange: (s) => seqs.push(s) });
    engine.sync({});
    engine.sync({ commands: [{ type: 'task_add', uuid: 'x', args: { content: '' } }] });
    expect(seqs).toEqual([]);
    engine.sync({ commands: [{ type: 'task_add', uuid: 'y', args: { content: 'ok' } }] });
    expect(seqs).toHaveLength(1);
  });

  it('a rejected command writes nothing', () => {
    const { ok, fail, db } = setup();
    const p = ok('project_add', { name: 'P' });
    const parent = ok('task_add', { content: 'root', projectId: p });
    let id = parent;
    for (let i = 0; i < 4; i++) id = ok('task_add', { content: `level ${i + 1}`, parentId: id });
    const before = db.prepare('SELECT COUNT(*) AS n FROM tasks').get();
    fail('task_add', { content: 'too deep', parentId: id });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual(before);
  });
});

describe('settings and view options', () => {
  it('merges nested settings and only re-sends settings when they change', () => {
    const { ok, engine } = setup();
    const token = engine.sync({}).syncToken;
    ok('settings_update', {
      timezone: 'America/New_York',
      startDay: 7,
      notifications: { dailyDigestEmail: true },
    });
    const res = engine.sync({ syncToken: token });
    expect(res.settings).toMatchObject({
      timezone: 'America/New_York',
      startDay: 7,
      notifications: { dailyDigestEmail: true, weeklyDigestEmail: true, push: true },
    });
    expect(engine.sync({ syncToken: res.syncToken }).settings).toBeUndefined();
  });

  it('rejects unknown or invalid settings', () => {
    const { fail } = setup();
    expect(fail('settings_update', { nope: true }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    expect(fail('settings_update', { startDay: 9 }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    expect(fail('settings_update', { notifications: { morningOverviewTime: '25:00' } }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
  });

  it('upserts view options by key', () => {
    const { ok, full } = setup();
    const a = ok('view_options_set', { viewKey: 'today', options: { layout: 'board' } });
    const b = ok('view_options_set', { viewKey: 'today', options: { layout: 'list', groupBy: 'priority' } });
    expect(b).toBe(a);
    expect(full().viewOptions).toEqual([
      expect.objectContaining({ viewKey: 'today', options: { layout: 'list', groupBy: 'priority' } }),
    ]);
    ok('view_options_delete', { viewKey: 'today' });
    expect(full().viewOptions).toEqual([]);
  });
});
