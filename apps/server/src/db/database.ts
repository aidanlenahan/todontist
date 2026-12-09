import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DEFAULT_SETTINGS } from '@todontist/sync';
import { keyAfter, ulid } from '@todontist/core';
import { MIGRATIONS } from './migrations.js';

export type DB = Database.Database;

export function openDatabase(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (file !== ':memory:') backupBeforeUpgrade(db, path.join(path.dirname(file), 'backups'));
  migrate(db);
  return db;
}

/**
 * Before a new version changes the database's structure, keep a copy of it as it was
 * (Settings › Backups lists it as "Before an upgrade"). Nothing happens on a fresh database.
 */
export function backupBeforeUpgrade(db: DB, dir: string, now = new Date()): string | null {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current === 0 || current >= MIGRATIONS.length) return null;
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().slice(0, 19).replace(/:/g, '-');
  const file = path.join(dir, `todontist-${stamp}-v${current}-before-upgrade.db`);
  // VACUUM INTO writes a consistent, compact copy synchronously (we're still starting up).
  db.prepare('VACUUM INTO ?').run(`${file}.partial`);
  renameSync(`${file}.partial`, file);
  const olds = readdirSync(dir)
    .filter((f) => f.endsWith('-before-upgrade.db'))
    .sort();
  for (const old of olds.slice(0, Math.max(0, olds.length - 5))) rmSync(path.join(dir, old));
  return file;
}

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > MIGRATIONS.length) {
    // An older release on a database a newer one upgraded: it would misread or damage the data.
    throw new Error(
      `This database was upgraded by a newer Todontist (schema ${current}, this version knows ${MIGRATIONS.length}). ` +
        'Run the newer version, or restore a "before-upgrade" backup from data/backups.',
    );
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

/** The single owner of this instance, created with an Inbox and default settings on first boot. */
export function ensureOwner(db: DB, now = new Date().toISOString()): string {
  const existing = db.prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').get() as
    { id: string } | undefined;
  if (existing) return existing.id;

  const ownerId = ulid();
  db.transaction(() => {
    db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(ownerId, now);
    db.prepare(`INSERT INTO meta (key, value) VALUES ('seq', '0') ON CONFLICT(key) DO NOTHING`).run();
    seedOwnerData(db, ownerId, now);
  })();
  return ownerId;
}

/** A fresh Inbox and default settings (first boot, and after wiping all data). */
export function seedOwnerData(db: DB, ownerId: string, now = new Date().toISOString()): void {
  const seq = bumpSeq(db);
  db.prepare(
    `INSERT INTO projects (id, owner_id, name, color, order_key, is_inbox, created_at, updated_at, seq)
     VALUES (?, ?, 'Inbox', 'grey', ?, 1, ?, ?, ?)`,
  ).run(ulid(), ownerId, keyAfter(null), now, now, seq);
  db.prepare('INSERT INTO settings (owner_id, data, updated_at, seq) VALUES (?, ?, ?, ?)').run(
    ownerId,
    JSON.stringify(DEFAULT_SETTINGS),
    now,
    seq,
  );
}

/** Monotonic change counter; every write stamps rows with a fresh value. */
export function bumpSeq(db: DB): number {
  const row = db
    .prepare(
      `INSERT INTO meta (key, value) VALUES ('seq', '1')
       ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1
       RETURNING value`,
    )
    .get() as { value: string | number };
  return Number(row.value);
}

/**
 * Changes when the data is replaced wholesale (restore, wipe), so devices holding an older sync
 * token do a full sync instead of applying changes on top of data that no longer exists.
 */
export function syncEpoch(db: DB): string {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'sync_epoch'`).get() as
    { value: string } | undefined;
  return row?.value ?? '';
}

export function bumpSyncEpoch(db: DB): string {
  const epoch = Date.now().toString(36);
  db.prepare(
    `INSERT INTO meta (key, value) VALUES ('sync_epoch', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(epoch);
  return epoch;
}

export function currentSeq(db: DB): number {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'seq'`).get() as { value: string } | undefined;
  return row ? Number(row.value) : 0;
}
