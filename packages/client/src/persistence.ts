import type { CommandError, CommandType } from '@todontist/sync';
import { applyChanges, emptyState, type DataState, type ResponseChanges } from './state.js';

/** A command waiting to be sent. Order is `seq`. */
export interface PendingCommand {
  seq: number;
  uuid: string;
  type: CommandType;
  args: Record<string, unknown>;
  tempId?: string;
  /** Epoch ms before which it is held back (the undo grace period for deletes). */
  holdUntil?: number;
  createdAt: string;
}

/** A command the server refused; its optimistic effect has been rolled back. */
export interface CommandFailure {
  uuid: string;
  type: CommandType;
  args: Record<string, unknown>;
  error: CommandError;
  at: string;
}

export interface StoredData {
  /** Confirmed server state (pending commands are not applied). */
  state: DataState;
  /** "*" until the first sync. */
  syncToken: string;
  pending: PendingCommand[];
  idMap: Record<string, string>;
  failures: CommandFailure[];
}

/** Where the client keeps its data between sessions (IndexedDB in the browser). */
export interface Persistence {
  load(): Promise<StoredData>;
  /** Stores a sync response's changes and the new token, atomically. */
  saveResponse(changes: ResponseChanges, syncToken: string): Promise<void>;
  putPending(cmds: PendingCommand[]): Promise<void>;
  removePending(uuids: string[]): Promise<void>;
  putIdMap(map: Record<string, string>): Promise<void>;
  putFailures(failures: CommandFailure[]): Promise<void>;
  /** Forget everything (sign-out or "Resync everything" after a restore). */
  clear(options?: { keepPending?: boolean }): Promise<void>;
}

/** In-memory persistence for tests and environments without IndexedDB. */
export class MemoryPersistence implements Persistence {
  data: StoredData = { state: emptyState(), syncToken: '*', pending: [], idMap: {}, failures: [] };

  async load(): Promise<StoredData> {
    return structuredClone(this.data);
  }
  async saveResponse(changes: ResponseChanges, syncToken: string): Promise<void> {
    this.data.state = applyChanges(this.data.state, structuredClone(changes));
    this.data.syncToken = syncToken;
  }
  async putPending(cmds: PendingCommand[]): Promise<void> {
    const byUuid = new Map(this.data.pending.map((c) => [c.uuid, c]));
    for (const c of cmds) byUuid.set(c.uuid, structuredClone(c));
    this.data.pending = [...byUuid.values()].sort((a, b) => a.seq - b.seq);
  }
  async removePending(uuids: string[]): Promise<void> {
    const drop = new Set(uuids);
    this.data.pending = this.data.pending.filter((c) => !drop.has(c.uuid));
  }
  async putIdMap(map: Record<string, string>): Promise<void> {
    Object.assign(this.data.idMap, map);
  }
  async putFailures(failures: CommandFailure[]): Promise<void> {
    this.data.failures = structuredClone(failures);
  }
  async clear(options: { keepPending?: boolean } = {}): Promise<void> {
    this.data = {
      state: emptyState(),
      syncToken: '*',
      pending: options.keepPending ? this.data.pending : [],
      idMap: options.keepPending ? this.data.idMap : {},
      failures: [],
    };
  }
}
