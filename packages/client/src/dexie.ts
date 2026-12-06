/** IndexedDB persistence (Dexie). Shared by the page and the service worker. */
import Dexie, { type Table } from 'dexie';
import type { Settings } from '@todontist/sync';
import type { CommandFailure, PendingCommand, Persistence, StoredData } from './persistence.js';
import { emptyState, TABLE_NAMES, type ResponseChanges, type TableName } from './state.js';

interface MetaRow {
  key: string;
  value: unknown;
}

export class TodontistDB extends Dexie {
  projects!: Table<{ id: string }, string>;
  sections!: Table<{ id: string }, string>;
  tasks!: Table<{ id: string }, string>;
  labels!: Table<{ id: string }, string>;
  filters!: Table<{ id: string }, string>;
  reminders!: Table<{ id: string }, string>;
  comments!: Table<{ id: string }, string>;
  viewOptions!: Table<{ id: string }, string>;
  meta!: Table<MetaRow, string>;
  pending!: Table<PendingCommand, string>;
  idMap!: Table<{ tempId: string; realId: string }, string>;

  constructor(name = 'todontist') {
    super(name);
    this.version(1).stores({
      projects: 'id',
      sections: 'id',
      tasks: 'id',
      labels: 'id',
      filters: 'id',
      reminders: 'id',
      comments: 'id',
      viewOptions: 'id',
      meta: 'key',
      pending: 'uuid, seq',
      idMap: 'tempId',
    });
  }

  dataTable(name: TableName): Table<{ id: string }, string> {
    return this[name];
  }
}

export class DexiePersistence implements Persistence {
  constructor(readonly db = new TodontistDB()) {}

  async load(): Promise<StoredData> {
    const db = this.db;
    return db.transaction(
      'r',
      [...TABLE_NAMES.map((n) => db.dataTable(n)), db.meta, db.pending, db.idMap],
      async () => {
        const state = emptyState();
        for (const name of TABLE_NAMES) {
          const rows = await db.dataTable(name).toArray();
          (state as unknown as Record<string, unknown>)[name] = Object.fromEntries(
            rows.map((r) => [r.id, r]),
          );
        }
        const meta = new Map((await db.meta.toArray()).map((m) => [m.key, m.value]));
        if (meta.has('settings')) state.settings = meta.get('settings') as Settings;
        const idMap = Object.fromEntries((await db.idMap.toArray()).map((m) => [m.tempId, m.realId]));
        return {
          state,
          syncToken: (meta.get('syncToken') as string | undefined) ?? '*',
          pending: await db.pending.orderBy('seq').toArray(),
          idMap,
          failures: (meta.get('failures') as CommandFailure[] | undefined) ?? [],
        };
      },
    );
  }

  async saveResponse(changes: ResponseChanges, syncToken: string): Promise<void> {
    const db = this.db;
    await db.transaction('rw', [...TABLE_NAMES.map((n) => db.dataTable(n)), db.meta], async () => {
      for (const name of changes.tables) {
        const table = db.dataTable(name);
        if (changes.full) await table.clear();
        const removed = changes.remove[name] ?? [];
        if (removed.length) await table.bulkDelete(removed);
        const rows = (changes.put[name] ?? []) as { id: string }[];
        if (rows.length) await table.bulkPut(rows);
      }
      if (changes.settings) await db.meta.put({ key: 'settings', value: changes.settings });
      await db.meta.put({ key: 'syncToken', value: syncToken });
    });
  }

  async putPending(cmds: PendingCommand[]): Promise<void> {
    if (cmds.length) await this.db.pending.bulkPut(cmds);
  }

  async removePending(uuids: string[]): Promise<void> {
    if (uuids.length) await this.db.pending.bulkDelete(uuids);
  }

  async putIdMap(map: Record<string, string>): Promise<void> {
    await this.db.idMap.bulkPut(Object.entries(map).map(([tempId, realId]) => ({ tempId, realId })));
  }

  async putFailures(failures: CommandFailure[]): Promise<void> {
    await this.db.meta.put({ key: 'failures', value: failures });
  }

  async clear(options: { keepPending?: boolean } = {}): Promise<void> {
    const db = this.db;
    await db.transaction(
      'rw',
      [...TABLE_NAMES.map((n) => db.dataTable(n)), db.meta, db.pending, db.idMap],
      async () => {
        for (const name of TABLE_NAMES) await db.dataTable(name).clear();
        await db.meta.clear();
        if (!options.keepPending) {
          await db.pending.clear();
          await db.idMap.clear();
        }
      },
    );
  }
}
