import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../server/src/app.js';
import { loadConfig } from '../../server/src/config.js';
import { openDatabase } from '../../server/src/db/database.js';
import { createToken } from '../../server/src/db/tokens.js';
import { createApi } from '../src/api.js';
import { registerTools } from '../src/tools.js';

async function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-mcp-'));
  const app = createApp(loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' }), {
    db: openDatabase(':memory:'),
  });
  const owner = (app.db.prepare('SELECT id FROM users').get() as { id: string }).id;
  const { token } = createToken(app.db, owner, 'mcp');
  const fetchImpl = ((url: string, init: RequestInit) =>
    app.request(url.replace('http://todo.test', ''), init)) as unknown as typeof fetch;
  const server = new McpServer({ name: 'todontist', version: 'test' });
  registerTools(server, createApi({ url: 'http://todo.test', token, fetchImpl }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
  };
  return { client, call };
}

describe('MCP server', () => {
  it('lists its tools', async () => {
    const { client } = await setup();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'add_comment',
      'add_project',
      'add_section',
      'add_task',
      'complete_task',
      'completed_tasks',
      'delete_task',
      'get_task',
      'list_labels_and_filters',
      'list_projects',
      'list_tasks',
      'productivity',
      'reopen_task',
      'update_task',
    ]);
  });

  it('adds, lists, changes, comments on and completes tasks', async () => {
    const { call } = await setup();
    const added = await call('add_task', { text: 'Call Sam tomorrow p1 @calls' });
    expect(added.text).toMatch(/^Added \[(\w+)\] Call Sam — due \d{4}-\d{2}-\d{2} · p1 · @calls · #Inbox$/);
    const id = /\[(\w+)\]/.exec(added.text)![1]!;
    expect((await call('list_tasks', { filter: '@calls' })).text).toContain('Call Sam');
    expect((await call('list_tasks', { filter: 'p4' })).text).toBe('No matching tasks.');
    expect((await call('update_task', { id, dueString: '' })).text).not.toContain('due');
    await call('add_comment', { id, content: 'Voicemail' });
    expect((await call('get_task', { id })).text).toContain('Voicemail');
    expect((await call('complete_task', { id })).text).toMatch(/^Completed/);
    expect((await call('completed_tasks')).text).toContain('Call Sam #Inbox');
    expect((await call('productivity')).text).toMatch(/^Today: 1\//);
    expect((await call('list_projects')).text).toMatch(/\] Inbox/);
  });

  it('adds a project with sections, in order, and puts a task in one', async () => {
    const { call } = await setup();
    const project = await call('add_project', { name: 'To Consume', color: 'green', viewStyle: 'board' });
    expect(project.text).toMatch(/^Added project \[\w+\] To Consume$/);
    const projectId = /\[(\w+)\]/.exec(project.text)![1]!;
    const books = await call('add_section', { projectId, name: 'Books' });
    expect(books.text).toMatch(/^Added section \[\w+\] Books$/);
    const booksId = /\[(\w+)\]/.exec(books.text)![1]!;
    await call('add_section', { projectId, name: 'Films' });
    const child = await call('add_project', { name: 'Later', parentId: projectId });
    expect(child.isError).toBe(false);

    const list = (await call('list_projects')).text;
    expect(list).toMatch(/\] To Consume\n {4}section \[\w+\] Books\n {4}section \[\w+\] Films/);
    expect(list).toContain('Later (in To Consume)');

    const task = await call('add_task', { content: 'Dune', sectionId: booksId });
    expect(task.text).toContain('Dune — #To Consume');
  });

  it('refuses an unknown project or an empty name', async () => {
    const { call } = await setup();
    const { text } = await call('add_project', { name: 'Home' });
    const projectId = /\[(\w+)\]/.exec(text)![1]!;
    const before = (await call('list_projects')).text;
    for (const [tool, args, message] of [
      ['add_project', { name: '  ' }, 'name'],
      ['add_project', { name: 'Child', parentId: 'nope' }, 'Project not found'],
      ['add_section', { projectId, name: '  ' }, 'name'],
      ['add_section', { projectId: 'nope', name: 'Books' }, 'Project not found'],
    ] as const) {
      const r = await call(tool, args);
      expect(r.isError).toBe(true);
      expect(r.text).toContain(message);
    }
    expect((await call('list_projects')).text).toBe(before);
  });

  it('reports API errors as tool errors', async () => {
    const { call } = await setup();
    const r = await call('get_task', { id: 'nope' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No such task');
  });
});
