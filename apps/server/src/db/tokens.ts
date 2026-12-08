/** Personal API tokens: "tdt_" + 32 random bytes. Only a SHA-256 hash is stored. */
import { createHash, randomBytes } from 'node:crypto';
import { ulid } from '@todontist/core';
import type { DB } from './database.js';

export interface TokenInfo {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const looksLikeToken = (s: string) => /^tdt_[A-Za-z0-9_-]{43}$/.test(s);

export function createToken(db: DB, ownerId: string, name: string): { token: string; info: TokenInfo } {
  const token = `tdt_${randomBytes(32).toString('base64url')}`;
  const info: TokenInfo = {
    id: ulid(),
    name: name.trim().slice(0, 100) || 'API token',
    prefix: token.slice(0, 10),
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  db.prepare(
    'INSERT INTO api_tokens (id, owner_id, name, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(info.id, ownerId, info.name, hash(token), info.prefix, info.createdAt);
  return { token, info };
}

export function listTokens(db: DB, ownerId: string): TokenInfo[] {
  return db
    .prepare(
      `SELECT id, name, prefix, created_at AS createdAt, last_used_at AS lastUsedAt
       FROM api_tokens WHERE owner_id = ? ORDER BY created_at DESC`,
    )
    .all(ownerId) as TokenInfo[];
}

export function revokeToken(db: DB, ownerId: string, id: string): boolean {
  return db.prepare('DELETE FROM api_tokens WHERE id = ? AND owner_id = ?').run(id, ownerId).changes > 0;
}

/** The token's id when valid (and notes when it was used, at most once a minute). */
export function verifyToken(db: DB, token: string): string | null {
  if (!looksLikeToken(token)) return null;
  const row = db.prepare('SELECT id, last_used_at FROM api_tokens WHERE token_hash = ?').get(hash(token)) as
    { id: string; last_used_at: string | null } | undefined;
  if (!row) return null;
  const now = new Date();
  if (!row.last_used_at || now.getTime() - Date.parse(row.last_used_at) > 60_000)
    db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
  return row.id;
}
