import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Due, Project, Section, Task } from '@todontist/core';
import { DexiePersistence, TodontistDB } from './dexie.js';
import { applyCommand } from './reducer.js';
import {
  filterView,
  labelView,
  projectTree,
  projectView,
  sidebarCounts,
  todayView,
  upcomingView,
} from './selectors.js';
import { emptyState, responseChanges, type DataState } from './state.js';
import { inverseOf } from './undo.js';

const NOW = '2026-12-09T15:30:00Z'; // Wednesday, 10:30 in New York
const base = { ownerId: 'o', createdAt: NOW, updatedAt: NOW, deletedAt: null };

function project(id: string, name: string, extra: Partial<Project> = {}): Project {
  return {
    ...base,
    id,
    name,
    color: 'charcoal',
    icon: null,
    description: '',
    parentId: null,
    orderKey: `a${id}`,
    isInbox: false,
    isFavorite: false,
    isArchived: false,
    isCollapsed: false,
    viewStyle: 'list',
    ...extra,
  };
}

function task(id: string, content: string, extra: Partial<Task> = {}): Task {
  return {
    ...base,
    id,
    content,
    description: '',
    projectId: 'inbox',
    sectionId: null,
    parentId: null,
    orderKey: `a${id}`,
    dayOrderKey: null,
    priority: 4,
    labels: [],
    due: null,
    deadline: null,
    duration: null,
    isCollapsed: false,
    checked: false,
    completedAt: null,
    ...extra,
  };
}

const due = (date: string, string = date, isRecurring = false): Due => ({
  date,
  string,
  isRecurring,
  timezone: null,
  lang: 'en',
});

function fixture(): DataState {
  const s = emptyState();
  s.settings = { ...s.settings, timezone: 'America/New_York' };
  const section: Section = {
    ...base,
    id: 'sec',
    projectId: 'work',
    name: 'Meetings',
    description: '',
    orderKey: 'a0',
    isCollapsed: false,
    isArchived: false,
  };
  s.projects = {
    inbox: project('inbox', 'Inbox', { isInbox: true }),
    work: project('work', 'Work', { isFavorite: true }),
    client: project('client', 'Client', { parentId: 'work' }),
    old: project('old', 'Old', { isArchived: true }),
  };
  s.sections = { sec: section };
  s.tasks = {
    t1: task('t1', 'Report', { projectId: 'work', due: due('2026-12-09'), priority: 1, labels: ['Deep'] }),
    t2: task('t2', 'Call', { projectId: 'client', due: due('2026-12-08') }),
    t3: task('t3', 'Standup', {
      projectId: 'work',
      sectionId: 'sec',
      due: due('2026-12-09T09:00:00', 'every day at 9am', true),
    }),
    t4: task('t4', 'Sub', { projectId: 'work', parentId: 't1', due: due('2026-12-11') }),
    t5: task('t5', 'Done', { checked: true, due: due('2026-12-09') }),
    t6: task('t6', 'Archived', { projectId: 'old', due: due('2026-12-09') }),
    t7: task('t7', 'Someday'),
  };
  return s;
}

describe('selectors', () => {
  it('splits Today into overdue and today, sorted by time then priority', () => {
    const v = todayView(fixture(), NOW);
    expect(v.overdue.map((t) => t.id)).toEqual(['t2']);
    expect(v.today.map((t) => t.id)).toEqual(['t3', 't1']);
  });

  it('memoizes on unchanged input', () => {
    const s = fixture();
    expect(todayView(s, NOW)).toBe(todayView(s, NOW));
    const changed = applyCommand(s, { type: 'task_update', args: { id: 't7', priority: 2 } }, NOW);
    expect(todayView(changed, NOW)).not.toBe(todayView(s, NOW));
  });

  it('lists upcoming days with future occurrences of recurring tasks', () => {
    const v = upcomingView(fixture(), NOW, { days: 4 });
    expect(v.overdue.map((t) => t.id)).toEqual(['t2']);
    expect(
      v.days.map((d) => [d.date, d.items.map((i) => `${i.task.id}${i.isOccurrence ? '*' : ''}`)]),
    ).toEqual([
      ['2026-12-09', ['t3', 't1']],
      ['2026-12-10', ['t3*']],
      ['2026-12-11', ['t3*', 't4']],
      ['2026-12-12', ['t3*']],
    ]);
  });

  it('builds the project tree without archived projects', () => {
    const t = projectTree(fixture());
    expect(t.inbox?.id).toBe('inbox');
    expect(t.roots.map((n) => [n.project.id, n.children.map((c) => c.project.id)])).toEqual([
      ['work', ['client']],
    ]);
    expect(t.favorites.map((p) => p.id)).toEqual(['work']);
    expect(t.archived.map((p) => p.id)).toEqual(['old']);
  });

  it('groups a project by section with nested sub-tasks', () => {
    const v = projectView(fixture(), 'work');
    expect(
      v.groups.map((g) => [
        g.section?.name ?? null,
        g.tasks.map((n) => [n.task.id, n.children.map((c) => c.task.id)]),
      ]),
    ).toEqual([
      [null, [['t1', ['t4']]]],
      ['Meetings', [['t3', []]]],
    ]);
  });

  it('finds tasks by label (case-insensitive)', () => {
    expect(labelView(fixture(), 'deep').map((t) => t.id)).toEqual(['t1']);
  });

  it('runs filters and reports syntax errors', () => {
    const v = filterView(fixture(), '##Work & !subtask, overdue', NOW);
    expect(v.ok && v.groups.map((g) => g.tasks.map((t) => t.id))).toEqual([
      ['t3', 't1', 't2'],
      ['t3', 't2'],
    ]);
    const bad = filterView(fixture(), 'today &', NOW);
    expect(bad.ok).toBe(false);
  });

  it('counts tasks for the sidebar', () => {
    const c = sidebarCounts(fixture(), NOW);
    expect(c).toMatchObject({
      inbox: 1,
      today: 3,
      projects: { work: 3, client: 1, inbox: 1 },
      labels: { deep: 1 },
    });
  });
});

describe('optimistic reducer', () => {
  const s = fixture();
  const apply = (state: DataState, type: string, args: Record<string, unknown>, tempId?: string) =>
    applyCommand(state, { type, args, ...(tempId ? { tempId } : {}) }, NOW);

  it('does not modify its input', () => {
    const before = JSON.stringify(s);
    apply(s, 'task_delete', { id: 't1' });
    expect(JSON.stringify(s)).toBe(before);
  });

  it('adds sub-tasks into the parent’s project and section', () => {
    const next = apply(s, 'task_add', { content: 'Agenda', parentId: 't3' }, 'new');
    expect(next.tasks.new).toMatchObject({
      projectId: 'work',
      sectionId: 'sec',
      parentId: 't3',
      priority: 4,
    });
  });

  it('moves a task with its sub-tree', () => {
    const next = apply(s, 'task_move', { id: 't1', projectId: 'inbox' });
    expect(next.tasks.t1).toMatchObject({ projectId: 'inbox', sectionId: null, parentId: null });
    expect(next.tasks.t4!.projectId).toBe('inbox');
  });

  it('completes the sub-tree and reopens ancestors', () => {
    const done = apply(s, 'task_complete', { id: 't1' });
    expect([done.tasks.t1!.checked, done.tasks.t4!.checked]).toEqual([true, true]);
    const reopened = apply(done, 'task_uncomplete', { id: 't4' });
    expect([reopened.tasks.t1!.checked, reopened.tasks.t4!.checked]).toEqual([false, false]);
  });

  it('cascades deletes to sub-tasks', () => {
    const next = apply(s, 'task_delete', { id: 't1' });
    expect(next.tasks.t1).toBeUndefined();
    expect(next.tasks.t4).toBeUndefined();
  });

  it('renames labels on tasks and creates missing labels', () => {
    let next = apply(s, 'label_add', { name: 'Deep' }, 'l1');
    next = apply(next, 'label_update', { id: 'l1', name: 'Focus' });
    expect(next.tasks.t1!.labels).toEqual(['Focus']);
    next = apply(next, 'task_update', { id: 't7', labels: ['brand-new'] });
    expect(Object.values(next.labels).map((l) => l.name)).toEqual(['Focus', 'brand-new']);
  });

  it('archives a section by completing its tasks', () => {
    const next = apply(s, 'section_archive', { id: 'sec' });
    expect(next.sections.sec!.isArchived).toBe(true);
    expect(next.tasks.t3!.checked).toBe(true);
  });

  it('never deletes the Inbox', () => {
    expect(apply(s, 'project_delete', { id: 'inbox' })).toBe(s);
  });

  it('ignores unknown commands', () => {
    expect(apply(s, 'nope', {})).toBe(s);
  });
});

describe('undo inverses', () => {
  const s = fixture();
  it('restores old values for updates', () => {
    expect(inverseOf(s, { type: 'task_update', args: { id: 't1', priority: 2, due: null } })).toEqual([
      { type: 'task_update', args: { id: 't1', priority: 1, due: due('2026-12-09') } },
    ]);
  });
  it('moves back to the old place', () => {
    expect(inverseOf(s, { type: 'task_move', args: { id: 't4', projectId: 'inbox' } })).toEqual([
      { type: 'task_move', args: { id: 't4', parentId: 't1', orderKey: 'at4' } },
    ]);
  });
  it('reopens exactly what completing closed, back in its old place', () => {
    const inv = inverseOf(s, { type: 'task_complete', args: { id: 't1' } });
    expect(
      inv?.filter((c) => c.type === 'task_uncomplete').map((c) => (c.args as { id: string }).id),
    ).toEqual(['t1', 't4']);
    expect(inv?.[1]).toEqual({ type: 'task_update', args: { id: 't1', orderKey: s.tasks.t1!.orderKey } });
  });
  it('restores the previous due of a recurring task and un-counts the completion', () => {
    expect(inverseOf(s, { type: 'task_close', args: { id: 't3' } })).toEqual([
      { type: 'task_update', args: { id: 't3', due: s.tasks.t3!.due } },
      { type: 'task_revert_occurrence', args: { id: 't3' } },
    ]);
  });
  it('deletes what was added, and gives up on sent deletes', () => {
    expect(inverseOf(s, { type: 'task_add', args: { content: 'x' }, tempId: 'tmp' })).toEqual([
      { type: 'task_delete', args: { id: 'tmp' } },
    ]);
    expect(inverseOf(s, { type: 'task_delete', args: { id: 't1' } })).toBeNull();
  });
  it('restores nested settings', () => {
    expect(
      inverseOf(s, { type: 'settings_update', args: { timezone: 'UTC', notifications: { push: false } } }),
    ).toEqual([
      { type: 'settings_update', args: { timezone: 'America/New_York', notifications: { push: true } } },
    ]);
  });
});

describe('IndexedDB persistence', () => {
  it('round-trips responses, the queue and the id map', async () => {
    const p = new DexiePersistence(new TodontistDB(`test-${Math.random()}`));
    expect((await p.load()).syncToken).toBe('*');
    const s = fixture();
    await p.saveResponse(
      responseChanges({
        syncToken: '7',
        fullSync: true,
        syncStatus: {},
        tempIdMapping: {},
        projects: Object.values(s.projects),
        tasks: Object.values(s.tasks),
        settings: s.settings,
      }),
      '7',
    );
    await p.saveResponse(
      responseChanges({
        syncToken: '8',
        fullSync: false,
        syncStatus: {},
        tempIdMapping: {},
        tasks: [
          { ...s.tasks.t7!, deletedAt: NOW },
          { ...s.tasks.t1!, content: 'Edited' },
        ],
      }),
      '8',
    );
    await p.putPending([
      { seq: 2, uuid: 'b', type: 'task_add', args: { content: 'two' }, createdAt: NOW },
      { seq: 1, uuid: 'a', type: 'task_add', args: { content: 'one' }, createdAt: NOW },
    ]);
    await p.putIdMap({ tmp: 'real' });
    const loaded = await p.load();
    expect(loaded.syncToken).toBe('8');
    expect(loaded.state.settings.timezone).toBe('America/New_York');
    expect(loaded.state.tasks.t7).toBeUndefined();
    expect(loaded.state.tasks.t1!.content).toBe('Edited');
    expect(Object.keys(loaded.state.projects).sort()).toEqual(['client', 'inbox', 'old', 'work']);
    expect(loaded.pending.map((c) => c.uuid)).toEqual(['a', 'b']);
    expect(loaded.idMap).toEqual({ tmp: 'real' });

    await p.clear({ keepPending: true });
    const cleared = await p.load();
    expect([cleared.syncToken, Object.keys(cleared.state.tasks).length, cleared.pending.length]).toEqual([
      '*',
      0,
      2,
    ]);
  });
});
