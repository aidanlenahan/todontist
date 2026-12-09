import { describe, expect, it } from 'vitest';
import type { Due } from '@todontist/core';
import { setup } from '../test-helpers.js';

const due = (date: string, extra: Partial<Due> = {}) => ({ date, string: date, ...extra });

describe('tasks', () => {
  it('adds to the Inbox by default, appending in order', () => {
    const { ok, activeTasks, inboxId } = setup();
    ok('task_add', { content: 'first' });
    ok('task_add', { content: 'second' });
    const tasks = activeTasks();
    expect(tasks.map((t) => t.projectId)).toEqual([inboxId(), inboxId()]);
    const [a, b] = tasks.sort((x, y) => (x.orderKey < y.orderKey ? -1 : 1));
    expect([a!.content, b!.content]).toEqual(['first', 'second']);
    expect(a).toMatchObject({ priority: 4, labels: [], due: null, checked: false, description: '' });
  });

  it('places sub-tasks in the parent project and section, max 4 levels deep', () => {
    const { ok, fail, task } = setup();
    const p = ok('project_add', { name: 'P' });
    const s = ok('section_add', { name: 'S', projectId: p });
    let id = ok('task_add', { content: 'root', sectionId: s });
    for (let i = 1; i <= 4; i++) id = ok('task_add', { content: `l${i}`, parentId: id });
    expect(task(id)).toMatchObject({ project_id: p, section_id: s });
    expect(fail('task_add', { content: 'l5', parentId: id }).errorTag).toBe('LIMIT_EXCEEDED');
  });

  it('reopening a task or reverting a repeat un-counts the completion', () => {
    const { ok, db } = setup();
    const count = () =>
      (db.prepare('SELECT COUNT(*) AS n FROM completed_occurrences').get() as { n: number }).n;
    const a = ok('task_add', { content: 'once' });
    ok('task_complete', { id: a });
    expect(count()).toBe(1);
    ok('task_uncomplete', { id: a });
    expect(count()).toBe(0);
    const r = ok('task_add', {
      content: 'daily',
      due: due('2026-12-07', { isRecurring: true, string: 'every day' }),
    });
    ok('task_close', { id: r });
    ok('task_close', { id: r });
    expect(count()).toBe(2);
    ok('task_revert_occurrence', { id: r });
    expect(count()).toBe(1);
  });

  it('rejects a section from another project', () => {
    const { ok, fail } = setup();
    const p1 = ok('project_add', { name: 'P1' });
    const p2 = ok('project_add', { name: 'P2' });
    const s = ok('section_add', { name: 'S', projectId: p1 });
    expect(fail('task_add', { content: 'x', projectId: p2, sectionId: s }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
  });

  it('completing a parent completes its sub-tasks and logs each completion', () => {
    const { ok, task, db } = setup();
    const parent = ok('task_add', { content: 'parent' });
    const child = ok('task_add', { content: 'child', parentId: parent });
    const grandchild = ok('task_add', { content: '* uncompletable grandchild', parentId: child });
    ok('task_complete', { id: parent });
    for (const id of [parent, child, grandchild]) expect(task(id).checked).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM completed_occurrences').get()).toEqual({ n: 3 });
  });

  it('refuses to complete an uncompletable task directly', () => {
    const { ok, fail } = setup();
    const id = ok('task_add', { content: '* Flight check-in' });
    expect(fail('task_complete', { id }).errorTag).toBe('FORBIDDEN_OPERATION');
    expect(fail('task_close', { id }).errorTag).toBe('FORBIDDEN_OPERATION');
  });

  it('uncompleting a sub-task restores its ancestors at the end of their lists', () => {
    const { ok, task } = setup();
    const parent = ok('task_add', { content: 'parent' });
    const child = ok('task_add', { content: 'child', parentId: parent });
    ok('task_complete', { id: parent });
    const later = ok('task_add', { content: 'added later' });
    ok('task_uncomplete', { id: child });
    expect(task(parent).checked).toBe(0);
    expect(task(child).checked).toBe(0);
    expect((task(parent).order_key as string) > (task(later).order_key as string)).toBe(true);
  });

  it('ignores completion times far in the future', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    const { ok, task } = setup({ clock: () => now });
    const a = ok('task_add', { content: 'a' });
    const b = ok('task_add', { content: 'b' });
    ok('task_complete', { id: a, completedAt: '2030-01-01T00:00:00Z' });
    ok('task_complete', { id: b, completedAt: '2026-12-05T08:00:00Z' });
    expect(task(a).completed_at).toBe(now.toISOString());
    expect(task(b).completed_at).toBe('2026-12-05T08:00:00.000Z');
  });

  it('moves a task with its whole sub-tree', () => {
    const { ok, task } = setup();
    const p = ok('project_add', { name: 'P' });
    const s = ok('section_add', { name: 'S', projectId: p });
    const parent = ok('task_add', { content: 'parent' });
    const child = ok('task_add', { content: 'child', parentId: parent });
    ok('task_move', { id: parent, sectionId: s });
    expect(task(parent)).toMatchObject({ project_id: p, section_id: s, parent_id: null });
    expect(task(child)).toMatchObject({ project_id: p, section_id: s, parent_id: parent });
  });

  it('refuses moves that create loops or exceed depth', () => {
    const { ok, fail } = setup();
    const a = ok('task_add', { content: 'a' });
    const b = ok('task_add', { content: 'b', parentId: a });
    expect(fail('task_move', { id: a, parentId: b }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    expect(fail('task_move', { id: a, parentId: a }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    expect(fail('task_move', { id: a }).errorTag).toBe('INVALID_ARGUMENT_VALUE');

    // chain of depth 3 under x, then moving a 2-level tree under it would make depth 5
    let x = ok('task_add', { content: 'x' });
    for (let i = 0; i < 3; i++) x = ok('task_add', { content: `x${i}`, parentId: x });
    expect(fail('task_move', { id: a, parentId: x }).errorTag).toBe('LIMIT_EXCEEDED');
  });

  it('deleting a task deletes its sub-tasks, comments and reminders', () => {
    const { ok, task, full } = setup();
    const parent = ok('task_add', { content: 'parent', due: due('2026-12-07T09:00:00') });
    const child = ok('task_add', { content: 'child', parentId: parent });
    ok('comment_add', { taskId: child, content: 'note' });
    ok('reminder_add', { taskId: parent, type: 'relative', minuteOffset: 30 });
    ok('task_delete', { id: parent });
    expect(task(child).deleted_at).not.toBeNull();
    const res = full();
    expect(res.tasks).toEqual([]);
    expect(res.comments).toEqual([]);
    expect(res.reminders).toEqual([]);
  });

  it('logs updates with old and new values', () => {
    const { ok, db } = setup();
    const id = ok('task_add', { content: 'old', priority: 4 });
    ok('task_update', { id, content: 'new', priority: 1 });
    ok('task_update', { id, isCollapsed: true }); // not a logged field
    const events = db
      .prepare(`SELECT event_type, extra_data FROM activity WHERE object_id = ? ORDER BY id`)
      .all(id) as { event_type: string; extra_data: string }[];
    expect(events.map((e) => e.event_type)).toEqual(['added', 'updated']);
    expect(JSON.parse(events[1]!.extra_data)).toEqual({
      content: 'new',
      lastContent: 'old',
      priority: 1,
      lastPriority: 4,
    });
  });

  it('duplicates a task right after the original, with active sub-tasks only', () => {
    const { ok, activeTasks } = setup();
    const a = ok('task_add', { content: 'a', labels: ['x'] });
    ok('task_add', { content: 'a-child', parentId: a });
    const done = ok('task_add', { content: 'a-done', parentId: a });
    ok('task_complete', { id: done });
    ok('task_add', { content: 'b' });
    const copy = ok('task_duplicate', { id: a });
    const roots = activeTasks()
      .filter((t) => !t.parentId)
      .sort((x, y) => (x.orderKey < y.orderKey ? -1 : 1));
    expect(roots.map((t) => t.id)).toEqual([a, copy, roots[2]!.id]);
    expect(roots[2]!.content).toBe('b');
    const copyChildren = activeTasks().filter((t) => t.parentId === copy);
    expect(copyChildren.map((t) => t.content)).toEqual(['a-child']);
    expect(roots[1]!.labels).toEqual(['x']);
  });

  it('adds an automatic reminder only for timed tasks', () => {
    const { ok, full } = setup();
    ok('task_add', { content: 'all day', due: due('2026-12-07') });
    const timed = ok('task_add', { content: 'timed', due: due('2026-12-07T09:00:00') });
    const reminders = full().reminders!;
    expect(reminders).toEqual([
      expect.objectContaining({ taskId: timed, type: 'relative', minuteOffset: 0 }),
    ]);
    ok('settings_update', { autoReminderMinutes: null });
    ok('task_add', { content: 'timed 2', due: due('2026-12-08T09:00:00') });
    expect(full().reminders).toHaveLength(1);
  });

  it('validates due, deadline and duration shapes', () => {
    const { fail } = setup();
    expect(fail('task_add', { content: 'x', due: { date: 'tomorrow' } }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
    expect(fail('task_add', { content: 'x', deadline: { date: '2026-12-07T10:00:00' } }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
    expect(fail('task_add', { content: 'x', duration: { amount: 0, unit: 'minute' } }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
    expect(fail('task_add', { content: 'x', priority: 5 }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
  });
});

describe('recurring tasks', () => {
  const weekly = due('2026-12-07', { string: 'every monday', isRecurring: true });

  it('task_close advances to the next occurrence with the built-in engine', () => {
    // Wednesday 2026-12-09, 10:30 in New York
    const { ok, task } = setup({ clock: () => new Date('2026-12-09T15:30:00Z') });
    ok('settings_update', { timezone: 'America/New_York' });
    const id = ok('task_add', { content: 'standup', due: weekly });
    ok('task_close', { id });
    expect(task(id).checked).toBe(0);
    expect(JSON.parse(task(id).due as string)).toMatchObject({ date: '2026-12-14', string: 'every monday' });

    const daily = ok('task_add', {
      content: 'pills',
      due: due('2026-12-09T09:00:00', { string: 'every day at 9am', isRecurring: true }),
    });
    ok('task_close', { id: daily });
    expect(JSON.parse(task(daily).due as string).date).toBe('2026-12-10T09:00:00');
  });

  it('task_close resets sub-tasks unless the setting is off', () => {
    const { ok, task } = setup({ clock: () => new Date('2026-12-09T15:30:00Z') });
    const id = ok('task_add', { content: 'routine', due: weekly });
    const step = ok('task_add', { content: 'step', parentId: id });
    ok('task_complete', { id: step });
    ok('task_close', { id });
    expect(task(step).checked).toBe(0);

    ok('settings_update', { resetSubtasksOnRecur: false });
    ok('task_complete', { id: step });
    ok('task_close', { id });
    expect(task(step).checked).toBe(1);
  });

  it('task_close ends a recurrence whose end date has passed', () => {
    const { ok, task } = setup({ clock: () => new Date('2026-12-10T15:30:00Z') });
    const id = ok('task_add', {
      content: 'course',
      due: due('2026-12-10', { string: 'every day until 2026-12-10', isRecurring: true }),
    });
    ok('task_close', { id });
    expect(task(id).checked).toBe(1);
  });

  it('task_close rejects an unparseable recurring string', () => {
    const { ok, fail } = setup();
    const id = ok('task_add', {
      content: 'odd',
      due: due('2026-12-10', { string: 'whenever', isRecurring: true }),
    });
    expect(fail('task_close', { id })).toMatchObject({ errorTag: 'INVALID_ARGUMENT_VALUE' });
  });

  it('task_close advances to the next occurrence when an engine is plugged in', () => {
    const { ok, task, db } = setup({
      nextOccurrence: (d) => ({ ...d, date: '2026-12-14' }),
    });
    const id = ok('task_add', { content: 'standup', due: weekly });
    ok('task_close', { id });
    expect(task(id).checked).toBe(0);
    expect(JSON.parse(task(id).due as string).date).toBe('2026-12-14');
    expect(db.prepare('SELECT due_date FROM completed_occurrences').all()).toEqual([
      { due_date: '2026-12-07' },
    ]);
  });

  it('task_close completes for good when the recurrence has ended', () => {
    const { ok, task } = setup({ nextOccurrence: () => null });
    const id = ok('task_add', { content: 'last one', due: weekly });
    ok('task_close', { id });
    expect(task(id).checked).toBe(1);
  });

  it('task_complete_occurrence sets the next due and can reset sub-tasks', () => {
    const { ok, task } = setup();
    const id = ok('task_add', { content: 'routine', due: weekly });
    const step = ok('task_add', { content: 'step', parentId: id });
    ok('task_complete', { id: step });
    ok('task_complete_occurrence', { id, due: { ...weekly, date: '2026-12-14' }, resetSubtasks: true });
    expect(task(id).checked).toBe(0);
    expect(task(step).checked).toBe(0);
  });

  it('task_close on a non-recurring task completes it', () => {
    const { ok, task } = setup();
    const id = ok('task_add', { content: 'once' });
    ok('task_close', { id });
    expect(task(id).checked).toBe(1);
  });
});
