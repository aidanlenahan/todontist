import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { dailyBackup } from '../db/backups.js';
import { openDatabase } from '../db/database.js';

/** Test-only: response bodies are checked by assertions, not types. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function app() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-http-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  return createApp(config, { db: openDatabase(':memory:') });
}

const post = (a: ReturnType<typeof app>, body: unknown) =>
  a.request('/api/v1/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('HTTP API', () => {
  it('POST /sync runs commands and returns state', async () => {
    const a = app();
    const res = await post(a, {
      commands: [{ type: 'task_add', uuid: 'u1', tempId: 't1', args: { content: 'Buy milk' } }],
    });
    expect(res.status).toBe(200);
    const body = await res.json().then(loose);
    expect(body.syncStatus).toEqual({ u1: 'ok' });
    expect(body.tasks).toEqual([expect.objectContaining({ id: body.tempIdMapping.t1, content: 'Buy milk' })]);
  });

  it('POST /sync rejects malformed requests with 400', async () => {
    const a = app();
    expect((await post(a, { commands: 'nope' })).status).toBe(400);
    const raw = await a.request('/api/v1/sync', { method: 'POST', body: '{not json' });
    expect(raw.status).toBe(400);
  });

  it('lists completed tasks and activity with cursors', async () => {
    const a = app();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await (
        await post(a, {
          commands: [{ type: 'task_add', uuid: `a${i}`, tempId: `t${i}`, args: { content: `t${i}` } }],
        })
      )
        .json()
        .then(loose);
      ids.push(r.tempIdMapping[`t${i}`]);
    }
    await post(a, { commands: ids.map((id, i) => ({ type: 'task_complete', uuid: `c${i}`, args: { id } })) });

    const page1 = await (await a.request('/api/v1/tasks/completed?limit=2')).json().then(loose);
    expect(page1.results).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = await (
      await a.request(`/api/v1/tasks/completed?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`)
    )
      .json()
      .then(loose);
    expect(page2.results).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const objects = await (await a.request('/api/v1/tasks/completed/objects')).json().then(loose);
    expect(objects.results).toHaveLength(3);

    const activity = await (await a.request('/api/v1/activity?eventType=completed')).json().then(loose);
    expect(activity.results).toHaveLength(3);
    expect(activity.results[0]).toMatchObject({ objectType: 'task', eventType: 'completed' });
  });

  it('stores uploads and serves them safely', async () => {
    const a = app();
    const form = new FormData();
    form.append('file', new File(['<script>alert(1)</script>'], '../../evil.html', { type: 'text/html' }));
    const up = await a.request('/api/v1/uploads', { method: 'POST', body: form });
    expect(up.status).toBe(201);
    const att = await up.json().then(loose);
    expect(att.fileName).toBe('.._.._evil.html');

    const got = await a.request(att.url);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('application/octet-stream');
    expect(got.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
    expect(await got.text()).toBe('<script>alert(1)</script>');

    // Byte ranges (Safari needs them to play audio and video).
    const part = (range: string) => a.request(att.url, { headers: { range } });
    const first = await part('bytes=0-1');
    expect([first.status, first.headers.get('content-range'), await first.text()]).toEqual([
      206,
      'bytes 0-1/25',
      '<s',
    ]);
    expect(await (await part('bytes=-7')).text()).toBe('script>');
    expect(await (await part('bytes=17-')).text()).toBe('/script>');
    expect((await part('bytes=25-')).status).toBe(416);
    expect((await part('bytes=0-1,3-4')).status).toBe(200);

    const sync = await post(a, {
      commands: [
        { type: 'task_add', uuid: 'x', tempId: 't', args: { content: 'with file' } },
        { type: 'comment_add', uuid: 'y', args: { taskId: 't', attachment: att } },
      ],
    });
    expect((await sync.json().then(loose)).syncStatus).toEqual({ x: 'ok', y: 'ok' });

    expect((await a.request('/api/v1/uploads/../../etc/passwd')).status).toBe(404);
    expect((await a.request('/api/v1/uploads/01ARZ3NDEKTSV4RRFFQ69G5FAV/x')).status).toBe(404);
  });

  it('serves images inline', async () => {
    const a = app();
    const form = new FormData();
    form.append('file', new File([new Uint8Array([137, 80, 78, 71])], 'pic.png', { type: 'image/png' }));
    const att = await (await a.request('/api/v1/uploads', { method: 'POST', body: form })).json().then(loose);
    const got = await a.request(att.url);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('content-disposition')).toMatch(/^inline;/);
  });
});

describe('backups', () => {
  it('takes one backup per day and keeps the newest N', async () => {
    const db = openDatabase(':memory:');
    db.exec('CREATE TABLE IF NOT EXISTS probe (x)');
    const dir = mkdtempSync(path.join(tmpdir(), 'todontist-bak-'));
    const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12));
    expect(await dailyBackup(db, dir, day(1), 3)).toMatch(/todontist-2026-12-01\.db$/);
    expect(await dailyBackup(db, dir, day(1), 3)).toBeNull();
    for (const d of [2, 3, 4, 5]) await dailyBackup(db, dir, day(d), 3);
    expect(readdirSync(dir).sort()).toEqual([
      'todontist-2026-12-03.db',
      'todontist-2026-12-04.db',
      'todontist-2026-12-05.db',
    ]);
    const restored = openDatabase(path.join(dir, 'todontist-2026-12-05.db'));
    expect(restored.prepare(`SELECT name FROM sqlite_master WHERE name = 'probe'`).get()).toEqual({
      name: 'probe',
    });
  });
});
