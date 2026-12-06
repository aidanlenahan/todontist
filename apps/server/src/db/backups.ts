import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DB } from './database.js';

const PATTERN = /^todontist-(\d{4}-\d{2}-\d{2})\.db$/;

/**
 * Takes one consistent online backup per day (UTC date) into `dir` and keeps the newest `keep`.
 * Returns the file written, or null when today's backup already exists.
 */
export async function dailyBackup(db: DB, dir: string, now = new Date(), keep = 21): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const name = `todontist-${now.toISOString().slice(0, 10)}.db`;
  const existing = readdirSync(dir).filter((f) => PATTERN.test(f));
  if (existing.includes(name)) return null;

  const file = path.join(dir, name);
  await db.backup(`${file}.partial`);
  // Rename only once complete, so a crash never leaves a truncated "good" backup.
  renameSync(`${file}.partial`, file);

  const all = [...existing, name].sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(path.join(dir, old));
  return file;
}

/** Checks hourly; the first check runs shortly after start. */
export function startBackupScheduler(db: DB, dir: string, onError: (e: unknown) => void): () => void {
  const run = () => void dailyBackup(db, dir).catch(onError);
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, 3_600_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
