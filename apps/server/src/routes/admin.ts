/**
 * Settings › Integrations, Backups and Data: API tokens, backups (list, download, take now,
 * restore) and wiping all data. Only the signed-in person may use these: not API tokens or
 * Cloudflare service tokens.
 */
import { createReadStream, createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AccessEnv } from '../access.js';
import {
  BACKUP_NAME,
  listBackups,
  prepareRestore,
  RestoreError,
  restoreInto,
  takeBackup,
  wipeData,
} from '../db/admin.js';
import type { DB } from '../db/database.js';
import { rowToObject, type Table } from '../db/store.js';
import { createToken, listTokens, revokeToken } from '../db/tokens.js';

const MAX_RESTORE_BYTES = 1024 * 1024 * 1024;
export const WIPE_PHRASE = 'delete everything';
const EXPORT_TABLES: Table[] = [
  'projects',
  'sections',
  'tasks',
  'labels',
  'filters',
  'reminders',
  'comments',
  'view_options',
];

export function adminRoutes(db: DB, ownerId: string, dataDir: string, onReplaced: () => void) {
  const api = new Hono<AccessEnv>();
  const backupDir = path.join(dataDir, 'backups');
  const scratch = path.join(dataDir, 'tmp');

  const personOnly = createMiddleware<AccessEnv>(async (c, next) => {
    const kind = c.get('identity').kind;
    if (kind !== 'user' && kind !== 'dev') return c.json({ error: 'forbidden' }, 403);
    return next();
  });
  api.use('/tokens/*', personOnly);
  api.use('/tokens', personOnly);
  api.use('/backups/*', personOnly);
  api.use('/backups', personOnly);
  api.use('/data/*', personOnly);

  // ── API tokens ──────────────────────────────────────────────────────────
  api.get('/tokens', (c) => c.json({ tokens: listTokens(db, ownerId) }));
  api.post('/tokens', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
    const name = typeof body.name === 'string' ? body.name : '';
    const { token, info } = createToken(db, ownerId, name);
    return c.json({ token, info }, 201);
  });
  api.delete('/tokens/:id', (c) =>
    revokeToken(db, ownerId, c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404),
  );

  // ── Backups ─────────────────────────────────────────────────────────────
  api.get('/backups', (c) => c.json({ backups: listBackups(backupDir) }));
  api.post('/backups', async (c) => {
    const name = await takeBackup(db, backupDir, 'manual');
    return c.json({ backup: listBackups(backupDir).find((b) => b.name === name) }, 201);
  });
  api.get('/backups/:name', (c) => {
    const name = c.req.param('name');
    if (!BACKUP_NAME.test(name)) return c.json({ error: 'not_found' }, 404);
    const file = path.join(backupDir, name);
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      return c.json({ error: 'not_found' }, 404);
    }
    const body = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream;
    return new Response(body, {
      headers: {
        'content-type': 'application/vnd.sqlite3',
        'content-length': String(size),
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'no-store',
      },
    });
  });

  /** Body: the backup file itself (application/octet-stream). */
  api.post('/backups/restore', async (c) => {
    const body = c.req.raw.body;
    if (!body) return c.json({ error: 'empty' }, 400);
    mkdirSync(scratch, { recursive: true });
    const upload = path.join(scratch, `upload-${Date.now()}.db`);
    let prepared: string | null = null;
    try {
      let bytes = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          bytes += chunk.length;
          cb(bytes > MAX_RESTORE_BYTES ? new RestoreError('That file is too big.') : null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(body as WebReadableStream), limit, createWriteStream(upload));
      prepared = prepareRestore(upload, scratch);
      const safety = await takeBackup(db, backupDir, 'before-restore');
      const counts = restoreInto(db, ownerId, prepared);
      onReplaced();
      return c.json({ ok: true, ...counts, safetyBackup: safety });
    } catch (e) {
      if (e instanceof RestoreError) return c.json({ error: 'invalid_backup', message: e.message }, 400);
      throw e;
    } finally {
      rmSync(upload, { force: true });
      if (prepared) {
        rmSync(prepared, { force: true });
        rmSync(`${prepared}-wal`, { force: true });
        rmSync(`${prepared}-shm`, { force: true });
      }
    }
  });

  // ── Data ────────────────────────────────────────────────────────────────
  /** Everything, completed tasks included, as one JSON file. */
  api.get('/data/export', () => {
    const out: Record<string, unknown> = {
      app: 'todontist',
      format: 1,
      exportedAt: new Date().toISOString(),
    };
    for (const t of EXPORT_TABLES) {
      const rows = db
        .prepare(`SELECT * FROM ${t} WHERE owner_id = ? AND deleted_at IS NULL ORDER BY rowid`)
        .all(ownerId) as Record<string, unknown>[];
      out[t === 'view_options' ? 'viewOptions' : t] = rows.map((r) => {
        const o = rowToObject<Record<string, unknown>>(t, r);
        delete o.ownerId;
        delete o.seq;
        return o;
      });
    }
    const settings = db.prepare('SELECT data FROM settings WHERE owner_id = ?').get(ownerId) as
      { data: string } | undefined;
    out.settings = settings ? JSON.parse(settings.data) : null;
    const day = new Date().toISOString().slice(0, 10);
    return new Response(JSON.stringify(out, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="todontist-export-${day}.json"`,
        'cache-control': 'no-store',
      },
    });
  });

  api.post('/data/wipe', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: unknown };
    if (body.confirm !== WIPE_PHRASE) return c.json({ error: 'confirm', phrase: WIPE_PHRASE }, 400);
    const safety = await takeBackup(db, backupDir, 'before-wipe');
    wipeData(db, ownerId);
    onReplaced();
    return c.json({ ok: true, safetyBackup: safety });
  });

  return api;
}
