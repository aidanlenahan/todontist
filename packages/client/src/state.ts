/**
 * The client's copy of the data: one record per table, keyed by id, treated as immutable so React can
 * compare by reference. Rows are replaced, never mutated.
 */
import type {
  Comment,
  Filter,
  Id,
  Label,
  Project,
  Reminder,
  Section,
  Task,
  ViewOptions,
} from '@todontist/core';
import { DEFAULT_SETTINGS, type Settings, type SyncResponse } from '@todontist/sync';

export interface Tables {
  projects: Record<Id, Project>;
  sections: Record<Id, Section>;
  tasks: Record<Id, Task>;
  labels: Record<Id, Label>;
  filters: Record<Id, Filter>;
  reminders: Record<Id, Reminder>;
  comments: Record<Id, Comment>;
  viewOptions: Record<Id, ViewOptions>;
}

export type TableName = keyof Tables;
export type Row<K extends TableName> = Tables[K][Id];

export const TABLE_NAMES: TableName[] = [
  'projects',
  'sections',
  'tasks',
  'labels',
  'filters',
  'reminders',
  'comments',
  'viewOptions',
];

export interface DataState extends Tables {
  settings: Settings;
}

export function emptyState(): DataState {
  return {
    projects: {},
    sections: {},
    tasks: {},
    labels: {},
    filters: {},
    reminders: {},
    comments: {},
    viewOptions: {},
    settings: DEFAULT_SETTINGS,
  };
}

/** Rows a response adds/changes and ids it deletes, per table (deleted rows carry deletedAt). */
export interface ResponseChanges {
  full: boolean;
  /** Tables present in the response; a full sync replaces exactly these. */
  tables: TableName[];
  put: { [K in TableName]?: Row<K>[] };
  remove: { [K in TableName]?: Id[] };
  settings?: Settings;
}

export function responseChanges(res: SyncResponse): ResponseChanges {
  const out: ResponseChanges = { full: res.fullSync, tables: [], put: {}, remove: {} };
  for (const name of TABLE_NAMES) {
    const rows = res[name] as { id: Id; deletedAt: string | null }[] | undefined;
    if (!rows) continue;
    out.tables.push(name);
    (out.put as Record<string, unknown[]>)[name] = rows.filter((r) => !r.deletedAt);
    out.remove[name] = rows.filter((r) => r.deletedAt).map((r) => r.id);
  }
  if (res.settings) out.settings = res.settings;
  return out;
}

/** Applies a sync response to the confirmed server state. */
export function applyChanges(state: DataState, ch: ResponseChanges): DataState {
  const next: DataState = { ...state };
  for (const name of ch.tables) {
    const table: Record<Id, unknown> = ch.full ? {} : { ...state[name] };
    for (const id of ch.remove[name] ?? []) delete table[id];
    for (const row of (ch.put[name] ?? []) as { id: Id }[]) table[row.id] = row;
    (next as unknown as Record<string, unknown>)[name] = table;
  }
  if (ch.settings) next.settings = ch.settings;
  return next;
}
