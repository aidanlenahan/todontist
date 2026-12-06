import type { ActivityEventType, ActivityObjectType, Due } from '@todontist/core';
import { settingsSchema, type Settings } from '@todontist/sync';
import type { Store } from '../db/store.js';

export interface ActivityInput {
  objectType: ActivityObjectType;
  objectId: string;
  eventType: ActivityEventType;
  parentProjectId?: string | null;
  parentTaskId?: string | null;
  extraData?: Record<string, unknown> | null;
}

/**
 * Computes the next due for a recurring task checked off at `completedAt`; null when the rule has ended.
 * The server's default reads the owner's time zone and days off (see sync/recurrence.ts).
 */
export type NextOccurrence = (due: Due, completedAt: string, settings: Settings) => Due | null;

export interface CommandContext {
  store: Store;
  now: string;
  nextOccurrence: NextOccurrence;
  /** The owner's settings (read once per command). */
  settings(): Settings;
  log(event: ActivityInput): void;
}

export function readSettings(store: Store): Settings {
  const row = store.stmt('SELECT data FROM settings WHERE owner_id = ?').get(store.ownerId) as
    { data: string } | undefined;
  return settingsSchema.parse(row ? JSON.parse(row.data) : {});
}

export function createContext(store: Store, nextOccurrence: NextOccurrence): CommandContext {
  let settings: Settings | undefined;
  return {
    store,
    now: store.now,
    nextOccurrence,
    settings: () => (settings ??= readSettings(store)),
    log(e) {
      store
        .stmt(
          `INSERT INTO activity (owner_id, object_type, object_id, event_type, parent_project_id, parent_task_id, extra_data, event_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          store.ownerId,
          e.objectType,
          e.objectId,
          e.eventType,
          e.parentProjectId ?? null,
          e.parentTaskId ?? null,
          e.extraData ? JSON.stringify(e.extraData) : null,
          store.now,
        );
    },
  };
}

/** Old/new values of changed fields, for activity extra_data. */
export function diff(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
  fields: string[],
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (patch[f] === undefined) continue;
    if (JSON.stringify(before[f]) === JSON.stringify(patch[f])) continue;
    out[f] = patch[f];
    out[`last${f[0]!.toUpperCase()}${f.slice(1)}`] = before[f];
  }
  return Object.keys(out).length ? out : null;
}
