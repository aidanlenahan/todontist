/**
 * Background flush, run by the service worker's `sync` event while no page is open: sends queued
 * commands without pulling data (the page catches up from its own sync token next time it opens).
 */
import type { Persistence } from './persistence.js';
import { remapIds, sendable, sendBatch } from './send.js';
import type { Transport } from './transport.js';

export interface FlushResult {
  sent: number;
  failed: number;
  remaining: number;
}

/**
 * Sends everything that's due. Throws on network/Access errors so the browser retries the sync later.
 * Safe to run alongside an open page: every command carries a uuid, so the server applies it once.
 */
export async function flushQueue(
  persistence: Persistence,
  transport: Transport,
  now = () => new Date(),
): Promise<FlushResult> {
  const stored = await persistence.load();
  let pending = stored.pending;
  let failures = stored.failures;
  const idMap = { ...stored.idMap };
  let sent = 0;
  let failed = 0;
  for (;;) {
    const batch = sendable(pending, now().getTime());
    if (batch.length === 0) break;
    // An empty resource list: send only, don't move the page's sync token.
    const r = await sendBatch(transport, batch, stored.syncToken, [], now().toISOString());
    if (r.done.length === 0) break;
    const done = new Set(r.done);
    pending = pending.filter((c) => !done.has(c.uuid));
    await persistence.removePending(r.done);
    sent += r.done.length - r.failures.length;
    failed += r.failures.length;
    if (r.failures.length) {
      failures = [...failures, ...r.failures].slice(-50);
      await persistence.putFailures(failures);
    }
    if (Object.keys(r.idMap).length) {
      Object.assign(idMap, r.idMap);
      await persistence.putIdMap(idMap);
      const remapped = remapIds(pending, r.idMap);
      if (remapped.length) {
        await persistence.putPending(remapped);
        const byUuid = new Map(remapped.map((c) => [c.uuid, c]));
        pending = pending.map((c) => byUuid.get(c.uuid) ?? c);
      }
    }
  }
  return { sent, failed, remaining: pending.length };
}
