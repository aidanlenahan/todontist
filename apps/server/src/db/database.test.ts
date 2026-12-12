import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { listBackups } from './admin.js';
import { migrate, openDatabase } from './database.js';
import { MIGRATIONS } from './migrations.js';

describe('backup before upgrade', () => {
  it('copies an existing database before running new migrations, and only then', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'todontist-upgrade-'));
    const file = path.join(dir, 'todontist.db');
    const backups = path.join(dir, 'backups');

    // Fresh database: nothing to protect.
    openDatabase(file).close();
    expect(readdirSync(dir)).not.toContain('backups');

    // Pretend the database is one version behind.
    const raw = new Database(file);
    raw.pragma(`user_version = ${MIGRATIONS.length - 1}`);
    raw.exec('DROP TABLE imported_stats'); // undo the newest migration
    raw.close();

    const db = openDatabase(file);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
    const list = listBackups(backups);
    expect(list).toHaveLength(1);
    expect(list[0]!.kind).toBe('before-upgrade');
    expect(list[0]!.name).toMatch(new RegExp(`-v${MIGRATIONS.length - 1}-before-upgrade\\.db$`));
    const copy = new Database(path.join(backups, list[0]!.name), { readonly: true });
    expect(copy.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length - 1);
    copy.close();

    // Already up to date: no new copy.
    openDatabase(file).close();
    expect(listBackups(backups)).toHaveLength(1);
  });

  it('refuses a database from a newer version', () => {
    const db = new Database(':memory:');
    db.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    expect(() => migrate(db)).toThrow(/newer Todontist/);
  });
});
