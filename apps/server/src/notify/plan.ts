/**
 * Pure scheduling: which reminders and digests fall inside a time window, and how recurring
 * reminders move on. No I/O here, so it can be tested with plain objects.
 */
import {
  addDays,
  compareDates,
  formatDate,
  instantToLocal,
  isoWeekday,
  localToInstant,
  nextDue,
  parseDueDate,
  type CivilDate,
  type DateContext,
  type Due,
  type Reminder,
  type Task,
} from '@todontist/core';
import type { Settings } from '@todontist/sync';

export interface Window {
  /** Exclusive start (ms) */
  from: number;
  /** Inclusive end (ms), i.e. "now" */
  to: number;
}

export interface ReminderFire {
  key: string;
  taskId: string;
  reminderId: string;
  fireAt: number;
  urgent: boolean;
  /** Minutes before the task's time (relative reminders), else null */
  minutesBefore: number | null;
}

export interface Advance {
  reminderId: string;
  due: Due;
}

export type DigestKind = 'morning' | 'evening' | 'daily-email' | 'weekly-email';

export interface DigestFire {
  key: string;
  kind: DigestKind;
  fireAt: number;
  day: CivilDate;
}

export function dateContext(settings: Settings, now: number): DateContext {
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

/** The instant a due happens; all-day dues count as `allDayAt` (minutes after midnight) or null. */
export function dueInstant(due: Due, tz: string, allDayAt: number | null = null): number | null {
  const p = parseDueDate(due.date);
  if (!p) return null;
  if (p.utc) return Date.parse(due.date);
  if (!p.local.time) {
    if (allDayAt === null) return null;
    return localToInstant(
      { date: p.local.date, time: { h: Math.floor(allDayAt / 60), mi: allDayAt % 60 } },
      tz,
    );
  }
  return localToInstant(p.local, tz);
}

/** The local calendar day of a due. */
export function dueDay(due: Due, tz: string): CivilDate | null {
  const p = parseDueDate(due.date);
  if (!p) return null;
  return p.utc ? instantToLocal(Date.parse(due.date), tz).date : p.local.date;
}

/** Reminders without a time ring at 9:00. */
const ALL_DAY_REMINDER_AT = 9 * 60;

export function planReminders(
  tasks: Task[],
  reminders: Reminder[],
  settings: Settings,
  win: Window,
): { fires: ReminderFire[]; advances: Advance[] } {
  const tz = settings.timezone;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const fires: ReminderFire[] = [];
  const advances: Advance[] = [];
  for (const r of reminders) {
    if (r.deletedAt) continue;
    const task = byId.get(r.taskId);
    if (!task || task.checked || task.deletedAt) continue;

    if (r.type === 'relative') {
      if (!task.due || r.minuteOffset === null) continue;
      const at = dueInstant(task.due, tz);
      if (at === null) continue;
      const fireAt = at - r.minuteOffset * 60_000;
      if (fireAt > win.from && fireAt <= win.to) {
        fires.push({
          key: `r:${r.id}:${task.due.date}:${r.minuteOffset}`,
          taskId: task.id,
          reminderId: r.id,
          fireAt,
          urgent: r.isUrgent,
          minutesBefore: r.minuteOffset,
        });
      }
      continue;
    }

    if (!r.due) continue;
    const fireAt = dueInstant(r.due, tz, ALL_DAY_REMINDER_AT);
    if (fireAt === null) continue;
    if (fireAt > win.from && fireAt <= win.to) {
      fires.push({
        key: `r:${r.id}:${r.due.date}`,
        taskId: task.id,
        reminderId: r.id,
        fireAt,
        urgent: r.isUrgent,
        minutesBefore: null,
      });
    }
    // A repeating reminder that has rung (or was missed) moves on to its next time in the future.
    if (r.due.isRecurring && fireAt <= win.to) {
      const next = advanceDue(r.due, win.to, settings);
      if (next) advances.push({ reminderId: r.id, due: next });
    }
  }
  // Two reminders for the same task at the same moment (say an automatic one and a manual one) ring once.
  const seen = new Set<string>();
  const unique = fires.filter((f) => {
    const k = `${f.taskId}@${f.fireAt}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { fires: unique, advances };
}

/** The first occurrence after `now`, or null when the rule has ended or can't be read. */
export function advanceDue(due: Due, now: number, settings: Settings): Due | null {
  const tz = settings.timezone;
  let cur = due;
  for (let i = 0; i < 400; i++) {
    let next: Due | null;
    try {
      next = nextDue(cur, now, dateContext(settings, now));
    } catch {
      return null;
    }
    if (!next || next.date === cur.date) return null;
    const at = dueInstant(next, tz, ALL_DAY_REMINDER_AT);
    if (at === null) return null;
    if (at > now) return next;
    cur = next;
  }
  return null;
}

const toMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Digests whose local time falls inside the window (checks today and yesterday for midnight). */
export function planDigests(
  settings: Settings,
  win: Window,
  email: { daily: boolean; weekly: boolean },
): DigestFire[] {
  const tz = settings.timezone;
  const n = settings.notifications;
  const out: DigestFire[] = [];
  const today = instantToLocal(win.to, tz).date;
  const emailTime = n.morningOverviewTime ?? '07:00';
  for (const day of [addDays(today, -1), today]) {
    const at = (clock: string) => {
      const m = toMinutes(clock);
      return localToInstant({ date: day, time: { h: Math.floor(m / 60), mi: m % 60 } }, tz);
    };
    const add = (kind: DigestKind, clock: string | null, when = true) => {
      if (!clock || !when) return;
      const fireAt = at(clock);
      if (fireAt > win.from && fireAt <= win.to)
        out.push({ key: `d:${kind}:${formatDate(day)}`, kind, fireAt, day });
    };
    add('morning', n.morningOverviewTime);
    add('evening', n.eveningReviewTime);
    add('daily-email', emailTime, email.daily && n.dailyDigestEmail);
    add(
      'weekly-email',
      emailTime,
      email.weekly && n.weeklyDigestEmail && isoWeekday(day) === n.weeklyDigestDay,
    );
  }
  return out;
}

/** Splits open tasks into overdue and due-today for a given local day. */
export function tasksForDay(tasks: Task[], day: CivilDate, tz: string): { overdue: Task[]; today: Task[] } {
  const overdue: Task[] = [];
  const today: Task[] = [];
  for (const t of tasks) {
    if (t.checked || t.deletedAt || !t.due) continue;
    const d = dueDay(t.due, tz);
    if (!d) continue;
    const c = compareDates(d, day);
    if (c < 0) overdue.push(t);
    else if (c === 0) today.push(t);
  }
  const byTime = (a: Task, b: Task) =>
    a.due!.date < b.due!.date ? -1 : a.due!.date > b.due!.date ? 1 : a.priority - b.priority;
  return { overdue: overdue.sort(byTime), today: today.sort(byTime) };
}

/** Markdown-ish task text as plain text for a notification. */
export function plain(content: string): string {
  return content
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatClock(ms: number, settings: Settings): string {
  const t = instantToLocal(ms, settings.timezone).time!;
  if (settings.timeFormat === '24h')
    return `${String(t.h).padStart(2, '0')}:${String(t.mi).padStart(2, '0')}`;
  const h = t.h % 12 || 12;
  return `${h}${t.mi ? `:${String(t.mi).padStart(2, '0')}` : ''} ${t.h < 12 ? 'AM' : 'PM'}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "today 3 PM", "tomorrow", "yesterday", "Dec 20 9 AM" */
export function dueDayLabel(due: Due, settings: Settings, now: number): string {
  const tz = settings.timezone;
  const day = dueDay(due, tz);
  if (!day) return due.string;
  const today = instantToLocal(now, tz).date;
  const diff = compareDates(day, today);
  const name =
    diff === 0
      ? 'today'
      : diff === 1
        ? 'tomorrow'
        : diff === -1
          ? 'yesterday'
          : settings.dateFormat === 'DMY'
            ? `${day.d} ${MONTHS[day.m - 1]}`
            : `${MONTHS[day.m - 1]} ${day.d}`;
  const at = dueInstant(due, tz);
  return at === null ? name : `${name} ${formatClock(at, settings)}`;
}
