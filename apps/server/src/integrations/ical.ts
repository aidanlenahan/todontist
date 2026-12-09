/**
 * Calendar feed (iCalendar, RFC 5545) of open tasks with a date: all-day for date-only tasks, timed
 * ones last their duration (or an hour). Repeating tasks are expanded into separate events for the
 * next six months, because not every repeat rule the app understands can be written as an RRULE.
 * Deadlines appear as all-day "Deadline:" events. Completed and deleted tasks are left out.
 */
import {
  addDays,
  dayNumber,
  formatDate,
  instantToLocal,
  localToInstant,
  occurrencesBetween,
  parseDueDate,
  parseRecurrence,
  type CivilDate,
  type DateContext,
  type LocalDateTime,
  type Task,
} from '@todontist/core';
import { settingsSchema, type Settings } from '@todontist/sync';
import type { DB } from '../db/database.js';
import { rowToObject } from '../db/store.js';

const HORIZON_DAYS = 183;
const MAX_PER_TASK = 200;

/** Escapes a TEXT value. */
export const icsText = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Folds a content line at 75 octets (continuation lines start with a space). */
export function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // Don't split a UTF-8 sequence.
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    parts.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
    limit = 74;
  }
  return parts.join('\r\n ');
}

const utcStamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const dateValue = (d: CivilDate) => formatDate(d).replace(/-/g, '');

/** Markdown links and emphasis to plain text, for event titles. */
export const plainTitle = (s: string) =>
  s
    .replace(/^\*\s+/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .trim();

export interface FeedOptions {
  projectId: string | null;
  appUrl: string | null;
  now?: Date;
  name: string;
}

export function dateContextOf(settings: Settings, now: Date): DateContext {
  return {
    now,
    timezone: settings.timezone,
    dateFormat: settings.dateFormat,
    nextWeekDay: settings.nextWeekDay,
    weekendDay: settings.weekendDay,
    startDay: settings.startDay,
    daysOff: settings.daysOff,
  };
}

export function loadSettings(db: DB, ownerId: string): Settings {
  const row = db.prepare('SELECT data FROM settings WHERE owner_id = ?').get(ownerId) as
    { data: string } | undefined;
  return settingsSchema.parse(row ? JSON.parse(row.data) : {});
}

export function buildCalendar(db: DB, ownerId: string, opts: FeedOptions): string {
  const now = opts.now ?? new Date();
  const settings = loadSettings(db, ownerId);
  const tz = settings.timezone;
  const ctx = dateContextOf(settings, now);
  const today = instantToLocal(now, tz).date;
  const horizon = addDays(today, HORIZON_DAYS);
  const stamp = utcStamp(now.getTime());

  const projects = new Map(
    (
      db
        .prepare(
          `SELECT id, name, is_inbox AS isInbox FROM projects
           WHERE owner_id = ? AND deleted_at IS NULL AND is_archived = 0`,
        )
        .all(ownerId) as { id: string; name: string; isInbox: number }[]
    ).map((p) => [p.id, p.isInbox ? 'Inbox' : p.name]),
  );
  const rows = db
    .prepare(
      `SELECT * FROM tasks WHERE owner_id = ? AND deleted_at IS NULL AND checked = 0
         AND (due IS NOT NULL OR deadline IS NOT NULL) ${opts.projectId ? 'AND project_id = ?' : ''}`,
    )
    .all(...(opts.projectId ? [ownerId, opts.projectId] : [ownerId])) as Record<string, unknown>[];
  const tasks = rows.map((r) => rowToObject<Task>('tasks', r)).filter((t) => projects.has(t.projectId));

  const out: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Todontist//Tasks//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(opts.name)}`,
    `X-WR-TIMEZONE:${tz}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];

  const event = (t: Task, uid: string, start: LocalDateTime, utc: boolean, title = plainTitle(t.content)) => {
    const lines = ['BEGIN:VEVENT', `UID:${uid}@todontist`, `DTSTAMP:${stamp}`];
    if (!start.time) {
      const days = t.duration?.unit === 'day' ? Math.max(1, t.duration.amount) : 1;
      lines.push(
        `DTSTART;VALUE=DATE:${dateValue(start.date)}`,
        `DTEND;VALUE=DATE:${dateValue(addDays(start.date, days))}`,
      );
    } else {
      const startMs = utc
        ? Date.UTC(start.date.y, start.date.m - 1, start.date.d, start.time.h, start.time.mi)
        : localToInstant(start, tz);
      const minutes = !t.duration
        ? 60
        : t.duration.unit === 'day'
          ? t.duration.amount * 1440
          : t.duration.amount;
      lines.push(`DTSTART:${utcStamp(startMs)}`, `DTEND:${utcStamp(startMs + minutes * 60_000)}`);
    }
    lines.push(`SUMMARY:${icsText(title)}`);
    const project = projects.get(t.projectId);
    const url = opts.appUrl ? `${opts.appUrl.replace(/\/$/, '')}/app/task/${t.id}` : null;
    const desc = [t.description.trim(), url].filter(Boolean).join('\n\n');
    if (desc) lines.push(`DESCRIPTION:${icsText(desc)}`);
    if (url) lines.push(`URL:${url}`);
    if (project) lines.push(`CATEGORIES:${icsText(project)}`);
    lines.push(`PRIORITY:${[0, 1, 3, 5, 0][t.priority] ?? 0}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
    out.push(...lines);
  };

  for (const t of tasks) {
    const due = t.due ? parseDueDate(t.due.date) : null;
    if (due && t.due) {
      event(t, t.id, due.local, due.utc);
      if (t.due.isRecurring) {
        const rule = parseRecurrence(t.due.string, ctx)?.rule;
        if (rule) {
          const from = addDays(due.local.date, 1);
          const opts2 = { daysOff: settings.daysOff, startDay: settings.startDay };
          for (const o of occurrencesBetween(rule, due.local, from, horizon, opts2, MAX_PER_TASK)) {
            if (dayNumber(o.date) <= dayNumber(due.local.date)) continue;
            // Keep the original wall-clock time for UTC-pinned tasks too.
            event(t, `${t.id}-${formatDate(o.date)}`, o, due.utc);
          }
        }
      }
    }
    if (t.deadline) {
      const d = parseDueDate(t.deadline.date);
      if (d)
        event(
          t,
          `${t.id}-deadline`,
          { date: d.local.date, time: null },
          false,
          `Deadline: ${plainTitle(t.content)}`,
        );
    }
  }
  out.push('END:VCALENDAR');
  return out.map(fold).join('\r\n') + '\r\n';
}
