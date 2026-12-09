import { log } from '../log.js';
/**
 * The notifier: every 30 s it turns due reminders and digests into rows of `notifications`
 * (one per key, so nothing rings twice), then delivers pending rows over the enabled channels.
 */
import { addDays, formatDate, localToInstant, ulid, type Reminder, type Task } from '@todontist/core';
import { settingsSchema, type Settings } from '@todontist/sync';
import type { DB } from '../db/database.js';
import { rowToObject } from '../db/store.js';
import type { SyncEngine } from '../sync/engine.js';
import { errText, type Channels, type Message } from './channels.js';
import {
  dueDayLabel,
  dueInstant,
  formatClock,
  plain,
  planDigests,
  planReminders,
  tasksForDay,
  type DigestFire,
  type ReminderFire,
} from './plan.js';

export const TICK_MS = 30_000;
/** After downtime, reminders up to this old still ring; older ones are skipped. */
const CATCH_UP_MS = 30 * 60_000;
const KEEP_HISTORY_DAYS = 60;

export interface NotificationRow {
  id: string;
  kind: string;
  key: string;
  taskId: string | null;
  title: string;
  body: string;
  url: string;
  urgent: boolean;
  fireAt: string;
  sentAt: string | null;
  channels: Record<string, string> | null;
  readAt: string | null;
  createdAt: string;
}

export interface SubscriptionRow {
  id: string;
  endpoint: string;
  device: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastError: string | null;
}

function toRow(r: Record<string, unknown>): NotificationRow {
  return {
    id: r.id as string,
    kind: r.kind as string,
    key: r.key as string,
    taskId: (r.task_id as string | null) ?? null,
    title: r.title as string,
    body: r.body as string,
    url: r.url as string,
    urgent: r.urgent === 1,
    fireAt: r.fire_at as string,
    sentAt: (r.sent_at as string | null) ?? null,
    channels: r.channels ? (JSON.parse(r.channels as string) as Record<string, string>) : null,
    readAt: (r.read_at as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

const iso = (ms: number) => new Date(ms).toISOString();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function minutesText(m: number): string {
  if (m % 1440 === 0) return plural(m / 1440, 'day');
  if (m % 60 === 0) return plural(m / 60, 'hour');
  if (m > 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${m} min`;
}

export class Notifier {
  private running = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: DB,
    private readonly engine: SyncEngine,
    readonly channels: Channels,
    private readonly clock: () => number = Date.now,
    private readonly onError: (e: unknown) => void = (e) => log.error({ err: e }, 'notifier'),
  ) {}

  get ownerId(): string {
    return this.engine.ownerId;
  }

  start(): () => void {
    const run = () => void this.tick().catch(this.onError);
    this.timer = setInterval(run, TICK_MS);
    this.timer.unref();
    setTimeout(run, 2_000).unref();
    return () => clearInterval(this.timer);
  }

  settings(): Settings {
    const row = this.db.prepare('SELECT data FROM settings WHERE owner_id = ?').get(this.ownerId) as
      { data: string } | undefined;
    return settingsSchema.parse(row ? JSON.parse(row.data) : {});
  }

  private meta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)
      ?.value;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  activeTasks(): Task[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks WHERE owner_id = ? AND checked = 0 AND deleted_at IS NULL
         AND project_id IN (SELECT id FROM projects WHERE is_archived = 0 AND deleted_at IS NULL)`,
      )
      .all(this.ownerId) as Record<string, unknown>[];
    return rows.map((r) => rowToObject<Task>('tasks', r));
  }

  private reminders(): Reminder[] {
    const rows = this.db
      .prepare('SELECT * FROM reminders WHERE owner_id = ? AND deleted_at IS NULL')
      .all(this.ownerId) as Record<string, unknown>[];
    return rows.map((r) => rowToObject<Reminder>('reminders', r));
  }

  private projectNames(): Map<string, string> {
    const rows = this.db
      .prepare('SELECT id, name, is_inbox FROM projects WHERE owner_id = ?')
      .all(this.ownerId) as {
      id: string;
      name: string;
      is_inbox: number;
    }[];
    return new Map(rows.map((p) => [p.id, p.is_inbox ? 'Inbox' : p.name]));
  }

  /** One scheduler pass. Safe to call at any time; overlapping calls are skipped. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const now = this.clock();
      const cursor = Number(this.meta('notify_cursor') ?? now - TICK_MS);
      const win = { from: Math.max(cursor, now - CATCH_UP_MS), to: now };
      if (win.from < win.to) this.schedule(win);
      this.setMeta('notify_cursor', String(now));
      await this.deliverPending(now);
      if (now - Number(this.meta('notify_pruned') ?? 0) > 86_400_000) {
        this.db
          .prepare('DELETE FROM notifications WHERE owner_id = ? AND fire_at < ? AND sent_at IS NOT NULL')
          .run(this.ownerId, iso(now - KEEP_HISTORY_DAYS * 86_400_000));
        this.setMeta('notify_pruned', String(now));
      }
    } finally {
      this.running = false;
    }
  }

  private schedule(win: { from: number; to: number }): void {
    const settings = this.settings();
    const tasks = this.activeTasks();
    const { fires, advances } = planReminders(tasks, this.reminders(), settings, win);
    const projects = this.projectNames();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const f of fires) {
      const task = byId.get(f.taskId)!;
      this.insert({
        kind: 'reminder',
        key: f.key,
        fireAt: f.fireAt,
        ...this.reminderText(task, f, settings, projects),
      });
    }
    if (advances.length) {
      this.engine.sync({
        commands: advances.map((a) => ({
          type: 'reminder_update',
          uuid: ulid(),
          args: { id: a.reminderId, due: a.due },
        })),
        resourceTypes: [],
      });
    }
    const digests = planDigests(settings, win, { daily: this.channels.email, weekly: this.channels.email });
    for (const d of digests) {
      const text = this.digestText(d, settings, tasks);
      if (text)
        this.insert({ kind: d.kind, key: d.key, fireAt: d.fireAt, taskId: null, urgent: false, ...text });
    }
  }

  private insert(n: {
    kind: string;
    key: string;
    fireAt: number;
    taskId: string | null;
    title: string;
    body: string;
    url: string;
    urgent: boolean;
  }): string {
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO notifications (id, owner_id, kind, key, task_id, title, body, url, urgent, fire_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`,
      )
      .run(
        id,
        this.ownerId,
        n.kind,
        n.key,
        n.taskId,
        n.title,
        n.body,
        n.url,
        n.urgent ? 1 : 0,
        iso(n.fireAt),
        iso(this.clock()),
      );
    return id;
  }

  private reminderText(task: Task, f: ReminderFire, settings: Settings, projects: Map<string, string>) {
    const project = projects.get(task.projectId) ?? '';
    const parts: string[] = [];
    const at = task.due ? dueInstant(task.due, settings.timezone) : null;
    if (f.minutesBefore !== null && at !== null) {
      parts.push(
        f.minutesBefore === 0
          ? `Now · ${formatClock(at, settings)}`
          : `In ${minutesText(f.minutesBefore)} · ${formatClock(at, settings)}`,
      );
    } else if (task.due) {
      parts.push(`Due ${dueDayLabel(task.due, settings, this.clock())}`);
    }
    if (project) parts.push(project);
    return {
      taskId: task.id,
      title: plain(task.content) || 'Reminder',
      body: parts.join(' · '),
      url: `/app/task/${task.id}`,
      urgent: f.urgent,
    };
  }

  private completedSince(ms: number): { content: string; completed_at: string }[] {
    return this.db
      .prepare(
        'SELECT content, completed_at FROM completed_occurrences WHERE owner_id = ? AND completed_at >= ? ORDER BY completed_at',
      )
      .all(this.ownerId, iso(ms)) as { content: string; completed_at: string }[];
  }

  private digestText(d: DigestFire, settings: Settings, tasks: Task[]) {
    const tz = settings.timezone;
    const { overdue, today } = tasksForDay(tasks, d.day, tz);
    const line = (t: Task) => {
      const at = t.due ? dueInstant(t.due, tz) : null;
      return `${at !== null ? `${formatClock(at, settings)} ` : ''}${plain(t.content)}`;
    };
    const list = (ts: Task[], max = 5) =>
      ts.slice(0, max).map(line).join('\n') + (ts.length > max ? `\n+${ts.length - max} more` : '');
    const dayStart = localToInstant({ date: d.day, time: { h: 0, mi: 0 } }, tz);

    switch (d.kind) {
      case 'morning': {
        const title = today.length
          ? `Today: ${plural(today.length, 'task')}${overdue.length ? `, ${overdue.length} overdue` : ''}`
          : overdue.length
            ? `${plural(overdue.length, 'overdue task')}`
            : 'Nothing due today';
        return { title, body: list([...overdue, ...today]) || 'Enjoy the free day.', url: '/app/today' };
      }
      case 'evening': {
        const done = this.completedSince(dayStart).length;
        const left = today.length + overdue.length;
        return {
          title: `Today: ${done} done${left ? `, ${left} left` : ''}`,
          body: left ? `Still open:\n${list([...overdue, ...today], 4)}` : 'All clear. Nice work.',
          url: '/app/today',
        };
      }
      case 'daily-email': {
        if (!settings.notifications.digestEmail) return null;
        const body = [
          overdue.length ? `Overdue (${overdue.length})\n${list(overdue, 50)}` : '',
          `Today (${today.length})\n${today.length ? list(today, 50) : 'Nothing due today.'}`,
        ]
          .filter(Boolean)
          .join('\n\n');
        return {
          title: `Your day: ${plural(today.length + overdue.length, 'task')}`,
          body,
          url: '/app/today',
        };
      }
      case 'weekly-email': {
        if (!settings.notifications.digestEmail) return null;
        const done = this.completedSince(dayStart - 6 * 86_400_000);
        const sections: string[] = [`Completed in the last 7 days: ${done.length}`];
        if (done.length)
          sections.push(
            done
              .slice(-30)
              .map((c) => `✓ ${plain(c.content)}`)
              .join('\n'),
          );
        if (overdue.length) sections.push(`Overdue (${overdue.length})\n${list(overdue, 20)}`);
        const ahead: string[] = [];
        for (let i = 0; i < 7; i++) {
          const day = addDays(d.day, i + 1);
          const due = tasksForDay(tasks, day, tz).today;
          if (due.length) ahead.push(`${formatDate(day)}\n${list(due, 10)}`);
        }
        sections.push(
          ahead.length ? `Coming up\n${ahead.join('\n')}` : 'Nothing scheduled for the next 7 days.',
        );
        return {
          title: `Your week: ${plural(done.length, 'task')} done`,
          body: sections.join('\n\n'),
          url: '/app/upcoming',
        };
      }
    }
  }

  private async deliverPending(now: number): Promise<void> {
    const rows = this.db
      .prepare(
        `SELECT * FROM notifications WHERE owner_id = ? AND sent_at IS NULL AND fire_at <= ? ORDER BY fire_at LIMIT 50`,
      )
      .all(this.ownerId, iso(now)) as Record<string, unknown>[];
    if (!rows.length) return;
    const settings = this.settings();
    for (const r of rows) {
      const n = toRow(r);
      // Skip a reminder whose task was completed or deleted while it waited (e.g. a snooze).
      if (n.taskId && n.kind !== 'test') {
        const t = this.db.prepare('SELECT checked, deleted_at FROM tasks WHERE id = ?').get(n.taskId) as
          { checked: number; deleted_at: string | null } | undefined;
        if (!t || t.checked || t.deleted_at) {
          this.markSent(n.id, { skipped: 'task closed' });
          continue;
        }
      }
      const result = await this.deliver(n, settings);
      this.markSent(n.id, result);
    }
  }

  private markSent(id: string, channels: Record<string, string>): void {
    this.db
      .prepare('UPDATE notifications SET sent_at = ?, channels = ? WHERE id = ?')
      .run(iso(this.clock()), JSON.stringify(channels), id);
  }

  /** Sends one notification over every channel the settings allow. Returns what happened per channel. */
  async deliver(
    n: NotificationRow,
    settings: Settings,
    only?: 'push' | 'ntfy' | 'email',
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const ns = settings.notifications;
    const isEmailDigest = n.kind === 'daily-email' || n.kind === 'weekly-email';
    const msg: Message = {
      id: n.id,
      title: n.title,
      body: n.body,
      url: n.url,
      taskId: n.taskId,
      urgent: n.urgent,
      actions: !!n.taskId,
    };
    const want = (c: 'push' | 'ntfy' | 'email') => !only || only === c;

    let pushed = 0;
    if (!isEmailDigest && want('push') && (ns.push || only === 'push') && this.channels.pushKey) {
      const subs = this.db
        .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE owner_id = ?')
        .all(this.ownerId) as { id: string; endpoint: string; p256dh: string; auth: string }[];
      const errors: string[] = [];
      for (const s of subs) {
        const res = await this.channels.push(s, msg);
        if (res === 'ok') {
          pushed++;
          this.db
            .prepare('UPDATE push_subscriptions SET last_used_at = ?, last_error = NULL WHERE id = ?')
            .run(iso(this.clock()), s.id);
        } else if (res === 'gone') {
          this.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
          errors.push('expired device removed');
        } else {
          this.db.prepare('UPDATE push_subscriptions SET last_error = ? WHERE id = ?').run(res.error, s.id);
          errors.push(res.error);
        }
      }
      out.push = subs.length
        ? `${pushed}/${subs.length} devices${errors.length ? ` (${errors[0]})` : ''}`
        : 'no devices';
    }

    const ntfyMode = only === 'ntfy' ? 'always' : ns.ntfy;
    if (
      !isEmailDigest &&
      want('ntfy') &&
      this.channels.ntfy &&
      (ntfyMode === 'always' || (ntfyMode === 'fallback' && pushed === 0))
    ) {
      try {
        await this.channels.sendNtfy(msg);
        out.ntfy = 'ok';
      } catch (e) {
        out.ntfy = errText(e);
      }
    }

    const emailIt = isEmailDigest || only === 'email' || (n.kind !== 'test' && ns.emailReminders);
    if (want('email') && emailIt && this.channels.email && ns.digestEmail) {
      try {
        const footer = this.appLink(n.url);
        await this.channels.sendEmail(ns.digestEmail, n.title, `${n.body}${footer ? `\n\n${footer}` : ''}`);
        out.email = 'ok';
      } catch (e) {
        out.email = errText(e);
      }
    }
    return out;
  }

  private appUrl = '';
  setAppUrl(url: string | undefined): this {
    this.appUrl = (url ?? '').replace(/\/$/, '');
    return this;
  }
  private appLink(path: string): string {
    return this.appUrl ? this.appUrl + path : '';
  }

  // ── Actions from the API ───────────────────────────────────────────────

  get(id: string): NotificationRow | null {
    const r = this.db
      .prepare('SELECT * FROM notifications WHERE id = ? AND owner_id = ?')
      .get(id, this.ownerId) as Record<string, unknown> | undefined;
    return r ? toRow(r) : null;
  }

  list(limit: number): { items: NotificationRow[]; unread: number } {
    const items = (
      this.db
        .prepare(
          `SELECT * FROM notifications WHERE owner_id = ? AND sent_at IS NOT NULL
           AND (channels IS NULL OR channels NOT LIKE '%"skipped"%')
           ORDER BY fire_at DESC LIMIT ?`,
        )
        .all(this.ownerId, limit) as Record<string, unknown>[]
    ).map(toRow);
    const unread = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM notifications WHERE owner_id = ? AND sent_at IS NOT NULL AND read_at IS NULL
           AND (channels IS NULL OR channels NOT LIKE '%"skipped"%')`,
        )
        .get(this.ownerId) as { n: number }
    ).n;
    return { items, unread };
  }

  markRead(ids?: string[]): void {
    const now = iso(this.clock());
    if (!ids) {
      this.db
        .prepare('UPDATE notifications SET read_at = ? WHERE owner_id = ? AND read_at IS NULL')
        .run(now, this.ownerId);
      return;
    }
    const stmt = this.db.prepare(
      'UPDATE notifications SET read_at = ? WHERE id = ? AND owner_id = ? AND read_at IS NULL',
    );
    for (const id of ids) stmt.run(now, id, this.ownerId);
  }

  clear(): void {
    this.db.prepare('DELETE FROM notifications WHERE owner_id = ? AND sent_at IS NOT NULL').run(this.ownerId);
  }

  /** Completes the notification's task (a recurring one moves to its next date). */
  complete(id: string): 'ok' | 'not_found' | 'already' {
    const n = this.get(id);
    if (!n?.taskId) return 'not_found';
    this.db
      .prepare('UPDATE notifications SET read_at = ? WHERE owner_id = ? AND task_id = ? AND read_at IS NULL')
      .run(iso(this.clock()), this.ownerId, n.taskId);
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE id = ? AND owner_id = ?')
      .get(n.taskId, this.ownerId) as Record<string, unknown> | undefined;
    if (!row) return 'not_found';
    const task = rowToObject<Task>('tasks', row);
    if (task.checked || task.deletedAt) return 'already';
    const type = task.due?.isRecurring ? 'task_close' : 'task_complete';
    const res = this.engine.sync({
      commands: [{ type, uuid: ulid(), args: { id: task.id } }],
      resourceTypes: [],
    });
    const status = Object.values(res.syncStatus)[0];
    return status === 'ok' ? 'ok' : 'not_found';
  }

  /** Rings again in `minutes`. */
  snooze(id: string, minutes: number): NotificationRow | null {
    const n = this.get(id);
    if (!n) return null;
    this.markRead([id]);
    const now = this.clock();
    const newId = this.insert({
      kind: 'snooze',
      key: `s:${id}:${now}`,
      fireAt: now + minutes * 60_000,
      taskId: n.taskId,
      title: n.title,
      body: n.body.startsWith('Snoozed')
        ? n.body
        : `Snoozed ${minutesText(minutes)}${n.body ? ` · ${n.body}` : ''}`,
      url: n.url,
      urgent: n.urgent,
    });
    return this.get(newId);
  }

  /** Sends a test message now over one or all channels. */
  async test(channel?: 'push' | 'ntfy' | 'email'): Promise<Record<string, string>> {
    const now = this.clock();
    const id = this.insert({
      kind: 'test',
      key: `t:${now}:${ulid()}`,
      fireAt: now,
      taskId: null,
      title: 'Test notification',
      body: `Sent ${formatClock(now, this.settings())}. Notifications are working.`,
      url: '/app/today',
      urgent: false,
    });
    const n = this.get(id)!;
    const result = await this.deliver(n, this.settings(), channel);
    this.markSent(id, result);
    return result;
  }

  // ── Push subscriptions ─────────────────────────────────────────────────

  subscriptions(): SubscriptionRow[] {
    return (
      this.db
        .prepare(
          'SELECT id, endpoint, device, created_at, last_used_at, last_error FROM push_subscriptions WHERE owner_id = ? ORDER BY created_at',
        )
        .all(this.ownerId) as Record<string, string | null>[]
    ).map((r) => ({
      id: r.id!,
      endpoint: r.endpoint!,
      device: r.device ?? '',
      createdAt: r.created_at!,
      lastUsedAt: r.last_used_at ?? null,
      lastError: r.last_error ?? null,
    }));
  }

  subscribe(endpoint: string, p256dh: string, auth: string, device: string): string {
    const existing = this.db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(endpoint) as
      { id: string } | undefined;
    if (existing) {
      this.db
        .prepare(
          'UPDATE push_subscriptions SET p256dh = ?, auth = ?, device = ?, last_error = NULL WHERE id = ?',
        )
        .run(p256dh, auth, device, existing.id);
      return existing.id;
    }
    const id = ulid();
    this.db
      .prepare(
        'INSERT INTO push_subscriptions (id, owner_id, endpoint, p256dh, auth, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, this.ownerId, endpoint, p256dh, auth, device, iso(this.clock()));
    return id;
  }

  unsubscribe(by: { id?: string; endpoint?: string }): void {
    if (by.id)
      this.db
        .prepare('DELETE FROM push_subscriptions WHERE id = ? AND owner_id = ?')
        .run(by.id, this.ownerId);
    if (by.endpoint)
      this.db
        .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND owner_id = ?')
        .run(by.endpoint, this.ownerId);
  }
}
