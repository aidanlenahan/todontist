/** Sending queued commands; shared by the page's sync loop and the service worker's background sync. */
import {
  ID_ARG_KEYS,
  MAX_COMMANDS_PER_SYNC,
  type Command,
  type ResourceType,
  type SyncResponse,
} from '@todontist/sync';
import type { CommandFailure, PendingCommand } from './persistence.js';
import type { Transport } from './transport.js';

/** Commands that can go now: in order, skipping held ones, at most `max`. */
export function sendable(
  pending: PendingCommand[],
  nowMs: number,
  max = MAX_COMMANDS_PER_SYNC,
): PendingCommand[] {
  return pending.filter((c) => !c.holdUntil || c.holdUntil <= nowMs).slice(0, max);
}

export interface BatchResult {
  response: SyncResponse;
  /** No longer pending: accepted or refused. */
  done: string[];
  failures: CommandFailure[];
  idMap: Record<string, string>;
}

export async function sendBatch(
  transport: Transport,
  batch: PendingCommand[],
  syncToken: string,
  resourceTypes: ResourceType[] | undefined,
  now: string,
): Promise<BatchResult> {
  const commands = batch.map(
    (c) =>
      ({ type: c.type, uuid: c.uuid, args: c.args, ...(c.tempId ? { tempId: c.tempId } : {}) }) as Command,
  );
  const response = await transport.sync({
    syncToken,
    ...(resourceTypes ? { resourceTypes } : {}),
    commands,
  });
  const done: string[] = [];
  const failures: CommandFailure[] = [];
  for (const c of batch) {
    const status = response.syncStatus[c.uuid];
    if (status === undefined) continue; // not processed: send again next time
    done.push(c.uuid);
    if (status !== 'ok') {
      console.warn(`Server refused ${c.type}: ${status.error}`, c.args);
      failures.push({ uuid: c.uuid, type: c.type, args: c.args, error: status, at: now });
    }
  }
  return { response, done, failures, idMap: response.tempIdMapping ?? {} };
}

/** Rewrites temp ids in pending commands' id arguments; returns only the commands that changed. */
export function remapIds(pending: PendingCommand[], idMap: Record<string, string>): PendingCommand[] {
  const changed: PendingCommand[] = [];
  for (const c of pending) {
    let args: Record<string, unknown> | null = null;
    for (const key of ID_ARG_KEYS) {
      const v = c.args[key];
      if (typeof v === 'string' && idMap[v]) {
        args ??= { ...c.args };
        args[key] = idMap[v];
      }
    }
    if (args) changed.push({ ...c, args });
  }
  return changed;
}
