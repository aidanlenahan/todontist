import { expect } from 'vitest';
import type { Task } from '@todontist/core';
import type { CommandError, SyncResponse } from '@todontist/sync';
import { ensureOwner, openDatabase } from '../db/database.js';
import { SyncEngine, type SyncEngineOptions } from './engine.js';

type Cmd = { type: string; args: Record<string, unknown>; tempId?: string; uuid?: string };

export function setup(opts: SyncEngineOptions = {}) {
  const db = openDatabase(':memory:');
  const ownerId = ensureOwner(db);
  const engine = new SyncEngine(db, ownerId, opts);
  let n = 0;

  /** Runs commands in one request; returns statuses in order plus the response. */
  const batch = (cmds: Cmd[], extra: Record<string, unknown> = { resourceTypes: [] }) => {
    const withIds = cmds.map((c) => ({ ...c, uuid: c.uuid ?? `uuid-${++n}` }));
    const res = engine.sync({ ...extra, commands: withIds });
    return { res, statuses: withIds.map((c) => res.syncStatus[c.uuid]!) };
  };

  /** Runs one command and asserts it succeeded; returns the created id, if any. */
  const ok = (type: string, args: Record<string, unknown> = {}): string => {
    const tempId = `tmp-${++n}`;
    const { res, statuses } = batch([{ type, args, tempId }]);
    expect(statuses[0]).toBe('ok');
    return res.tempIdMapping[tempId] ?? '';
  };

  /** Runs one command and asserts it failed; returns the error. */
  const fail = (type: string, args: Record<string, unknown> = {}): CommandError => {
    const { statuses } = batch([{ type, args }]);
    expect(statuses[0]).not.toBe('ok');
    return statuses[0] as CommandError;
  };

  const full = (): SyncResponse => engine.sync({});
  const task = (id: string) =>
    db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown>;
  const activeTasks = (): Task[] => full().tasks!;
  const inboxId = () => full().projects!.find((p) => p.isInbox)!.id;

  return { db, ownerId, engine, batch, ok, fail, full, task, activeTasks, inboxId };
}
