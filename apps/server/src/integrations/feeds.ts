/**
 * Secret links: calendar feeds (/ical/<token>.ics) and email-in addresses (tasks+<token>@…), one
 * per scope (everything, or one project). Tokens are stored as is, because the app shows the link
 * again; resetting one replaces it, which breaks the old link.
 */
import { randomBytes } from 'node:crypto';
import { ulid } from '@todontist/core';
import type { DB } from '../db/database.js';

export type FeedKind = 'ical' | 'email';

export interface Feed {
  id: string;
  kind: FeedKind;
  projectId: string | null;
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
/** 24 lowercase base32 characters (120 bits): safe in URLs and in email addresses (which may be lowercased). */
export function newFeedToken(): string {
  const bytes = randomBytes(24);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31];
  return out;
}
export const looksLikeFeedToken = (s: string) => /^[a-z2-7]{24}$/.test(s);

const COLS = `id, kind, project_id AS projectId, token, created_at AS createdAt, last_used_at AS lastUsedAt`;

export function listFeeds(db: DB, ownerId: string): Feed[] {
  return db
    .prepare(
      `SELECT ${COLS} FROM feed_tokens WHERE owner_id = ? ORDER BY kind, project_id IS NOT NULL, created_at`,
    )
    .all(ownerId) as Feed[];
}

/** The feed for this scope, created on first use. */
export function ensureFeed(db: DB, ownerId: string, kind: FeedKind, projectId: string | null): Feed {
  const existing = db
    .prepare(`SELECT ${COLS} FROM feed_tokens WHERE owner_id = ? AND kind = ? AND IFNULL(project_id, '') = ?`)
    .get(ownerId, kind, projectId ?? '') as Feed | undefined;
  if (existing) return existing;
  const feed: Feed = {
    id: ulid(),
    kind,
    projectId,
    token: newFeedToken(),
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  db.prepare(
    'INSERT INTO feed_tokens (id, owner_id, kind, project_id, token, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(feed.id, ownerId, kind, projectId, feed.token, feed.createdAt);
  return feed;
}

export function resetFeed(db: DB, ownerId: string, id: string): Feed | null {
  const token = newFeedToken();
  const n = db
    .prepare('UPDATE feed_tokens SET token = ?, last_used_at = NULL WHERE id = ? AND owner_id = ?')
    .run(token, id, ownerId).changes;
  return n ? (db.prepare(`SELECT ${COLS} FROM feed_tokens WHERE id = ?`).get(id) as Feed) : null;
}

export function deleteFeed(db: DB, ownerId: string, id: string): boolean {
  return db.prepare('DELETE FROM feed_tokens WHERE id = ? AND owner_id = ?').run(id, ownerId).changes > 0;
}

/** Looks a token up (and notes the use, at most once a minute). */
export function findFeed(db: DB, kind: FeedKind, token: string): (Feed & { ownerId: string }) | null {
  if (!looksLikeFeedToken(token)) return null;
  const row = db
    .prepare(`SELECT ${COLS}, owner_id AS ownerId FROM feed_tokens WHERE kind = ? AND token = ?`)
    .get(kind, token) as (Feed & { ownerId: string }) | undefined;
  if (!row) return null;
  const now = new Date();
  if (!row.lastUsedAt || now.getTime() - Date.parse(row.lastUsedAt) > 60_000)
    db.prepare('UPDATE feed_tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
  return row;
}
