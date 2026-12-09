/**
 * Backups (list, take now, restore) and wiping all data. A restore copies the backup's rows into the
 * live database inside one transaction, so the open connection, devices registered for push and API
 * tokens stay as they are; then the sync epoch changes and every device does a full sync.
 */
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { bumpSeq, bumpSyncEpoch, currentSeq, migrate, seedOwnerData, type DB } from './database.js';
import { MIGRATIONS } from './migrations.js';

export const BACKUP_NAME = /^todontist-[0-9A-Za-z-]+\.db$/;
const DAILY = /^todontist-\d{4}-\d{2}-\d{2}\.db$/;
const KEEP_OTHER = 10;

export interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
  kind: 'daily' | 'manual' | 'before-restore' | 'before-wipe' | 'before-upgrade';
}

export function listBackups(dir: string): BackupInfo[] {
  mkdirSync(dir, { recursive: true });
  return readdirSync(dir)
    .filter((f) => BACKUP_NAME.test(f))
    .map((name) => {
      const st = statSync(path.join(dir, name));
      const kind: BackupInfo['kind'] = DAILY.test(name)
        ? 'daily'
        : name.endsWith('-before-restore.db')
          ? 'before-restore'
          : name.endsWith('-before-wipe.db')
            ? 'before-wipe'
            : name.endsWith('-before-upgrade.db')
              ? 'before-upgrade'
              : 'manual';
      return { name, size: st.size, createdAt: st.mtime.toISOString(), kind };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A backup outside the daily rotation; the newest KEEP_OTHER of these are kept. */
export async function takeBackup(
  db: DB,
  dir: string,
  reason: 'manual' | 'before-restore' | 'before-wipe' = 'manual',
  now = new Date(),
): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().slice(0, 19).replace(/:/g, '-');
  const name = `todontist-${stamp}-${reason}.db`;
  const file = path.join(dir, name);
  await db.backup(`${file}.partial`);
  renameSync(`${file}.partial`, file);
  // Upgrade copies rotate on their own (see backupBeforeUpgrade).
  const others = listBackups(dir).filter((b) => b.kind !== 'daily' && b.kind !== 'before-upgrade');
  for (const old of others.slice(KEEP_OTHER)) rmSync(path.join(dir, old.name));
  return name;
}

/** Tables left alone by restore and wipe: this server's own state, not the person's data. */
// Device and integration settings stay as they are when data is restored or wiped.
const KEEP_TABLES = new Set([
  'meta',
  'users',
  'push_subscriptions',
  'api_tokens',
  'notifications',
  'feed_tokens',
  'webhooks',
  'client_errors',
]);

function dataTables(db: DB): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'tasks_fts%'`,
    )
    .all() as { name: string }[];
  return rows.map((r) => r.name).filter((n) => !KEEP_TABLES.has(n));
}

function columns(db: DB, schema: string, table: string): string[] {
  return (
    db.prepare(`PRAGMA ${schema}.table_info(${JSON.stringify(table)})`).all() as { name: string }[]
  ).map((c) => c.name);
}

export class RestoreError extends Error {}

/**
 * Checks an uploaded file and brings it up to the current schema in a scratch copy. Returns the
 * path of that copy (the caller removes it).
 */
export function prepareRestore(uploaded: string, scratchDir: string): string {
  let src: DB;
  try {
    src = new Database(uploaded, { readonly: true, fileMustExist: true });
  } catch {
    throw new RestoreError('That file isn’t a Todontist backup.');
  }
  try {
    let version: number;
    try {
      version = src.pragma('user_version', { simple: true }) as number;
      const tables = new Set(
        (src.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(
          (r) => r.name,
        ),
      );
      if (!['tasks', 'projects', 'settings', 'users'].every((t) => tables.has(t))) throw new Error('tables');
    } catch {
      throw new RestoreError('That file isn’t a Todontist backup.');
    }
    if (version > MIGRATIONS.length)
      throw new RestoreError('That backup is from a newer version of Todontist. Update first.');
    const check = src.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new RestoreError('That backup is damaged.');
  } finally {
    src.close();
  }
  mkdirSync(scratchDir, { recursive: true });
  const copy = path.join(scratchDir, `restore-${Date.now()}.db`);
  copyFileSync(uploaded, copy);
  const up = new Database(copy);
  try {
    migrate(up);
  } finally {
    up.close();
  }
  return copy;
}

/** Replaces all data with a prepared backup's (see prepareRestore). */
export function restoreInto(db: DB, ownerId: string, prepared: string): { tasks: number; projects: number } {
  const tables = dataTables(db);
  db.prepare('ATTACH DATABASE ? AS up').run(prepared);
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const before = currentSeq(db);
      let maxSeq = 0;
      for (const t of tables) {
        const theirs = new Set(columns(db, 'up', t));
        if (!theirs.size) {
          db.prepare(`DELETE FROM main."${t}"`).run();
          continue;
        }
        const cols = columns(db, 'main', t).filter((c) => theirs.has(c));
        const list = cols.map((c) => `"${c}"`).join(', ');
        db.prepare(`DELETE FROM main."${t}"`).run();
        db.prepare(`INSERT INTO main."${t}" (${list}) SELECT ${list} FROM up."${t}"`).run();
        // A backup from another install has another owner id.
        if (cols.includes('owner_id')) db.prepare(`UPDATE main."${t}" SET owner_id = ?`).run(ownerId);
        if (cols.includes('seq')) {
          const m = db.prepare(`SELECT MAX(seq) AS m FROM main."${t}"`).get() as { m: number | null };
          maxSeq = Math.max(maxSeq, m.m ?? 0);
        }
      }
      // Keep the counter moving forward, then bump past everything restored.
      db.prepare(`UPDATE meta SET value = ? WHERE key = 'seq'`).run(String(Math.max(before, maxSeq)));
      bumpSeq(db);
      db.exec(`INSERT INTO tasks_fts(tasks_fts) VALUES ('rebuild')`);
      const broken = db.pragma('foreign_key_check') as unknown[];
      if (broken.length) throw new RestoreError('That backup has broken links between items.');
      bumpSyncEpoch(db);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
    db.exec('DETACH DATABASE up');
  }
  const count = (t: string) =>
    (
      db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE owner_id = ? AND deleted_at IS NULL`).get(ownerId) as {
        n: number;
      }
    ).n;
  return { tasks: count('tasks'), projects: count('projects') };
}

/** Deletes every project, task, label, filter, comment, setting… and starts over with an Inbox. */
export function wipeData(db: DB, ownerId: string): void {
  const tables = dataTables(db);
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const t of tables) db.prepare(`DELETE FROM "${t}"`).run();
      db.prepare('DELETE FROM notifications').run();
      seedOwnerData(db, ownerId);
      db.exec(`INSERT INTO tasks_fts(tasks_fts) VALUES ('rebuild')`);
      bumpSyncEpoch(db);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
