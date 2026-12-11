import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { dueOf, priorityOf } from './todoist.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

const SYNC = {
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
  const fake = (async (url: string, init?: RequestInit) => {
    seen.push(url.split('?')[0]!);
    const auth = (init?.headers as Record<string, string>)?.authorization;
    if (auth !== 'Bearer good-token-123') return new Response('no', { status: 401 });
    if (url.endsWith('/sync')) return Response.json(SYNC);
    if (url.includes('/tasks/completed/by_completion_date')) {
      // one completed task, returned by whichever history window contains it (no dependence on today)
      const params = new URL(url).searchParams;
      const at = '2026-12-01T12:00:00Z';
      const inWindow = `${params.get('since')}Z` <= at && at < `${params.get('until')}Z`;
      return Response.json({
        items: inWindow ? [{ task_id: 'old1', content: 'Old done', project_id: 'p1', completed_at: at }] : [],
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
  return { a, start, q, seen };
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
      projects: 2,
      sections: 1,
      tasks: 5,
      labels: 1,
      filters: 1,
      comments: 2,
      files: 1,
      reminders: 1,
    });
    expect(job.report.unparsedRepeats).toEqual(['every blue moon']);
    expect(job.report.problems.join(' ')).toMatch(/archived project/);
    expect(job.report.problems.join(' ')).toMatch(/location reminder/);
    expect(q("SELECT * FROM projects WHERE name = 'Work'")).toHaveLength(0);
  });

  it('imports everything, in order and nested, and a second run adds nothing', async () => {
    const { start, q } = setup();
    const { job } = await start({ token: 'good-token-123', dryRun: false });
    expect(job.state).toBe('done');
    const [work] = q("SELECT * FROM projects WHERE name = 'Work'");
    expect(work).toMatchObject({ color: 'blue', is_favorite: 1, view_style: 'board' });
    expect(q("SELECT parent_id FROM projects WHERE name = 'Clients'")[0]!.parent_id).toBe(work!.id);
    const tasks = q('SELECT * FROM tasks WHERE project_id = ? ORDER BY order_key', work!.id);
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
    expect(comments).toHaveLength(2);
    expect(JSON.parse(comments.find((c) => c.task_id)!.attachment as string).fileName).toBe('a.txt');
    expect(q('SELECT minute_offset FROM reminders WHERE minute_offset = 30')).toHaveLength(1);
    expect(q("SELECT * FROM completed_occurrences WHERE content = 'Old done'")).toHaveLength(1);

    const again = (await start({ token: 'good-token-123', dryRun: false })).job;
    expect(again.report.added).toMatchObject({ projects: 0, tasks: 0, comments: 0, completed: 0 });
    expect(again.report.skipped).toMatchObject({ projects: 2, tasks: 5, labels: 1 });
    expect(q("SELECT * FROM projects WHERE name = 'Work'")).toHaveLength(1);
  });

  it('reports a bad token', async () => {
    const { start } = setup();
    const { job } = await start({ token: 'bad-token-456', dryRun: true });
    expect(job).toMatchObject({ state: 'failed', error: 'Todoist rejected the token' });
  });
});
