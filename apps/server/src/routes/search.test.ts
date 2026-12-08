import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { ftsQuery } from './search.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-search-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  const a = createApp(config, { db: openDatabase(':memory:') });
  let n = 0;
  const run = (type: string, args: Record<string, unknown>, tempId?: string) =>
    loose(a.engine.sync({ commands: [{ type, args, tempId, uuid: `u${n++}` }] }));
  const search = async (q: string) =>
    loose(await (await a.request(`/api/v1/search?q=${encodeURIComponent(q)}`)).json());
  return { run, search };
}

describe('search', () => {
  it('builds prefix queries and ignores punctuation', () => {
    expect(ftsQuery('buy mi')).toBe('"buy"* "mi"*');
    expect(ftsQuery(' "drop table" -- ')).toBe('"drop"* "table"*');
    expect(ftsQuery('!!')).toBeNull();
  });

  it('finds completed tasks and tasks in archived projects, not open ones', async () => {
    const { run, search } = setup();
    const done = run('task_add', { content: 'Renew passport', description: 'Bring the old one' }, 'a')
      .tempIdMapping.a;
    run('task_add', { content: 'Renew library card' });
    run('task_complete', { id: done });
    const p = run('project_add', { name: 'Old house' }, 'p').tempIdMapping.p;
    run('task_add', { content: 'Paint the fence', projectId: p });
    run('project_archive', { id: p });

    expect((await search('renew')).tasks.map((t: { content: string }) => t.content)).toEqual([
      'Renew passport',
    ]);
    expect((await search('old')).tasks.map((t: { content: string }) => t.content)).toEqual([
      'Renew passport',
    ]);
    expect((await search('fen')).tasks.map((t: { content: string }) => t.content)).toEqual([
      'Paint the fence',
    ]);
    expect((await search('house')).projects.map((x: { name: string }) => x.name)).toEqual(['Old house']);
  });

  it('keeps the index in step with edits and ignores accents', async () => {
    const { run, search } = setup();
    const id = run('task_add', { content: 'Café receipts' }, 'a').tempIdMapping.a;
    run('task_complete', { id });
    expect((await search('cafe')).tasks).toHaveLength(1);
    run('task_update', { id, content: 'Restaurant receipts' });
    expect((await search('cafe')).tasks).toHaveLength(0);
    expect((await search('restaurant')).tasks).toHaveLength(1);
    expect((await search('')).tasks).toEqual([]);
  });
});
