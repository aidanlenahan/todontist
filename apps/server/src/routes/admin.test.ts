import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { MIGRATIONS } from '../db/migrations.js';
import { WIPE_PHRASE } from './admin.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-admin-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  const a = createApp(config, { db: openDatabase(path.join(dataDir, 'todontist.db')) });
  let n = 0;
  const run = (type: string, args: Record<string, unknown>, tempId?: string) =>
    loose(a.engine.sync({ commands: [{ type, args, tempId, uuid: `u${n++}` }] }));
  const req = async (p: string, init?: RequestInit) => {
    const r = await a.request(`/api/v1${p}`, init);
    return {
      status: r.status,
      body: loose(r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer()),
    };
  };
  const post = (p: string, body?: unknown) =>
    req(p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
  const read = (token = '*') =>
    loose(a.engine.sync({ syncToken: token, resourceTypes: ['tasks', 'projects'] }));
  const taskNames = () => (read().tasks as { content: string }[]).map((t) => t.content).sort();
  return { a, dataDir, run, req, post, read, taskNames };
}

describe('API tokens', () => {
  it('creates, authenticates, lists without the secret, and revokes', async () => {
    const { req, post } = setup();
    const created = await post('/tokens', { name: 'scripts' });
    expect(created.status).toBe(201);
    const token: string = created.body.token;
    expect(token).toMatch(/^tdt_/);

    const listed = await req('/tokens');
    expect(listed.body.tokens).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(token);

    const auth = { headers: { authorization: `Bearer ${token}` } };
    const me = await req('/me', auth);
    expect(me.body.identity.kind).toBe('token');
    // A token can't manage tokens, backups or data.
    expect((await req('/tokens', auth)).status).toBe(403);
    expect((await req('/backups', auth)).status).toBe(403);
    expect((await req('/me', { headers: { authorization: 'Bearer tdt_nope' } })).status).toBe(401);

    expect((await req(`/tokens/${created.body.info.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await req('/me', auth)).status).toBe(401);
  });
});

describe('backups', () => {
  it('takes, lists and downloads a backup', async () => {
    const { req, post } = setup();
    const made = await post('/backups');
    expect(made.status).toBe(201);
    expect(made.body.backup.kind).toBe('manual');
    const list = await req('/backups');
    expect(list.body.backups.map((b: { name: string }) => b.name)).toContain(made.body.backup.name);
    const file = await req(`/backups/${made.body.backup.name}`);
    expect(file.status).toBe(200);
    expect(
      Buffer.from(file.body as ArrayBuffer)
        .subarray(0, 15)
        .toString(),
    ).toBe('SQLite format 3');
    expect((await req('/backups/..%2Ftodontist.db')).status).toBe(404);
  });

  it('restores a backup and makes devices resync', async () => {
    const { run, req, post, read, taskNames } = setup();
    run('task_add', { content: 'Keep me' });
    const made = await post('/backups');
    const file = Buffer.from((await req(`/backups/${made.body.backup.name}`)).body as ArrayBuffer);

    run('task_add', { content: 'Added after the backup' });
    const oldToken: string = read().syncToken;
    expect(taskNames()).toEqual(['Added after the backup', 'Keep me']);

    const restored = await req('/backups/restore', { method: 'POST', body: file });
    expect(restored.status).toBe(200);
    expect(restored.body.tasks).toBe(1);
    expect(taskNames()).toEqual(['Keep me']);
    // A device's old token now gets a full sync.
    const after = read(oldToken);
    expect(after.fullSync).toBe(true);
    expect(after.syncToken).toContain('.');
    // …and the new token works incrementally.
    expect(read(after.syncToken).fullSync).toBe(false);
    // A safety backup of what was replaced.
    expect((await req('/backups')).body.backups.map((b: { kind: string }) => b.kind)).toContain(
      'before-restore',
    );
    // Still writable, and search still works.
    run('task_add', { content: 'New after restore' });
    expect(taskNames()).toContain('New after restore');
  });

  it('restores a backup from another install (different owner)', async () => {
    const other = setup();
    other.run('task_add', { content: 'From elsewhere' });
    const made = await other.post('/backups');
    const file = Buffer.from((await other.req(`/backups/${made.body.backup.name}`)).body as ArrayBuffer);

    const mine = setup();
    expect((await mine.req('/backups/restore', { method: 'POST', body: file })).status).toBe(200);
    expect(mine.taskNames()).toEqual(['From elsewhere']);
  });

  it('refuses files that are not backups, or from a newer version', async () => {
    const { req, dataDir, taskNames, run } = setup();
    run('task_add', { content: 'Untouched' });
    const junk = await req('/backups/restore', { method: 'POST', body: 'hello' });
    expect(junk.status).toBe(400);

    const newer = path.join(dataDir, 'newer.db');
    const d = new Database(newer);
    d.exec(
      'CREATE TABLE tasks (id TEXT); CREATE TABLE projects (id TEXT); CREATE TABLE settings (id TEXT); CREATE TABLE users (id TEXT);',
    );
    d.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    d.close();
    const r = await req('/backups/restore', { method: 'POST', body: readFileSync(newer) });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/newer/);
    expect(taskNames()).toEqual(['Untouched']);
  });
});

describe('export', () => {
  it('exports everything, completed tasks included, without internals', async () => {
    const { run, req } = setup();
    const id = run('task_add', { content: 'Done one' }, 'a').tempIdMapping.a;
    run('task_add', { content: 'Open one' });
    run('task_complete', { id });
    const r = await req('/data/export');
    expect(r.status).toBe(200);
    const data = r.body;
    expect(data.tasks.map((t: { content: string }) => t.content).sort()).toEqual(['Done one', 'Open one']);
    expect(data.projects[0].name).toBe('Inbox');
    expect(data.tasks[0].seq).toBeUndefined();
    expect(data.settings.timezone).toBeDefined();
  });
});

describe('wipe', () => {
  it('needs the phrase, keeps a safety backup and leaves an empty Inbox', async () => {
    const { post, req, run, read, taskNames } = setup();
    run('task_add', { content: 'Gone soon' });
    run('project_add', { name: 'Work' });
    expect((await post('/data/wipe', { confirm: 'yes' })).status).toBe(400);
    const oldToken: string = read().syncToken;
    const r = await post('/data/wipe', { confirm: WIPE_PHRASE });
    expect(r.status).toBe(200);
    expect(taskNames()).toEqual([]);
    const projects = read().projects as { name: string; isInbox: boolean }[];
    expect(projects.map((p) => p.name)).toEqual(['Inbox']);
    expect(read(oldToken).fullSync).toBe(true);
    expect((await req('/backups')).body.backups.map((b: { kind: string }) => b.kind)).toContain(
      'before-wipe',
    );
  });
});
