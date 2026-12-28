import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ulid, type Attachment } from '@todontist/core';
import type { AccessEnv } from '../access.js';
import type { DB } from '../db/database.js';

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Types the browser may render inline; everything else is forced to download. */
const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|audio\/|video\/|text\/plain$)/;

function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = name.replace(/[/\\?%*:|"<>\x00-\x1f]/g, '_').trim();
  return (cleaned || 'file').slice(0, 255);
}

/** One "bytes=a-b" range (inclusive); null = send everything; "invalid" = 416. */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null; // none, malformed or several ranges: the whole file is fine
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start >= size || start > end ? 'invalid' : { start, end };
}

/** Saves a file under DATA_DIR/uploads and records it; returns the attachment to put on a comment. */
export function storeUpload(
  db: DB,
  ownerId: string,
  dataDir: string,
  name: string,
  type: string,
  bytes: Buffer,
): Attachment {
  const dir = path.join(dataDir, 'uploads');
  mkdirSync(dir, { recursive: true });
  const id = ulid();
  const fileName = safeName(name);
  const mime = (type || 'application/octet-stream').toLowerCase();
  writeFileSync(path.join(dir, id), bytes, { flag: 'wx' });
  db.prepare(
    'INSERT INTO uploads (id, owner_id, file_name, mime, size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    ownerId,
    fileName,
    mime,
    bytes.length,
    createHash('sha256').update(bytes).digest('hex'),
    new Date().toISOString(),
  );
  return {
    uploadId: id,
    fileName,
    fileType: mime,
    fileSize: bytes.length,
    url: `/api/v1/uploads/${id}/${encodeURIComponent(fileName)}`,
  };
}

export function uploadRoutes(db: DB, ownerId: string, dataDir: string) {
  const dir = path.join(dataDir, 'uploads');
  mkdirSync(dir, { recursive: true });
  const api = new Hono<AccessEnv>();

  api.post(
    '/uploads',
    bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: (c) => c.json({ error: 'File too large' }, 413) }),
    async (c) => {
      const body = await c.req.parseBody();
      const file = body.file;
      if (!(file instanceof File)) return c.json({ error: 'Send the file in a "file" form field' }, 400);
      const bytes = Buffer.from(await file.arrayBuffer());
      const attachment = storeUpload(db, ownerId, dataDir, file.name, file.type, bytes);
      return c.json(attachment, 201);
    },
  );

  api.get('/uploads/:id/:name?', (c) => {
    const id = c.req.param('id');
    if (!/^[0-9A-Z]{26}$/.test(id)) return c.json({ error: 'not_found' }, 404);
    const row = db
      .prepare('SELECT file_name, mime, size FROM uploads WHERE id = ? AND owner_id = ?')
      .get(id, ownerId) as { file_name: string; mime: string; size: number } | undefined;
    if (!row) return c.json({ error: 'not_found' }, 404);
    const file = path.join(dir, id);
    try {
      statSync(file);
    } catch {
      return c.json({ error: 'not_found' }, 404);
    }
    const inline = INLINE_TYPES.test(row.mime);
    // Safari only plays audio and video from servers that answer byte ranges.
    const range = byteRange(c.req.header('range'), row.size);
    if (range === 'invalid')
      return c.body(null, 416, { 'content-range': `bytes */${row.size}`, 'accept-ranges': 'bytes' });
    const stream = createReadStream(file, range ?? {});
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: range ? 206 : 200,
      headers: {
        'accept-ranges': 'bytes',
        ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${row.size}` } : {}),
        'content-type': inline ? row.mime : 'application/octet-stream',
        'content-length': String(range ? range.end - range.start + 1 : row.size),
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
        'content-security-policy': "sandbox; default-src 'none'",
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=31536000, immutable',
      },
    });
  });

  return api;
}
