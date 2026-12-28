import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { onDay } from './rest.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createToken } from '../db/tokens.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-rest-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  const now = Date.parse('2026-12-09T15:00:00Z');
  const a = createApp(config, {
    db: openDatabase(':memory:'),
    clock: () => now,
    engine: { clock: () => new Date(now) },
  });
  const owner = (a.db.prepare('SELECT id FROM users').get() as { id: string }).id;
  const { token } = createToken(a.db, owner, 'test');
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await a.request(`/api/v1${p}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: loose(await r.json().catch(() => null)) };
  };
  return { a, call };
}

describe('REST API', () => {
  it('leaves #names that match no project in the text', async () => {
    const { call } = setup();
    const t = await call('POST', '/tasks', { text: 'Review PR #1234 /nowhere tomorrow' });
    expect(t.body).toMatchObject({ content: 'Review PR #1234 /nowhere', projectName: 'Inbox' });
  });

  it('moves a date to another day at the same local time, over a clock change', () => {
    const due = { string: '', lang: 'en', isRecurring: false };
    const at = (date: string, timezone: string | null = null) => ({ ...due, date, timezone });
    expect(onDay(at('2026-03-01'), '2026-04-01').date).toBe('2026-04-01');
    expect(onDay(at('2026-03-01T09:00:00'), '2026-04-01').date).toBe('2026-04-01T09:00:00');
    // 21:00 in New York: UTC-5 in winter, UTC-4 in summer.
    expect(onDay(at('2026-03-02T02:00:00Z', 'America/New_York'), '2026-04-01').date).toBe(
      '2026-04-02T01:00:00Z',
    );
  });

  it('changes nothing when part of an edit is refused', async () => {
    const { call } = setup();
    const t = await call('POST', '/tasks', { content: 'Before' });
    const r = await call('PATCH', `/tasks/${t.body.id}`, { content: 'After', projectId: 'nope' });
    expect(r.status).toBe(422);
    expect((await call('GET', `/tasks/${t.body.id}`)).body.content).toBe('Before');
  });

  it('adds with Quick Add text, lists with a filter, updates, completes and comments', async () => {
    const { call } = setup();
    await call('POST', '/projects', { name: 'Work' });
    const t = await call('POST', '/tasks', { text: 'Send invoice tomorrow 9am #Work p1' });
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ content: 'Send invoice', priority: 1, projectName: 'Work' });
    expect(t.body.due.date).toBe('2026-12-10T09:00:00');
    await call('POST', '/tasks', { content: 'Water plants', dueString: 'today' });
    await call('POST', '/tasks', { content: 'Someday' });

    const today = await call('GET', '/tasks?filter=' + encodeURIComponent('today | overdue'));
    expect(today.body.tasks.map((x: { content: string }) => x.content)).toEqual(['Water plants']);
    const work = await call('GET', '/tasks?filter=' + encodeURIComponent('#Work'));
    expect(work.body.total).toBe(1);
    expect((await call('GET', '/tasks?filter=' + encodeURIComponent('(('))).status).toBe(400);

    const up = await call('PATCH', `/tasks/${t.body.id}`, { dueString: 'dec 20', labels: ['money'] });
    expect(up.body).toMatchObject({ labels: ['money'] });
    expect(up.body.due.date).toBe('2026-12-20');
    expect((await call('PATCH', `/tasks/${t.body.id}`, { dueString: 'blorp' })).status).toBe(400);

    expect((await call('POST', `/tasks/${t.body.id}/comments`, { content: 'Sent by email' })).status).toBe(
      201,
    );
    const full = await call('GET', `/tasks/${t.body.id}`);
    expect(full.body.comments.map((c: { content: string }) => c.content)).toEqual(['Sent by email']);

    expect((await call('POST', `/tasks/${t.body.id}/close`)).body.checked).toBe(true);
    expect((await call('GET', '/completed')).body.items.map((i: { content: string }) => i.content)).toEqual([
      'Send invoice',
    ]);
    expect((await call('POST', `/tasks/${t.body.id}/reopen`)).body.checked).toBe(false);
    expect((await call('DELETE', `/tasks/${t.body.id}`)).status).toBe(204);
    expect((await call('GET', `/tasks/${t.body.id}`)).status).toBe(404);
  });

  it('lists projects with sections, labels and filters; rejects bad input', async () => {
    const { call } = setup();
    const p = await call('POST', '/projects', { name: 'Home' });
    const projects = (await call('GET', '/projects')).body.projects;
    expect(projects.map((x: { name: string }) => x.name)).toEqual(['Inbox', 'Home']);
    expect(projects[1].id).toBe(p.body.id);
    expect((await call('GET', '/labels')).status).toBe(200);
    expect((await call('GET', '/filters')).status).toBe(200);
    expect((await call('POST', '/tasks', {})).status).toBe(400);
    expect((await call('POST', '/tasks', { content: 'x', projectId: 'nope' })).status).toBe(422);
  });

  it('adds sections to a project', async () => {
    const { call } = setup();
    const projectId = (await call('POST', '/projects', { name: 'To Consume' })).body.id;
    const books = await call('POST', '/sections', { name: ' Books ', projectId });
    expect(books.status).toBe(201);
    expect(books.body).toMatchObject({ name: 'Books', projectId });
    await call('POST', '/sections', { name: 'Films', projectId });
    const project = (await call('GET', '/projects')).body.projects.find(
      (p: { id: string }) => p.id === projectId,
    );
    expect(project.sections.map((s: { name: string }) => s.name)).toEqual(['Books', 'Films']);
    expect(project.sections[0].id).toBe(books.body.id);

    expect((await call('POST', '/sections', { name: '  ', projectId })).status).toBe(400);
    expect((await call('POST', '/sections', { name: 'Books' })).status).toBe(400);
    expect((await call('POST', '/sections', { name: 'Books', projectId: 'nope' })).status).toBe(422);
  });

  it('serves the API description and docs page', async () => {
    const { a } = setup();
    const spec = loose(await (await a.request('/api/v1/openapi.json')).json());
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths)).toContain('/tasks/{id}/close');
    expect(Object.keys(spec.paths)).toContain('/sections');
    const html = await (await a.request('/api/v1/docs')).text();
    expect(html).toContain('<h1>Todontist API</h1>');
    expect(html).not.toContain('<script');
  });

  it('API tokens can’t reach integration settings or the importer', async () => {
    const { call } = setup();
    expect((await call('GET', '/feeds')).status).toBe(403);
    expect((await call('GET', '/webhooks')).status).toBe(403);
    expect((await call('POST', '/import/todoist', { token: 'x'.repeat(20) })).status).toBe(403);
  });
});
