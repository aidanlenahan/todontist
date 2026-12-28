/**
 * The offline-first sync client. The UI reads `getSnapshot().state` (server state with every pending
 * command applied on top) and changes data only through `dispatch`. Commands are applied locally at
 * once, stored in the queue, and sent in order; after each server response the client rebases:
 * confirmed server state + whatever is still pending.
 */
import { ulid } from '@todontist/core';
import { RESOURCE_TYPES, type CommandType } from '@todontist/sync';
import type { CommandFailure, PendingCommand, Persistence } from './persistence.js';
import { applyCommand, type NewCommand } from './reducer.js';
import { remapIds, sendable, sendBatch } from './send.js';
import { applyChanges, emptyState, responseChanges, type DataState } from './state.js';
import { AccessSessionExpiredError, SyncRejectedError, type Transport } from './transport.js';
import { DELETE_TYPES, inverseOf, undoLabel, type UndoEntry } from './undo.js';

export type SyncStatus = 'starting' | 'idle' | 'syncing' | 'offline' | 'expired' | 'error';

export interface ClientSnapshot {
  /** What the UI shows: server state plus pending commands. */
  state: DataState;
  status: SyncStatus;
  statusMessage: string | null;
  pendingCount: number;
  lastSyncAt: string | null;
  failures: CommandFailure[];
  undo: { id: string; label: string } | null;
  /** Local data has been loaded (it may still be empty before the first sync). */
  ready: boolean;
  /** At least one sync has completed since the data was last cleared. */
  synced: boolean;
}

export interface SyncClientOptions {
  transport: Transport;
  persistence: Persistence;
  clock?: () => Date;
  /** Wait this long after a change before sending, to batch quick edits (default 250 ms). */
  debounceMs?: number;
  /** Poll while running even without live events (default 60 s; 0 = off). */
  pollMs?: number;
  /** Deletes are held back this long so Undo can cancel them (default 10 s). */
  undoGraceMs?: number;
  /** Retry delay cap after network failures (default 60 s). */
  maxBackoffMs?: number;
  /** A temp id got its real id (e.g. to fix the URL). */
  onIdRemap?: (tempId: string, realId: string) => void;
  /** Sending failed for lack of network; e.g. register a background sync. */
  onOffline?: () => void;
}

const CREATES = new Set<CommandType>([
  'task_add',
  'task_duplicate',
  'project_add',
  'project_duplicate',
  'section_add',
  'section_duplicate',
  'label_add',
  'filter_add',
  'reminder_add',
  'comment_add',
  'view_options_set',
]);

const MAX_UNDO = 50;

export interface DispatchOptions {
  /** Record for undo (default true); a string sets the toast label. */
  undo?: boolean | string;
}

export class SyncClient {
  private server: DataState = emptyState();
  private optimistic: DataState = emptyState();
  private token = '*';
  private pending: PendingCommand[] = [];
  private idMap: Record<string, string> = {};
  private failures: CommandFailure[] = [];
  private seq = 0;
  private status: SyncStatus = 'starting';
  private statusMessage: string | null = null;
  private lastSyncAt: string | null = null;
  private ready = false;
  private synced = false;
  private undoStack: UndoEntry[] = [];
  private inflight = new Set<string>();
  private running: Promise<void> | null = null;
  private again = false;
  private isolate = false;
  /** The browser went offline during the current sync, so its success doesn't mean we're online. */
  private droppedMidSync = false;
  private backoffMs = 0;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private unsubscribeEvents: (() => void) | undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private snapshot!: ClientSnapshot;
  private stopped = false;

  constructor(private readonly opts: SyncClientOptions) {
    this.updateSnapshot();
  }

  private get now(): Date {
    return this.opts.clock?.() ?? new Date();
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Loads local data, then syncs and keeps syncing. */
  async start(): Promise<void> {
    this.stopped = false;
    const stored = await this.opts.persistence.load();
    this.server = stored.state;
    this.token = stored.syncToken;
    this.pending = stored.pending.sort((a, b) => a.seq - b.seq);
    this.idMap = stored.idMap;
    this.failures = stored.failures;
    this.seq = Math.max(0, ...this.pending.map((c) => c.seq));
    this.synced = this.token !== '*';
    this.ready = true;
    this.rebase();
    this.unsubscribeEvents = this.opts.transport.subscribe?.((seq) => {
      // Tokens are "<seq>" or "<epoch>.<seq>"; a negative seq means "data replaced, resync".
      const mine = Number(this.token.slice(this.token.lastIndexOf('.') + 1));
      if (seq < 0 || !(seq <= mine)) this.schedule(0);
    });
    const pollMs = this.opts.pollMs ?? 60_000;
    if (pollMs > 0) this.pollTimer = setInterval(() => this.schedule(0), pollMs);
    this.scheduleHeld();
    await this.syncNow();
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribeEvents?.();
    clearInterval(this.pollTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Resolves once queued writes have reached local storage (for tests and page unload). */
  flushPersistence(): Promise<void> {
    return this.persistChain;
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): ClientSnapshot => this.snapshot;

  /** The real id for an id that may be a temp id that has since been confirmed. */
  resolveId(id: string): string {
    return this.idMap[id] ?? id;
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  /**
   * Applies commands locally and queues them. Returns their uuids and the ids of created objects
   * (temp ids until the server confirms them; see onIdRemap / resolveId). Pass `undoId` to undo()
   * to revert exactly this action, whatever came after it.
   */
  dispatch(
    input: NewCommand | NewCommand[],
    options: DispatchOptions = {},
  ): { uuids: string[]; ids: (string | undefined)[]; undoId: string | null } {
    const cmds = Array.isArray(input) ? input : [input];
    const nowDate = this.now;
    const now = nowDate.toISOString();
    const grace = this.opts.undoGraceMs ?? 10_000;
    const undoable = options.undo !== false;
    const uuids: string[] = [];
    const ids: (string | undefined)[] = [];
    let inverse: NewCommand[] | null = [];
    const queued: PendingCommand[] = [];

    for (const raw of cmds) {
      const c = { ...raw, args: this.resolveArgs(raw.args as Record<string, unknown>) } as NewCommand;
      const tempId = c.tempId ?? (CREATES.has(c.type) ? ulid() : undefined);
      const pc: PendingCommand = {
        seq: ++this.seq,
        uuid: ulid(),
        type: c.type,
        args: c.args as Record<string, unknown>,
        createdAt: now,
        ...(tempId ? { tempId } : {}),
        ...(undoable && grace > 0 && DELETE_TYPES.has(c.type)
          ? { holdUntil: nowDate.getTime() + grace }
          : {}),
      };
      if (undoable && inverse) {
        const inv = inverseOf(this.optimistic, { ...c, ...(tempId ? { tempId } : {}) });
        inverse = inv === null ? null : [...inv, ...inverse]; // reverse order
      }
      this.optimistic = applyCommand(this.optimistic, pc, now);
      this.pending.push(pc);
      queued.push(pc);
      uuids.push(pc.uuid);
      ids.push(tempId ?? (c.args as { id?: string }).id);
    }

    const undoId = undoable ? uuids[0]! : null;
    if (undoId) {
      const label = typeof options.undo === 'string' ? options.undo : undoLabel(cmds);
      this.undoStack.push({ id: undoId, label, uuids, inverse });
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    }
    this.persist(() => this.opts.persistence.putPending(queued));
    this.updateSnapshot();
    if (queued.some((c) => c.holdUntil)) this.scheduleHeld();
    this.schedule(this.opts.debounceMs ?? 250);
    return { uuids, ids, undoId };
  }

  /**
   * Reverts the action with this id (from dispatch), or the most recent one. Returns false if there
   * was nothing (or it can't be undone).
   */
  undo(id?: string): boolean {
    const at = id ? this.undoStack.findIndex((e) => e.id === id) : this.undoStack.length - 1;
    const [entry] = at < 0 ? [] : this.undoStack.splice(at, 1);
    if (!entry) return false;
    const queued = entry.uuids.every((u) => this.pending.some((c) => c.uuid === u) && !this.inflight.has(u));
    if (queued && !(entry.inverse && this.isBuiltOn(entry.uuids))) {
      const drop = new Set(entry.uuids);
      this.pending = this.pending.filter((c) => !drop.has(c.uuid));
      this.persist(() => this.opts.persistence.removePending(entry.uuids));
      this.rebase();
      return true;
    }
    if (!entry.inverse) {
      this.updateSnapshot();
      return false;
    }
    if (entry.inverse.length) this.dispatch(entry.inverse, { undo: false });
    else this.updateSnapshot();
    return true;
  }

  /** Whether a later queued command uses something these commands created (then it can't be dropped). */
  private isBuiltOn(uuids: string[]): boolean {
    const own = new Set(uuids);
    const made = this.pending.filter((c) => own.has(c.uuid) && c.tempId).map((c) => c.tempId!);
    if (!made.length) return false;
    return this.pending.some((c) => {
      if (own.has(c.uuid)) return false;
      const args = JSON.stringify(c.args);
      return made.some((id) => args.includes(id));
    });
  }

  dismissFailures(): void {
    this.failures = [];
    this.persist(() => this.opts.persistence.putFailures([]));
    this.updateSnapshot();
  }

  // ── Syncing ───────────────────────────────────────────────────────────────

  /** Sends what's queued and pulls changes. Concurrent calls share one run. */
  syncNow(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.clearTimer('sync');
    this.running = this.runSync().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Throws away local server state and downloads everything again (pending changes are kept). */
  async resyncEverything(): Promise<void> {
    await this.persistChain;
    this.token = '*';
    this.server = emptyState();
    this.synced = false;
    this.persist(() => this.opts.persistence.clear({ keepPending: true }));
    this.rebase();
    await this.syncNow();
  }

  /** After the user signed in again (Access), or to retry right away. */
  retry(): Promise<void> {
    this.backoffMs = 0;
    this.setStatus('idle');
    return this.syncNow();
  }

  /** The browser lost its connection: say so now, not at the next failed sync. */
  wentOffline(): void {
    if (this.status === 'expired') return;
    this.droppedMidSync = true;
    this.setStatus('offline');
    if (this.pending.length) this.opts.onOffline?.();
  }

  private async runSync(): Promise<void> {
    do {
      this.again = false;
      await this.persistChain;
      const nowDate = this.now;
      const batch = sendable(this.pending, nowDate.getTime(), this.isolate ? 1 : undefined);
      for (const c of batch) this.inflight.add(c.uuid);
      this.droppedMidSync = false;
      this.setStatus('syncing');
      let result: Awaited<ReturnType<typeof sendBatch>>;
      try {
        result = await sendBatch(
          this.opts.transport,
          batch,
          this.token,
          [...RESOURCE_TYPES],
          nowDate.toISOString(),
        );
      } catch (e) {
        if (this.handleSendError(e, batch)) {
          this.again = true;
          continue;
        }
        return;
      } finally {
        this.inflight.clear();
      }
      if (this.stopped) return;
      this.backoffMs = 0;
      if (batch.length > 0) this.isolate = false;
      this.applyResult(result);
      if (sendable(this.pending, this.now.getTime()).length > 0) this.again = true;
    } while (this.again && !this.stopped);
  }

  private applyResult(r: Awaited<ReturnType<typeof sendBatch>>): void {
    const changes = responseChanges(r.response);
    this.server = applyChanges(this.server, changes);
    this.token = r.response.syncToken;
    const done = new Set(r.done);
    this.pending = this.pending.filter((c) => !done.has(c.uuid));
    if (r.failures.length) this.failures = [...this.failures, ...r.failures].slice(-50);

    const fresh = Object.entries(r.idMap).filter(([t, real]) => this.idMap[t] !== real);
    let remapped: PendingCommand[] = [];
    if (fresh.length) {
      Object.assign(this.idMap, r.idMap);
      remapped = remapIds(this.pending, r.idMap);
      const byUuid = new Map(remapped.map((c) => [c.uuid, c]));
      this.pending = this.pending.map((c) => byUuid.get(c.uuid) ?? c);
    }

    const token = this.token;
    const failures = this.failures;
    const idMap = { ...this.idMap };
    const rows = Object.values(changes.put).reduce((n, list) => n + (list?.length ?? 0), 0);
    this.persist(async () => {
      const p = this.opts.persistence;
      // Saving thousands of rows blocks the page for a while: let the new data draw first.
      if (rows > 1000) await new Promise((r) => setTimeout(r, 50));
      await p.saveResponse(changes, token);
      if (r.done.length) await p.removePending(r.done);
      if (remapped.length) await p.putPending(remapped);
      if (fresh.length) await p.putIdMap(idMap);
      if (r.failures.length) await p.putFailures(failures);
    });
    this.lastSyncAt = this.now.toISOString();
    this.synced = true;
    this.status = this.droppedMidSync ? 'offline' : 'idle';
    this.statusMessage = null;
    this.rebase();
    for (const [tempId, realId] of fresh) this.opts.onIdRemap?.(tempId, realId);
  }

  /** Returns true to try again right away. */
  private handleSendError(e: unknown, batch: PendingCommand[]): boolean {
    if (e instanceof AccessSessionExpiredError) {
      this.setStatus('expired', 'Your sign-in expired');
      return false; // wait for retry() after the user signs in again
    }
    if (e instanceof SyncRejectedError) {
      if (batch.length > 1) {
        // Find the culprit by sending one at a time.
        this.isolate = true;
        return true;
      }
      if (batch.length === 1) {
        const c = batch[0]!;
        this.pending = this.pending.filter((p) => p.uuid !== c.uuid);
        this.failures = [
          ...this.failures,
          {
            uuid: c.uuid,
            type: c.type,
            args: c.args,
            error: { errorTag: 'INVALID_COMMAND', error: e.message, httpCode: e.status },
            at: this.now.toISOString(),
          },
        ];
        const failures = this.failures;
        this.persist(async () => {
          await this.opts.persistence.removePending([c.uuid]);
          await this.opts.persistence.putFailures(failures);
        });
        this.rebase();
        return true;
      }
      this.setStatus('error', e.message);
      return false;
    }
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.setStatus(offline ? 'offline' : 'error', e instanceof Error ? e.message : String(e));
    if (this.pending.length) this.opts.onOffline?.();
    const cap = this.opts.maxBackoffMs ?? 60_000;
    this.backoffMs = Math.min(this.backoffMs ? this.backoffMs * 2 : 2_000, cap);
    this.schedule(this.backoffMs);
    return false;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private resolveArgs(args: Record<string, unknown>): Record<string, unknown> {
    let out: Record<string, unknown> | null = null;
    for (const [k, v] of Object.entries(args)) {
      if (typeof v === 'string' && this.idMap[v]) {
        out ??= { ...args };
        out[k] = this.idMap[v];
      }
    }
    return out ?? args;
  }

  private rebase(): void {
    let s = this.server;
    const now = this.now.toISOString();
    for (const c of this.pending) s = applyCommand(s, c, now);
    this.optimistic = s;
    this.updateSnapshot();
  }

  private persist(fn: () => Promise<void>): void {
    this.persistChain = this.persistChain.then(fn).catch((e: unknown) => {
      console.error('Saving to local storage failed', e);
    });
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.status === 'expired') return;
    const existing = this.timers.get('sync');
    if (existing && delayMs > 0) return; // a sync is already coming
    this.clearTimer('sync');
    this.timers.set(
      'sync',
      setTimeout(() => {
        this.timers.delete('sync');
        void this.syncNow();
      }, delayMs),
    );
  }

  /** Wakes up when the earliest held command may be sent. */
  private scheduleHeld(): void {
    const next = Math.min(...this.pending.filter((c) => c.holdUntil).map((c) => c.holdUntil!));
    if (!Number.isFinite(next)) return;
    this.clearTimer('held');
    this.timers.set(
      'held',
      setTimeout(
        () => {
          this.timers.delete('held');
          this.schedule(0);
          this.scheduleHeld();
        },
        Math.max(0, next - this.now.getTime()) + 5,
      ),
    );
  }

  private clearTimer(name: string): void {
    clearTimeout(this.timers.get(name));
    this.timers.delete(name);
  }

  private setStatus(status: SyncStatus, message: string | null = null): void {
    this.status = status;
    this.statusMessage = message;
    this.updateSnapshot();
  }

  private updateSnapshot(): void {
    const top = this.undoStack.at(-1);
    this.snapshot = {
      state: this.optimistic,
      status: this.status,
      statusMessage: this.statusMessage,
      pendingCount: this.pending.length,
      lastSyncAt: this.lastSyncAt,
      failures: this.failures,
      undo: top ? { id: top.id, label: top.label } : null,
      ready: this.ready,
      synced: this.synced,
    };
    for (const fn of this.listeners) fn();
  }
}
