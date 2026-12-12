import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { dueOf, priorityOf, todoistGet } from './todoist.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

const SYNC = {
  user: { joined_at: '2026-06-01T10:00:00.000000Z' },
  projects: [
    { id: 'p0', name: 'Inbox', inbox_project: true, child_order: 0 },
    { id: 'p1', name: 'Work', color: 'blue', child_order: 1, is_favorite: true, view_style: 'board' },
    { id: 'p2', name: 'Clients', parent_id: 'p1', child_order: 0 },
    { id: 'p3', name: 'Old', is_archived: true },
    { id: 'p4', name: 'Gone', is_deleted: true },
  ],
  sections: [{ id: 's1', name: 'Doing', project_id: 'p1', section_order: 1 }],
  items: [
    { id: 'i2', content: 'Second', project_id: 'p1', child_order: 2, priority: 1 },
    {
      id: 'i1',
      content: 'Weekly review',
      project_id: 'p1',
      section_id: 's1',
      child_order: 1,
      priority: 4,
      labels: ['focus'],
      due: { date: '2026-12-11T16:00:00', string: 'every fri 4pm', is_recurring: true },
      deadline: { date: '2026-12-31' },
      duration: { amount: 30, unit: 'minute' },
    },
    { id: 'i3', content: 'Sub', project_id: 'p1', parent_id: 'i1', child_order: 1 },
    { id: 'i4', content: 'Inbox thing', project_id: 'p0', child_order: 1 },
    { id: 'i5', content: 'Done', project_id: 'p0', checked: true },
    {
      id: 'i6',
      content: 'Weird repeat',
      project_id: 'p0',
      due: { date: '2026-12-10', string: 'every blue moon', is_recurring: true },
    },
  ],
  labels: [{ id: 'l1', name: 'focus', color: 'red' }],
  filters: [{ id: 'f1', name: 'Urgent', query: 'p1 & today' }],
  notes: [
    {
      id: 'n1',
      item_id: 'i1',
      content: 'See file',
      file_attachment: {
        file_name: 'a.txt',
        file_type: 'text/plain',
        file_url: 'https://files.todoist.com/a.txt',
        file_size: 5,
      },
    },
  ],
  project_notes: [{ id: 'n2', project_id: 'p1', content: 'Project note' }],
  reminders: [
    { id: 'r1', item_id: 'i1', type: 'relative', minute_offset: 30 },
    { id: 'r2', item_id: 'i1', type: 'location' },
  ],
};

function setup() {
  const seen: string[] = [];
  const windows: string[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    seen.push(url.split('?')[0]!);
    const auth = (init?.headers as Record<string, string>)?.authorization;
    if (auth !== 'Bearer good-token-123') return new Response('no', { status: 401 });
    if (url.endsWith('/sync')) return Response.json(SYNC);
    if (url.includes('/projects/archived'))
      return Response.json({
        results: [
          { id: 'p3', name: 'Old', is_archived: true },
          { id: 'p6', name: 'Trip 2025', is_archived: true, color: 'orange' },
        ],
        next_cursor: null,
      });
    if (url.includes('/tasks?project_id=p6'))
      return Response.json({ results: [{ id: 'i9', content: 'Pack', project_id: 'p6' }], next_cursor: null });
    if (url.includes('/tasks?project_id=')) return Response.json({ results: [], next_cursor: null });
    if (url.includes('/comments?task_id=old1'))
      return Response.json({
        results: [
          {
            id: 'n9',
            content: 'Signed copy',
            file_attachment: {
              file_name: 'signed.pdf',
              file_type: 'application/pdf',
              file_url: 'https://files.todoist.com/signed.pdf',
              file_size: 5,
            },
          },
        ],
        next_cursor: null,
      });
    if (url.includes('/comments?task_id=')) return Response.json({ results: [], next_cursor: null });
    if (url.includes('/tasks/completed/by_completion_date')) {
      // one completed task, returned by whichever history window contains it (no dependence on today)
      const params = new URL(url).searchParams;
      const at = '2026-12-01T12:00:00Z';
      windows.push(params.get('since')!);
      const inWindow = `${params.get('since')}Z` <= at && at < `${params.get('until')}Z`;
      return Response.json({
        items: inWindow
          ? [
              {
                task_id: 'old1',
                content: 'Old done',
                description: 'The whole story',
                project_id: 'p1',
                priority: 4,
                labels: ['focus'],
                completed_at: at,
              },
              { task_id: 'old2', content: 'Old step', project_id: 'p1', parent_id: 'old1', completed_at: at },
            ]
          : [],
        next_cursor: null,
      });
    }
    if (url.startsWith('https://files.todoist.com/')) return new Response('hello');
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-td-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  const a = createApp(config, { db: openDatabase(':memory:'), fetch: fake });
  const start = async (body: Record<string, unknown>) => {
    const r = await a.request('/api/v1/import/todoist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r.status !== 202) return { status: r.status, job: loose(await r.json()) };
    let job = loose(await r.json());
    for (let i = 0; i < 200 && job.state === 'running'; i++) {
      await new Promise((res) => setTimeout(res, 10));
      job = loose(await (await a.request(`/api/v1/import/todoist/${job.id}`)).json());
    }
    return { status: 202, job };
  };
  const q = (sql: string, ...p: unknown[]) => a.db.prepare(sql).all(...p) as Record<string, unknown>[];
  return { a, start, q, seen, windows };
}

describe('Todoist import', () => {
  it('maps priorities and dates', () => {
    expect([1, 2, 3, 4].map(priorityOf)).toEqual([4, 3, 2, 1]);
    expect(dueOf({ date: '2026-12-11T16:00:00.000000Z', string: 'x' })?.date).toBe('2026-12-11T16:00:00Z');
    expect(dueOf({ date: 'nonsense' })).toBeNull();
  });

  it('dry run reports without changing anything', async () => {
    const { start, q } = setup();
    const { job } = await start({ token: 'good-token-123', dryRun: true });
    expect(job.state).toBe('done');
    expect(job.report.added).toMatchObject({
      projects: 4,
      sections: 1,
      tasks: 6,
      completedTasks: 2,
      labels: 1,
      filters: 1,
      comments: 2,
      files: 1,
      reminders: 1,
    });
    expect(job.report.unparsedRepeats).toEqual(['every blue moon']);
    expect(job.report.problems.join(' ')).toMatch(/Comments on 2 completed task/);
    expect(job.report.problems.join(' ')).toMatch(/location reminder/);
    expect(q("SELECT * FROM projects WHERE name = 'Work'")).toHaveLength(0);
  });

  it('imports everything, in order and nested, and a second run adds nothing', async () => {
    const { start, q, seen, windows } = setup();
    const { job } = await start({ token: 'good-token-123', dryRun: false });
    expect(job.state).toBe('done');
    const [work] = q("SELECT * FROM projects WHERE name = 'Work'");
    expect(work).toMatchObject({ color: 'blue', is_favorite: 1, view_style: 'board' });
    expect(q("SELECT parent_id FROM projects WHERE name = 'Clients'")[0]!.parent_id).toBe(work!.id);
    const tasks = q('SELECT * FROM tasks WHERE project_id = ? AND checked = 0 ORDER BY order_key', work!.id);
    const review = tasks.find((t) => t.content === 'Weekly review')!;
    expect(review).toMatchObject({ priority: 1 });
    expect(JSON.parse(review.due as string)).toMatchObject({
      date: '2026-12-11T16:00:00',
      isRecurring: true,
      string: 'every fri 4pm',
    });
    expect(JSON.parse(review.deadline as string)).toEqual({ date: '2026-12-31' });
    expect(JSON.parse(review.labels as string)).toEqual(['focus']);
    expect(tasks.find((t) => t.content === 'Sub')!.parent_id).toBe(review.id);
    expect(tasks.find((t) => t.content === 'Second')!.priority).toBe(4);
    // Top-level order follows Todoist's child_order: Weekly review (1) before Second (2).
    const top = tasks.filter((t) => !t.parent_id && !t.section_id).map((t) => t.content);
    expect(top).toEqual(['Second']);
    const inbox = q('SELECT id FROM projects WHERE is_inbox = 1')[0]!.id;
    expect(
      q('SELECT content FROM tasks WHERE project_id = ?', inbox)
        .map((t) => t.content)
        .sort(),
    ).toEqual(['Inbox thing', 'Weird repeat']);
    const comments = q('SELECT * FROM comments');
    expect(comments).toHaveLength(3); // task, project, and one on a completed task (below)
    expect(JSON.parse(comments.find((c) => c.task_id === review.id)!.attachment as string).fileName).toBe(
      'a.txt',
    );
    expect(q('SELECT minute_offset FROM reminders WHERE minute_offset = 30')).toHaveLength(1);
    // History goes back to when the account was opened, not a fixed year.
    expect(job.report.historyFrom.slice(0, 10)).toBe('2026-05-31');
    expect(windows.at(-1)!.slice(0, 10)).toBe('2026-05-31');
    // Completed tasks come over as completed tasks, with details, sub-tasks, comments and files.
    const [old] = q("SELECT * FROM tasks WHERE content = 'Old done'");
    expect(old).toMatchObject({
      checked: 1,
      description: 'The whole story',
      priority: 1,
      project_id: work!.id,
    });
    expect(old!.completed_at).toBe('2026-12-01T12:00:00.000Z');
    expect(q("SELECT parent_id FROM tasks WHERE content = 'Old step'")[0]!.parent_id).toBe(old!.id);
    const [signed] = q('SELECT * FROM comments WHERE task_id = ?', old!.id);
    expect(JSON.parse(signed!.attachment as string).fileName).toBe('signed.pdf');
    const occ = q("SELECT * FROM completed_occurrences WHERE content = 'Old done'");
    expect(occ).toHaveLength(1);
    expect(occ[0]!.task_id).toBe(old!.id);
    // Archived projects come over archived, with what was still open in them.
    expect(q("SELECT is_archived FROM projects WHERE name IN ('Old', 'Trip 2025')")).toEqual([
      { is_archived: 1 },
      { is_archived: 1 },
    ]);
    expect(
      q("SELECT p.name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.content = 'Pack'"),
    ).toEqual([{ name: 'Trip 2025' }]);
    const askedComments = seen.filter((u) => u.endsWith('/comments')).length;

    const again = (await start({ token: 'good-token-123', dryRun: false })).job;
    expect(again.report.added).toMatchObject({
      projects: 0,
      tasks: 0,
      comments: 0,
      completed: 0,
      completedTasks: 0,
      files: 0,
    });
    expect(again.report.skipped).toMatchObject({ projects: 4, tasks: 6, labels: 1, completedTasks: 2 });
    // Comments of completed tasks are only asked for once.
    expect(seen.filter((u) => u.endsWith('/comments')).length).toBe(askedComments);
    expect(q("SELECT * FROM projects WHERE name = 'Work'")).toHaveLength(1);
  });

  it('waits and retries when Todoist says slow down', async () => {
    let calls = 0;
    const waits: number[] = [];
    const f = (async () =>
      ++calls < 3
        ? new Response('slow', { status: 429, headers: { 'retry-after': '7' } })
        : Response.json({ ok: true })) as unknown as typeof fetch;
    const r = await todoistGet(f, 'https://api.todoist.com/x', 't', {
      sleep: async (ms) => void waits.push(ms),
    });
    expect(r.status).toBe(200);
    expect(waits).toEqual([7000, 7000]);
  });

  it('reports a bad token', async () => {
    const { start } = setup();
    const { job } = await start({ token: 'bad-token-456', dryRun: true });
    expect(job).toMatchObject({ state: 'failed', error: 'Todoist rejected the token' });
  });
});
