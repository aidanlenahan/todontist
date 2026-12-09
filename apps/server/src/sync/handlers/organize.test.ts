import { describe, expect, it } from 'vitest';
import { LIMITS } from '@todontist/core';
import { setup } from '../test-helpers.js';

describe('projects', () => {
  it('protects the Inbox', () => {
    const { ok, fail, inboxId } = setup();
    const inbox = inboxId();
    const p = ok('project_add', { name: 'P' });
    expect(fail('project_delete', { id: inbox }).errorTag).toBe('FORBIDDEN_OPERATION');
    expect(fail('project_archive', { id: inbox }).errorTag).toBe('FORBIDDEN_OPERATION');
    expect(fail('project_move', { id: inbox, parentId: p }).errorTag).toBe('FORBIDDEN_OPERATION');
    expect(fail('project_update', { id: inbox, name: 'Mine' }).errorTag).toBe('FORBIDDEN_OPERATION');
    expect(fail('project_add', { name: 'child', parentId: inbox }).errorTag).toBe('FORBIDDEN_OPERATION');
    ok('project_update', { id: inbox, color: 'blue' });
  });

  it('nests projects at most 3 levels and refuses loops', () => {
    const { ok, fail } = setup();
    const root = ok('project_add', { name: 'root' });
    let id = root;
    for (let i = 1; i <= LIMITS.maxProjectDepth; i++) id = ok('project_add', { name: `l${i}`, parentId: id });
    expect(fail('project_add', { name: 'too deep', parentId: id }).errorTag).toBe('LIMIT_EXCEEDED');
    expect(fail('project_move', { id: root, parentId: id }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
  });

  it('archiving hides tasks from full sync; unarchiving re-sends them incrementally', () => {
    const { ok, full, engine } = setup();
    const parent = ok('project_add', { name: 'parent' });
    const child = ok('project_add', { name: 'child', parentId: parent });
    const t = ok('task_add', { content: 'in child', projectId: child });
    ok('project_archive', { id: parent });
    let res = full();
    expect(
      res
        .projects!.filter((p) => p.isArchived)
        .map((p) => p.id)
        .sort(),
    ).toEqual([parent, child].sort());
    expect(res.tasks).toEqual([]);
    expect(() => ok('task_add', { content: 'nope', projectId: child })).toThrow();

    const token = res.syncToken;
    ok('project_unarchive', { id: parent });
    res = engine.sync({ syncToken: token });
    expect(res.tasks!.map((x) => x.id)).toEqual([t]);
  });

  it('unarchiving a sub-project of an archived parent moves it to the top level', () => {
    const { ok, full } = setup();
    const parent = ok('project_add', { name: 'parent' });
    const child = ok('project_add', { name: 'child', parentId: parent });
    ok('project_archive', { id: parent });
    ok('project_unarchive', { id: child });
    const p = full().projects!.find((x) => x.id === child)!;
    expect(p).toMatchObject({ isArchived: false, parentId: null });
  });

  it('deleting a project deletes sub-projects, sections, tasks and comments', () => {
    const { ok, full } = setup();
    const parent = ok('project_add', { name: 'parent' });
    const child = ok('project_add', { name: 'child', parentId: parent });
    const s = ok('section_add', { name: 'S', projectId: child });
    ok('task_add', { content: 't', sectionId: s });
    ok('comment_add', { projectId: parent, content: 'project note' });
    ok('project_delete', { id: parent });
    const res = full();
    expect(res.projects).toHaveLength(1);
    expect(res.sections).toEqual([]);
    expect(res.tasks).toEqual([]);
    expect(res.comments).toEqual([]);
  });

  it('duplicates a project with sections and active tasks, not completed ones', () => {
    const { ok, full } = setup();
    const p = ok('project_add', { name: 'Trip', color: 'green' });
    const s = ok('section_add', { name: 'Packing', projectId: p });
    const t = ok('task_add', { content: 'passport', sectionId: s });
    ok('task_add', { content: 'visa photo', parentId: t });
    const done = ok('task_add', { content: 'booked', projectId: p });
    ok('task_complete', { id: done });
    ok('view_options_set', { viewKey: `project:${p}`, options: { layout: 'board' } });

    const copy = ok('project_duplicate', { id: p });
    const res = full();
    expect(res.projects!.find((x) => x.id === copy)).toMatchObject({ name: 'Copy of Trip', color: 'green' });
    const sections = res.sections!.filter((x) => x.projectId === copy);
    expect(sections.map((x) => x.name)).toEqual(['Packing']);
    const tasks = res.tasks!.filter((x) => x.projectId === copy);
    expect(tasks.map((x) => x.content).sort()).toEqual(['passport', 'visa photo']);
    const root = tasks.find((x) => x.content === 'passport')!;
    expect(root.sectionId).toBe(sections[0]!.id);
    expect(tasks.find((x) => x.content === 'visa photo')!.parentId).toBe(root.id);
    expect(res.viewOptions!.find((v) => v.viewKey === `project:${copy}`)?.options).toEqual({
      layout: 'board',
    });
  });
});

describe('sections', () => {
  it('limits a project to 20 sections', () => {
    const { ok, fail } = setup();
    const p = ok('project_add', { name: 'P' });
    for (let i = 0; i < LIMITS.maxSectionsPerProject; i++) ok('section_add', { name: `s${i}`, projectId: p });
    expect(fail('section_add', { name: 'one too many', projectId: p }).errorTag).toBe('LIMIT_EXCEEDED');
  });

  it('archiving completes its tasks; unarchiving leaves them completed', () => {
    const { ok, task } = setup();
    const p = ok('project_add', { name: 'P' });
    const s = ok('section_add', { name: 'S', projectId: p });
    const t = ok('task_add', { content: 't', sectionId: s });
    const sub = ok('task_add', { content: 'sub', parentId: t });
    ok('section_archive', { id: s });
    expect(task(t).checked).toBe(1);
    expect(task(sub).checked).toBe(1);
    ok('section_unarchive', { id: s });
    expect(task(t).checked).toBe(1);
  });

  it('deleting removes all its tasks, completed included', () => {
    const { ok, task } = setup();
    const p = ok('project_add', { name: 'P' });
    const s = ok('section_add', { name: 'S', projectId: p });
    const a = ok('task_add', { content: 'a', sectionId: s });
    const b = ok('task_add', { content: 'b', sectionId: s });
    ok('task_complete', { id: b });
    ok('section_delete', { id: s });
    expect(task(a).deleted_at).not.toBeNull();
    expect(task(b).deleted_at).not.toBeNull();
  });

  it('moving to another project takes its tasks along', () => {
    const { ok, task } = setup();
    const p1 = ok('project_add', { name: 'P1' });
    const p2 = ok('project_add', { name: 'P2' });
    const s = ok('section_add', { name: 'S', projectId: p1 });
    const t = ok('task_add', { content: 't', sectionId: s });
    const sub = ok('task_add', { content: 'sub', parentId: t });
    ok('section_move', { id: s, projectId: p2 });
    expect(task(t)).toMatchObject({ project_id: p2, section_id: s });
    expect(task(sub)).toMatchObject({ project_id: p2, section_id: s });
  });

  it('duplicates right after the original with its active tasks', () => {
    const { ok, full } = setup();
    const p = ok('project_add', { name: 'P' });
    const a = ok('section_add', { name: 'A', projectId: p });
    ok('section_add', { name: 'B', projectId: p });
    ok('task_add', { content: 'x', sectionId: a });
    const copy = ok('section_duplicate', { id: a });
    const sections = full()
      .sections!.filter((x) => x.projectId === p)
      .sort((x, y) => (x.orderKey < y.orderKey ? -1 : 1));
    expect(sections.map((x) => x.name)).toEqual(['A', 'Copy of A', 'B']);
    expect(
      full()
        .tasks!.filter((t) => t.sectionId === copy)
        .map((t) => t.content),
    ).toEqual(['x']);
  });
});

describe('labels and filters', () => {
  it('creates labels used on tasks, reusing existing casing', () => {
    const { ok, full } = setup();
    ok('label_add', { name: 'Errand' });
    const t = ok('task_add', { content: 'x', labels: ['errand', 'Home', 'home'] });
    const res = full();
    expect(res.labels!.map((l) => l.name).sort()).toEqual(['Errand', 'Home']);
    expect(res.tasks!.find((x) => x.id === t)!.labels).toEqual(['Errand', 'Home']);
  });

  it('rejects duplicate label names', () => {
    const { ok, fail } = setup();
    ok('label_add', { name: 'work' });
    expect(fail('label_add', { name: 'Work' }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
  });

  it('renaming propagates to tasks; deleting strips it from active tasks only', () => {
    const { ok, task } = setup();
    const label = ok('label_add', { name: 'old_name' });
    const active = ok('task_add', { content: 'a', labels: ['old_name', 'other'] });
    const done = ok('task_add', { content: 'b', labels: ['old_name'] });
    ok('task_complete', { id: done });
    ok('label_update', { id: label, name: 'new "name"' });
    expect(JSON.parse(task(active).labels as string)).toEqual(['new "name"', 'other']);
    expect(JSON.parse(task(done).labels as string)).toEqual(['new "name"']);
    ok('label_delete', { id: label });
    expect(JSON.parse(task(active).labels as string)).toEqual(['other']);
    expect(JSON.parse(task(done).labels as string)).toEqual(['new "name"']);
  });

  it('saved filters follow renames', () => {
    const { ok, full } = setup();
    const work = ok('project_add', { name: 'Work' });
    const sec = ok('section_add', { name: 'Routines', projectId: work });
    const lab = ok('label_add', { name: 'waiting' });
    const f = ok('filter_add', { name: 'F', query: '#Work & /Routines & !%waiting | #Wo*' });
    ok('project_update', { id: work, name: 'Office' });
    ok('section_update', { id: sec, name: 'Habits' });
    ok('label_update', { id: lab, name: 'blocked' });
    expect(full().filters!.find((x) => x.id === f)!.query).toBe('#Office & /Habits & !%blocked | #Wo*');

    // Another project still called "Home": the query keeps matching that one.
    const h1 = ok('project_add', { name: 'Home' });
    ok('project_add', { name: 'Home' });
    const g = ok('filter_add', { name: 'G', query: '#Home' });
    ok('project_update', { id: h1, name: 'House' });
    expect(full().filters!.find((x) => x.id === g)!.query).toBe('#Home');
  });

  it('stores filters', () => {
    const { ok, full } = setup();
    const f = ok('filter_add', { name: 'Routines', query: '/routines*' });
    ok('filter_update', { id: f, isFavorite: true });
    expect(full().filters).toEqual([
      expect.objectContaining({ name: 'Routines', query: '/routines*', isFavorite: true }),
    ]);
  });
});

describe('reminders and comments', () => {
  it('requires a due time for "before task" reminders', () => {
    const { ok, fail } = setup();
    const t = ok('task_add', { content: 'x', due: { date: '2026-12-07' } });
    expect(fail('reminder_add', { taskId: t, type: 'relative', minuteOffset: 15 }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
    ok('reminder_add', { taskId: t, type: 'absolute', due: { date: '2026-12-07T08:00:00' } });
  });

  it('needs content or an attachment, on exactly one of task or project', () => {
    const { ok, fail, inboxId } = setup();
    const t = ok('task_add', { content: 'x' });
    expect(fail('comment_add', { taskId: t, content: '  ' }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
    expect(fail('comment_add', { taskId: t, projectId: inboxId(), content: 'hi' }).errorTag).toBe(
      'INVALID_ARGUMENT_VALUE',
    );
    expect(
      fail('comment_add', {
        taskId: t,
        attachment: {
          uploadId: 'missing',
          fileName: 'a.txt',
          fileType: 'text/plain',
          fileSize: 1,
          url: '/x',
        },
      }).errorTag,
    ).toBe('INVALID_ARGUMENT_VALUE');
    const c = ok('comment_add', { taskId: t, content: 'hi' });
    expect(fail('comment_update', { id: c, content: '' }).errorTag).toBe('INVALID_ARGUMENT_VALUE');
  });
});
