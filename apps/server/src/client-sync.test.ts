/**
 * End-to-end: the browser sync client (packages/client) against the real sync engine, in-process.
 * Covers offline queues, temp ids, lost responses, server refusals, undo and background flushes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccessSessionExpiredError,
  flushQueue,
  MemoryPersistence,
  SyncClient,
  SyncRejectedError,
  SyncUnavailableError,
  type Transport,
} from '@todontist/client';
import type { SyncRequest, SyncResponse } from '@todontist/sync';
import { ensureOwner, openDatabase } from './db/database.js';
import { SyncEngine } from './sync/engine.js';

class EngineTransport implements Transport {
  offline = false;
  expired = false;
  /** Process the request but lose the response (like a dropped connection). */
  loseResponse = false;
  /** Answer 400 to requests for which this returns true. */
  reject: ((req: SyncRequest) => boolean) | null = null;
  gate: Promise<void> | null = null;
  requests: SyncRequest[] = [];
  private listeners = new Set<(seq: number) => void>();

  constructor(readonly engine: SyncEngine) {}

  async sync(req: SyncRequest): Promise<SyncResponse> {
    if (this.gate) await this.gate;
    if (this.offline) throw new SyncUnavailableError('offline');
    if (this.expired) throw new AccessSessionExpiredError();
    if (this.reject?.(req)) throw new SyncRejectedError('Bad request', 400);
    this.requests.push(structuredClone(req));
    const res = this.engine.sync(structuredClone(req));
    if (this.loseResponse) {
      this.loseResponse = false;
      throw new SyncUnavailableError('connection reset');
    }
    return structuredClone(res);
  }

  subscribe(fn: (seq: number) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  notify(seq: number) {
    for (const fn of this.listeners) fn(seq);
  }
}

let now = new Date('2026-12-09T15:30:00Z');
const clock = () => now;
const clients: SyncClient[] = [];

function server() {
  const db = openDatabase(':memory:');
  const ownerId = ensureOwner(db);
  const engine = new SyncEngine(db, ownerId, { clock });
  return { db, engine, transport: new EngineTransport(engine) };
}

function client(transport: Transport, persistence = new MemoryPersistence(), extra = {}) {
  const c = new SyncClient({ transport, persistence, clock, debounceMs: 60_000, pollMs: 0, ...extra });
  clients.push(c);
  return { c, persistence };
}

async function waitFor(cond: () => boolean, ms = 2_000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const tasks = (c: SyncClient) => Object.values(c.getSnapshot().state.tasks);
const task = (c: SyncClient, content: string) => tasks(c).find((t) => t.content === content);

afterEach(() => {
  for (const c of clients.splice(0)) c.stop();
  now = new Date('2026-12-09T15:30:00Z');
});

describe('sync client against the real engine', () => {
  it('loads everything on first sync', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    const snap = c.getSnapshot();
    expect(snap.synced).toBe(true);
    expect(snap.status).toBe('idle');
    expect(Object.values(snap.state.projects).map((p) => p.name)).toEqual(['Inbox']);
  });

  it('works offline with temp ids, then syncs to the same state as the server', async () => {
    const { transport, engine } = server();
    const remaps: [string, string][] = [];
    const { c } = client(transport, undefined, { onIdRemap: (t: string, r: string) => remaps.push([t, r]) });
    await c.start();
    transport.offline = true;

    const project = c.dispatch({ type: 'project_add', args: { name: 'Home' } }).ids[0]!;
    const parent = c.dispatch({ type: 'task_add', args: { content: 'Clean', projectId: project } }).ids[0]!;
    c.dispatch({ type: 'task_add', args: { content: 'Kitchen', parentId: parent, labels: ['chores'] } });
    c.dispatch({ type: 'task_update', args: { id: parent, priority: 1 } });
    await c.syncNow();

    // Optimistic state already shows everything
    expect(c.getSnapshot().pendingCount).toBe(4);
    expect(task(c, 'Kitchen')).toMatchObject({ parentId: parent, projectId: project, labels: ['chores'] });
    expect(Object.values(c.getSnapshot().state.labels).map((l) => l.name)).toContain('chores');
    expect(c.getSnapshot().status).not.toBe('idle');

    transport.offline = false;
    await c.retry();
    const snap = c.getSnapshot();
    expect(snap.pendingCount).toBe(0);
    expect(snap.failures).toEqual([]);

    const fresh = engine.sync({});
    const realProject = fresh.projects!.find((p) => p.name === 'Home')!;
    expect(c.resolveId(project)).toBe(realProject.id);
    expect(remaps).toContainEqual([project, realProject.id]);
    expect(Object.keys(snap.state.tasks).sort()).toEqual(fresh.tasks!.map((t) => t.id).sort());
    expect(task(c, 'Clean')).toMatchObject({ projectId: realProject.id, priority: 1 });
    expect(task(c, 'Kitchen')!.parentId).toBe(task(c, 'Clean')!.id);
  });

  it('remaps temp ids for commands queued while the creating request is in flight', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    let open!: () => void;
    transport.gate = new Promise((r) => (open = r));
    const project = c.dispatch({ type: 'project_add', args: { name: 'Work' } }).ids[0]!;
    const running = c.syncNow();
    await new Promise((r) => setTimeout(r, 5));
    c.dispatch({ type: 'task_add', args: { content: 'Report', projectId: project } });
    transport.gate = null;
    open();
    await running;
    await c.syncNow();
    const sent = transport.requests.flatMap((r) => r.commands ?? []).find((x) => x.type === 'task_add')!;
    expect((sent.args as { projectId: string }).projectId).toBe(c.resolveId(project));
    expect(c.resolveId(project)).not.toBe(project);
    expect(task(c, 'Report')!.projectId).toBe(c.resolveId(project));
  });

  it('resends after a lost response without duplicating anything', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Once' } });
    transport.loseResponse = true;
    await c.syncNow();
    expect(c.getSnapshot().pendingCount).toBe(1);
    await c.retry();
    expect(c.getSnapshot().pendingCount).toBe(0);
    expect(engine.sync({}).tasks!.filter((t) => t.content === 'Once')).toHaveLength(1);
    expect(tasks(c).filter((t) => t.content === 'Once')).toHaveLength(1);
  });

  it('rolls back what the server refuses and reports it', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    let parent = c.dispatch({ type: 'task_add', args: { content: 'L0' } }).ids[0]!;
    for (let i = 1; i <= 5; i++) {
      parent = c.dispatch({ type: 'task_add', args: { content: `L${i}`, parentId: parent } }).ids[0]!;
    }
    expect(task(c, 'L5')).toBeDefined(); // optimistic
    await c.syncNow();
    const snap = c.getSnapshot();
    expect(task(c, 'L4')).toBeDefined();
    expect(task(c, 'L5')).toBeUndefined();
    expect(snap.failures).toHaveLength(1);
    expect(snap.failures[0]).toMatchObject({ type: 'task_add', error: { errorTag: 'LIMIT_EXCEEDED' } });
    c.dismissFailures();
    expect(c.getSnapshot().failures).toEqual([]);
  });

  it('finds the bad command when the server rejects a whole request', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    transport.reject = (req) =>
      !!req.commands?.some((x) => (x.args as { content?: string }).content === 'poison');
    c.dispatch([
      { type: 'task_add', args: { content: 'a' } },
      { type: 'task_add', args: { content: 'poison' } },
      { type: 'task_add', args: { content: 'b' } },
    ]);
    await c.syncNow();
    await waitFor(() => c.getSnapshot().pendingCount === 0);
    expect(task(c, 'a')).toBeDefined();
    expect(task(c, 'b')).toBeDefined();
    expect(task(c, 'poison')).toBeUndefined();
    expect(c.getSnapshot().failures.map((f) => f.error.errorTag)).toEqual(['INVALID_COMMAND']);
  });

  it('holds deletes for the undo grace period', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Keep me' } });
    await c.syncNow();
    const id = task(c, 'Keep me')!.id;

    c.dispatch({ type: 'task_delete', args: { id } });
    expect(task(c, 'Keep me')).toBeUndefined();
    await c.syncNow();
    expect(engine.sync({}).tasks!.some((t) => t.id === id)).toBe(true); // not sent yet
    expect(c.getSnapshot().undo).toMatchObject({ label: 'Task deleted' });
    expect(c.undo()).toBe(true);
    expect(task(c, 'Keep me')).toBeDefined();
    expect(c.getSnapshot().pendingCount).toBe(0);

    c.dispatch({ type: 'task_delete', args: { id } });
    now = new Date(now.getTime() + 11_000);
    await c.syncNow();
    expect(engine.sync({}).tasks!.some((t) => t.id === id)).toBe(false);
  });

  it('undoes already-sent changes with inverse commands', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Draft', priority: 3 } });
    await c.syncNow();
    const id = task(c, 'Draft')!.id;
    c.dispatch({ type: 'task_update', args: { id, content: 'Final', priority: 1 } });
    await c.syncNow();
    expect(c.undo()).toBe(true);
    await c.syncNow();
    expect(engine.sync({}).tasks!.find((t) => t.id === id)).toMatchObject({ content: 'Draft', priority: 3 });

    c.dispatch({ type: 'task_close', args: { id } });
    await c.syncNow();
    expect(task(c, 'Draft')!.checked).toBe(true);
    c.undo();
    await c.syncNow();
    expect(task(c, 'Draft')!.checked).toBe(false);
  });

  it('undoes queued changes by dropping them', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Oops' } });
    expect(c.getSnapshot().undo?.label).toBe('Task added');
    c.undo();
    expect(task(c, 'Oops')).toBeUndefined();
    expect(c.getSnapshot().pendingCount).toBe(0);
    expect(c.undo()).toBe(false);
  });

  it('undoes the chosen action, not whatever came after it', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'One' } });
    c.dispatch({ type: 'task_add', args: { content: 'Two' } });
    await c.syncNow();
    const del = c.dispatch({ type: 'task_delete', args: { id: task(c, 'One')!.id } });
    c.dispatch({ type: 'comment_add', args: { taskId: task(c, 'Two')!.id, content: 'note' } });
    expect(c.undo(del.undoId!)).toBe(true);
    expect(task(c, 'One')).toBeDefined();
    expect(c.undo(del.undoId!)).toBe(false); // only once
    await c.syncNow();
    expect(engine.sync({}).comments!.map((x) => x.content)).toEqual(['note']);
  });

  it('undoes an unsent add that later changes were built on', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    const add = c.dispatch({ type: 'task_add', args: { content: 'Parent' } });
    c.dispatch({ type: 'comment_add', args: { taskId: add.ids[0]!, content: 'note' } });
    expect(c.undo(add.undoId!)).toBe(true);
    expect(task(c, 'Parent')).toBeUndefined();
    await c.syncNow();
    expect(c.getSnapshot().failures).toEqual([]);
    expect(engine.sync({}).tasks!.some((t) => t.content === 'Parent')).toBe(false);
  });

  it('advances recurring tasks optimistically exactly like the server', async () => {
    const { transport, engine } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'settings_update', args: { timezone: 'America/New_York' } });
    c.dispatch({
      type: 'task_add',
      args: {
        content: 'Pills',
        due: { date: '2026-12-09T09:00:00', string: 'every day at 9am', isRecurring: true },
      },
    });
    await c.syncNow();
    const id = task(c, 'Pills')!.id;
    c.dispatch({ type: 'task_close', args: { id } });
    const optimistic = task(c, 'Pills')!.due;
    expect(optimistic?.date).toBe('2026-12-10T09:00:00');
    await c.syncNow();
    expect(task(c, 'Pills')!.due).toEqual(optimistic);
    expect(engine.sync({}).tasks!.find((t) => t.id === id)!.due).toEqual(optimistic);
  });

  it('pauses when Access expires and resumes after signing in again', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    transport.expired = true;
    c.dispatch({ type: 'task_add', args: { content: 'Later' } });
    await c.syncNow();
    expect(c.getSnapshot().status).toBe('expired');
    transport.expired = false;
    await c.retry();
    expect(c.getSnapshot()).toMatchObject({ status: 'idle', pendingCount: 0 });
  });

  it('shows offline as soon as the browser says so, then recovers', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    transport.offline = true;
    c.wentOffline();
    expect(c.getSnapshot().status).toBe('offline');
    c.dispatch({ type: 'task_add', args: { content: 'On the train' } });
    expect(c.getSnapshot().pendingCount).toBe(1);
    transport.offline = false;
    await c.retry();
    expect(c.getSnapshot()).toMatchObject({ status: 'idle', pendingCount: 0 });
  });

  it('stays offline when a sync already under way still gets its answer', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    let open = () => {};
    transport.gate = new Promise((r) => (open = r));
    const running = c.syncNow();
    await waitFor(() => c.getSnapshot().status === 'syncing');
    c.wentOffline();
    open();
    await running;
    expect(c.getSnapshot().status).toBe('offline');
    transport.gate = null;
    await c.retry();
    expect(c.getSnapshot().status).toBe('idle');
  });

  it('does not hide an expired sign-in behind offline', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    transport.expired = true;
    c.dispatch({ type: 'task_add', args: { content: 'Later' } });
    await c.syncNow();
    c.wentOffline();
    expect(c.getSnapshot().status).toBe('expired');
  });

  it('keeps data and the queue across restarts', async () => {
    const { transport } = server();
    const { c, persistence } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Synced' } });
    await c.syncNow();
    transport.offline = true;
    c.dispatch({ type: 'task_add', args: { content: 'Queued' } });
    await c.flushPersistence();
    c.stop();

    const { c: again } = client(transport, persistence);
    await again.start();
    expect(task(again, 'Synced')).toBeDefined();
    expect(task(again, 'Queued')).toBeDefined();
    expect(again.getSnapshot().pendingCount).toBe(1);
    transport.offline = false;
    await again.retry();
    expect(again.getSnapshot().pendingCount).toBe(0);
  });

  it('lets the service worker flush the queue while the page is closed', async () => {
    const { transport, engine } = server();
    const { c, persistence } = client(transport);
    await c.start();
    transport.offline = true;
    const p = c.dispatch({ type: 'project_add', args: { name: 'Trip' } }).ids[0]!;
    c.dispatch({ type: 'task_add', args: { content: 'Pack', projectId: p } });
    await c.flushPersistence();
    c.stop();

    transport.offline = false;
    const result = await flushQueue(persistence, transport, clock);
    expect(result).toEqual({ sent: 2, failed: 0, remaining: 0 });
    expect(engine.sync({}).tasks!.find((t) => t.content === 'Pack')).toBeDefined();

    const { c: reopened } = client(transport, persistence);
    await reopened.start();
    expect(reopened.resolveId(p)).not.toBe(p);
    expect(task(reopened, 'Pack')!.projectId).toBe(reopened.resolveId(p));
  });

  it('pulls changes from another device when notified', async () => {
    const { transport } = server();
    const { c: phone } = client(transport);
    const { c: laptop } = client(transport);
    await phone.start();
    await laptop.start();
    phone.dispatch({ type: 'task_add', args: { content: 'From phone' } });
    await phone.syncNow();
    transport.notify(999);
    await waitFor(() => task(laptop, 'From phone') !== undefined);
  });

  it('can throw away local data and download everything again', async () => {
    const { transport } = server();
    const { c } = client(transport);
    await c.start();
    c.dispatch({ type: 'task_add', args: { content: 'Server copy' } });
    await c.syncNow();
    transport.offline = true;
    c.dispatch({ type: 'task_add', args: { content: 'Unsent' } });
    transport.offline = false;
    await c.resyncEverything();
    expect(task(c, 'Server copy')).toBeDefined();
    expect(task(c, 'Unsent')).toBeDefined();
    expect(transport.requests.at(-1)!.syncToken).toBe('*');
  });
});
