/**
 * Email to task. A Cloudflare Email Worker posts each message (raw RFC 822) to
 * POST /api/v1/inbound-email with the shared secret. The address picks the project:
 * `tasks+<token>@…` (token from Settings › Integrations); a plain `tasks@…` goes to the Inbox, but
 * only from an allowed sender. The subject is read with Quick Add syntax (dates, #project, @label,
 * p1…), the text body becomes the description, and each attachment becomes a comment.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { parseQuickAdd } from '@todontist/core';
import PostalMime from 'postal-mime';
import type { DB } from '../db/database.js';
import { storeUpload } from '../routes/uploads.js';
import type { SyncEngine } from '../sync/engine.js';
import { findFeed } from './feeds.js';
import { dateContextOf, loadSettings } from './ical.js';

export const MAX_EMAIL_BYTES = 25 * 1024 * 1024;
const MAX_DESCRIPTION = 15_000;

export interface InboundConfig {
  secret: string;
  /** Lowercased sender addresses allowed to use the plain (no-token) address. Empty = none. */
  allowedSenders: string[];
  dataDir: string;
  /** For dates like "tomorrow" in the subject. */
  clock?: () => Date;
}

export type InboundResult =
  { status: 200; taskId: string; projectId: string } | { status: 401 | 403 | 404 | 422; error: string };

export function checkSecret(given: string | undefined, secret: string): boolean {
  if (!secret || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The token after "+" in the local part, if any. */
export function addressToken(address: string): string | null {
  const local = address.trim().toLowerCase().replace(/^.*</, '').split('@')[0] ?? '';
  const plus = local.indexOf('+');
  return plus >= 0 ? local.slice(plus + 1) || null : null;
}

/** HTML-only mail: keep the text, roughly. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Drops a trailing signature ("-- ") and quoted replies. */
export function cleanBody(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const sig = lines.findIndex((l) => l === '-- ' || l === '--');
  const kept = (sig >= 0 ? lines.slice(0, sig) : lines).filter((l) => !l.startsWith('>'));
  return kept.join('\n').trim().slice(0, MAX_DESCRIPTION);
}

export async function receiveEmail(
  db: DB,
  engine: SyncEngine,
  ownerId: string,
  cfg: InboundConfig,
  raw: ArrayBuffer | Uint8Array,
  envelope: { to?: string; from?: string },
): Promise<InboundResult> {
  const mail = await PostalMime.parse(raw);
  const to = envelope.to || mail.to?.[0]?.address || '';
  const from = (envelope.from || mail.from?.address || '').trim().toLowerCase();

  const token = addressToken(to);
  let projectId: string | null = null;
  if (token) {
    const feed = findFeed(db, 'email', token);
    if (!feed || feed.ownerId !== ownerId) return { status: 404, error: 'Unknown address' };
    projectId = feed.projectId;
  } else if (!cfg.allowedSenders.includes(from)) {
    return { status: 403, error: 'Sender not allowed' };
  }

  const inbox = (
    db.prepare('SELECT id FROM projects WHERE owner_id = ? AND is_inbox = 1').get(ownerId) as { id: string }
  ).id;
  if (projectId) {
    const ok = db
      .prepare(
        'SELECT 1 FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND is_archived = 0',
      )
      .get(projectId, ownerId);
    if (!ok) projectId = null;
  }

  // Subject with Quick Add syntax; only existing projects, sections and labels are matched.
  const settings = loadSettings(db, ownerId);
  const projects = db
    .prepare(
      'SELECT id, name, is_inbox FROM projects WHERE owner_id = ? AND deleted_at IS NULL AND is_archived = 0',
    )
    .all(ownerId) as { id: string; name: string; is_inbox: number }[];
  const sections = db
    .prepare(
      'SELECT id, name, project_id AS projectId FROM sections WHERE owner_id = ? AND deleted_at IS NULL AND is_archived = 0',
    )
    .all(ownerId) as { id: string; name: string; projectId: string }[];
  const labels = (
    db.prepare('SELECT name FROM labels WHERE owner_id = ? AND deleted_at IS NULL').all(ownerId) as {
      name: string;
    }[]
  ).map((l) => l.name);
  const subject = (mail.subject ?? '').replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, '').trim() || '(no subject)';
  const r = parseQuickAdd(subject, {
    ...dateContextOf(settings, cfg.clock?.() ?? new Date()),
    projects: projects.map((p) => ({ id: p.id, name: p.is_inbox ? 'Inbox' : p.name })),
    sections,
    labels,
    smartDates: settings.smartDateRecognition,
    existingOnly: true,
  });
  const content = (r.content.trim() || subject).slice(0, 1024);

  const sectionId = r.section?.id ?? undefined;
  const target = r.project?.id ?? projectId ?? inbox;
  const place =
    sectionId && sections.find((s) => s.id === sectionId)?.projectId === target
      ? { sectionId }
      : { projectId: target };
  const body = cleanBody(mail.text ?? (mail.html ? htmlToText(mail.html) : ''));
  const description = [body, from ? `From: ${from}` : ''].filter(Boolean).join('\n\n');

  const commands: { type: string; args: Record<string, unknown>; tempId?: string; uuid: string }[] = [
    {
      type: 'task_add',
      tempId: 'email-task',
      uuid: randomUUID(),
      args: {
        content,
        description: description.slice(0, MAX_DESCRIPTION),
        ...place,
        ...(r.priority ? { priority: r.priority } : {}),
        ...(r.labels.length ? { labels: r.labels } : {}),
        ...(r.due ? { due: r.due } : {}),
        ...(r.deadline ? { deadline: { date: r.deadline } } : {}),
        ...(r.duration ? { duration: r.duration } : {}),
      },
    },
  ];
  for (const a of mail.attachments ?? []) {
    if (a.disposition === 'inline' && a.contentId && !a.filename) continue; // signature logos etc.
    const bytes = Buffer.from(a.content as ArrayBuffer);
    if (!bytes.length) continue;
    const attachment = storeUpload(db, ownerId, cfg.dataDir, a.filename || 'attachment', a.mimeType, bytes);
    commands.push({
      type: 'comment_add',
      uuid: randomUUID(),
      args: { taskId: 'email-task', content: '', attachment },
    });
  }

  const res = engine.sync({ commands }) as {
    syncStatus: Record<string, unknown>;
    tempIdMapping: Record<string, string>;
  };
  const status = res.syncStatus[commands[0]!.uuid];
  const taskId = res.tempIdMapping['email-task'];
  if (status !== 'ok' || !taskId) return { status: 422, error: 'Could not add the task' };
  return { status: 200, taskId, projectId: target };
}
