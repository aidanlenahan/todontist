import type { Statement } from 'better-sqlite3';
import { bumpSeq, type DB } from './database.js';
import { SyncError } from '../sync/errors.js';

export type Table =
  'projects' | 'sections' | 'tasks' | 'labels' | 'filters' | 'reminders' | 'comments' | 'view_options';

const JSON_COLUMNS: Record<Table, string[]> = {
  projects: [],
  sections: [],
  tasks: ['labels', 'due', 'deadline', 'duration'],
  labels: [],
  filters: [],
  reminders: ['due'],
  comments: ['attachment'],
  view_options: ['options'],
};

const UNORDERED_TABLES = new Set<Table>(['reminders', 'comments', 'view_options']);

const BOOL_COLUMNS = new Set([
  'is_inbox',
  'is_favorite',
  'is_archived',
  'is_collapsed',
  'is_urgent',
  'checked',
]);

const toSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camelNames = new Map<string, string>();
/** Column → property name, memoised (full syncs convert the same few names thousands of times). */
const toCamel = (k: string) => {
  let c = camelNames.get(k);
  if (c === undefined) {
    c = k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
    camelNames.set(k, c);
  }
  return c;
};

type Row = Record<string, unknown>;

export function rowToObject<T>(table: Table, row: Row): T {
  const json = JSON_COLUMNS[table];
  const out: Row = {};
  for (const k in row) {
    if (k === 'seq') continue;
    const v = row[k];
    if (json.includes(k)) out[toCamel(k)] = v == null ? null : JSON.parse(v as string);
    else if (BOOL_COLUMNS.has(k)) out[toCamel(k)] = v === 1;
    else out[toCamel(k)] = v;
  }
  return out as T;
}

function toColumns(table: Table, obj: Row): Row {
  const json = JSON_COLUMNS[table];
  const out: Row = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    const col = toSnake(k);
    if (json.includes(col)) out[col] = v == null ? null : JSON.stringify(v);
    else if (typeof v === 'boolean') out[col] = v ? 1 : 0;
    else out[col] = v;
  }
  return out;
}

/**
 * Data access for one command. All rows written by one command share one change seq,
 * which incremental sync compares against the client's token.
 */
export class Store {
  private seq: number | undefined;
  private static cache = new WeakMap<DB, Map<string, Statement>>();

  constructor(
    readonly db: DB,
    readonly ownerId: string,
    readonly now: string,
  ) {}

  stmt(sql: string): Statement {
    let m = Store.cache.get(this.db);
    if (!m) Store.cache.set(this.db, (m = new Map()));
    let s = m.get(sql);
    if (!s) m.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  stamp(): number {
    this.seq ??= bumpSeq(this.db);
    return this.seq;
  }

  get<T>(table: Table, id: string): T | undefined {
    const row = this.stmt(`SELECT * FROM ${table} WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`).get(
      id,
      this.ownerId,
    ) as Row | undefined;
    return row ? rowToObject<T>(table, row) : undefined;
  }

  require<T>(table: Table, id: string): T {
    const obj = this.get<T>(table, id);
    if (!obj) throw SyncError.notFound(table, id);
    return obj;
  }

  /** Rows of `table` matching a WHERE fragment (owner and soft-delete filters are added). */
  where<T>(table: Table, where: string, ...params: unknown[]): T[] {
    const orderBy = UNORDERED_TABLES.has(table) ? 'created_at, id' : 'order_key, id';
    const rows = this.stmt(
      `SELECT * FROM ${table} WHERE owner_id = ? AND deleted_at IS NULL AND (${where}) ORDER BY ${orderBy}`,
    ).all(this.ownerId, ...params) as Row[];
    return rows.map((r) => rowToObject<T>(table, r));
  }

  count(table: Table, where: string, ...params: unknown[]): number {
    const row = this.stmt(
      `SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ? AND deleted_at IS NULL AND (${where})`,
    ).get(this.ownerId, ...params) as { n: number };
    return row.n;
  }

  insert<T>(table: Table, obj: Row & { id: string }): T {
    const cols = toColumns(table, {
      ...obj,
      ownerId: this.ownerId,
      createdAt: this.now,
      updatedAt: this.now,
      deletedAt: null,
    });
    cols.seq = this.stamp();
    const keys = Object.keys(cols);
    this.stmt(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
      ...keys.map((k) => cols[k]),
    );
    return this.require<T>(table, obj.id);
  }

  update<T>(table: Table, id: string, patch: Row): T {
    const cols = toColumns(table, { ...patch, updatedAt: this.now });
    cols.seq = this.stamp();
    const keys = Object.keys(cols);
    const res = this.stmt(
      `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND owner_id = ?`,
    ).run(...keys.map((k) => cols[k]), id, this.ownerId);
    if (res.changes === 0) throw SyncError.notFound(table, id);
    return this.require<T>(table, id);
  }

  softDelete(table: Table, id: string): void {
    this.stmt(
      `UPDATE ${table} SET deleted_at = ?, updated_at = ?, seq = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`,
    ).run(this.now, this.now, this.stamp(), id, this.ownerId);
  }

  /** Highest order key among siblings matching `where`, for appending at the end. */
  lastKey(table: Table, where: string, ...params: unknown[]): string | null {
    const row = this.stmt(
      `SELECT MAX(order_key) AS k FROM ${table} WHERE owner_id = ? AND deleted_at IS NULL AND (${where})`,
    ).get(this.ownerId, ...params) as { k: string | null };
    return row.k;
  }
}
