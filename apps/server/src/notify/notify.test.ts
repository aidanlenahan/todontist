import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@todontist/sync';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import type { Channels, Message, PushResult, PushTarget } from './channels.js';
import { advanceDue, planDigests, planReminders } from './plan.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

const T = (s: string) => Date.parse(s);

class FakeChannels implements Channels {
  pushKey: string | null = 'test-public-key';
  ntfy: { url: string; topic: string } | null = { url: 'https://ntfy.example', topic: 'topic' };
  email = true;
  pushed: { target: PushTarget; msg: Message }[] = [];
  ntfied: Message[] = [];
  emailed: { to: string; subject: string; text: string }[] = [];
  pushResult: PushResult = 'ok';
  async push(target: PushTarget, msg: Message) {
    this.pushed.push({ target, msg });
    return this.pushResult;
  }
  async sendNtfy(msg: Message) {
    this.ntfied.push(msg);
  }
  async sendEmail(to: string, subject: string, text: string) {
    this.emailed.push({ to, subject, text });
  }
}

function setup(start = '2026-12-07T14:00:00Z') {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-notify-'));
  const config = loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' });
  const channels = new FakeChannels();
  let now = T(start);
  const a = createApp(config, {
    db: openDatabase(':memory:'),
    channels,
    clock: () => now,
    // Recurring tasks advance from the test's clock, not today's date.
    engine: { clock: () => new Date(now) },
  });
  const run = (commands: { type: string; args: Record<string, unknown>; tempId?: string }[]) =>
    loose(
      a.engine.sync({
        commands: commands.map((c, i) => ({ ...c, uuid: `${c.type}-${Math.random()}-${i}` })),
      }),
    );
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await a.request(`/api/v1${p}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: loose(await res.json()) };
  };
  run([{ type: 'settings_update', args: { timezone: 'America/New_York', autoReminderMinutes: null } }]);
  return {
    a,
    channels,
    run,
    call,
    /** Moves the clock and runs one scheduler pass. */
    at: async (iso: string) => {
      now = T(iso);
      await a.notifier.tick();
    },
    addTask(content: string, date: string, extra: Record<string, unknown> = {}) {
      const r = run([
        { type: 'task_add', tempId: 'x', args: { content, due: { date, string: '', ...extra } } },
      ]);
      return r.tempIdMapping.x as string;
    },
  };
}

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  timezone: 'America/New_York',
  ...patch,
});

describe('planning', () => {
  const task = (id: string, date: string, isRecurring = false, string = '') =>
    loose({
      id,
      content: id,
      checked: false,
      deletedAt: null,
      due: { date, timezone: null, string, lang: 'en', isRecurring },
    });
  const rem = (r: Record<string, unknown>) =>
    loose({ deletedAt: null, isUrgent: false, due: null, minuteOffset: null, ...r });

  it('finds relative reminders inside the window, keyed per occurrence', () => {
    const { fires } = planReminders(
      [task('a', '2026-12-07T10:00:00')],
      [rem({ id: 'r1', taskId: 'a', type: 'relative', minuteOffset: 30 })],
      settings(),
      { from: T('2026-12-07T14:29:00Z'), to: T('2026-12-07T14:30:00Z') },
    );
    expect(fires).toEqual([
      expect.objectContaining({ key: 'r:r1:2026-12-07T10:00:00:30', minutesBefore: 30 }),
    ]);
  });

  it('rings once when two reminders of a task fall on the same moment', () => {
    const { fires } = planReminders(
      [task('a', '2026-12-07T10:00:00')],
      [
        rem({ id: 'auto', taskId: 'a', type: 'relative', minuteOffset: 0 }),
        rem({
          id: 'mine',
          taskId: 'a',
          type: 'absolute',
          due: { date: '2026-12-07T10:00:00', timezone: null, string: '', lang: 'en', isRecurring: false },
        }),
      ],
      settings(),
      { from: T('2026-12-07T14:59:00Z'), to: T('2026-12-07T15:00:00Z') },
    );
    expect(fires.map((f) => f.reminderId)).toEqual(['auto']);
  });

  it('ignores all-day tasks for relative reminders and closed tasks entirely', () => {
    const { fires } = planReminders(
      [task('a', '2026-12-07'), { ...task('b', '2026-12-07T10:00:00'), checked: true }],
      [
        rem({ id: 'r1', taskId: 'a', type: 'relative', minuteOffset: 0 }),
        rem({ id: 'r2', taskId: 'b', type: 'relative', minuteOffset: 0 }),
      ],
      settings(),
      { from: 0, to: T('2027-01-01T00:00:00Z') },
    );
    expect(fires).toEqual([]);
  });

  it('moves a repeating reminder to its next time once it has rung, skipping missed ones', () => {
    const due = {
      date: '2026-12-01T08:00:00',
      timezone: null,
      string: 'every day 8am',
      lang: 'en',
      isRecurring: true,
    };
    const { fires, advances } = planReminders(
      [task('a', '2026-12-20')],
      [rem({ id: 'r1', taskId: 'a', type: 'absolute', due })],
      settings(),
      { from: T('2026-12-07T12:00:00Z'), to: T('2026-12-07T14:00:00Z') },
    );
    expect(fires).toEqual([]); // Dec 1 is long past
    expect(advances).toEqual([
      { reminderId: 'r1', due: expect.objectContaining({ date: '2026-12-08T08:00:00' }) },
    ]);
    expect(advanceDue({ ...due, string: 'every! zzz' }, T('2026-12-07T14:00:00Z'), settings())).toBeNull();
  });

  it('plans digests at their local times, weekly only on its day', () => {
    const s = settings({
      notifications: {
        ...DEFAULT_SETTINGS.notifications,
        morningOverviewTime: '08:00',
        eveningReviewTime: '21:00',
        weeklyDigestDay: 1,
      },
    });
    // Monday Dec 7 2026, 08:00 New York = 13:00Z
    const win = { from: T('2026-12-07T12:59:30Z'), to: T('2026-12-07T13:00:00Z') };
    expect(planDigests(s, win, { daily: true, weekly: true }).map((d) => d.key)).toEqual([
      'd:morning:2026-12-07',
      'd:weekly-email:2026-12-07',
    ]);
    expect(planDigests(s, win, { daily: false, weekly: false }).map((d) => d.kind)).toEqual(['morning']);
  });
});

describe('notifier', () => {
  it('rings a reminder once over push, with ntfy only as a fallback', async () => {
    const n = setup('2026-12-07T14:00:00Z'); // 9:00 New York
    const id = n.addTask('Call **Sam**', '2026-12-07T09:30:00');
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 15 } }]);
    await n.call('POST', '/push/subscriptions', {
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'k', auth: 'a' },
      device: 'Phone',
    });

    await n.at('2026-12-07T14:14:50Z');
    expect(n.channels.pushed).toHaveLength(0);
    await n.at('2026-12-07T14:15:10Z');
    expect(n.channels.pushed).toHaveLength(1);
    expect(n.channels.pushed[0]!.msg).toMatchObject({
      title: 'Call Sam',
      body: 'In 15 min · 9:30 AM · Inbox',
      taskId: id,
      actions: true,
    });
    expect(n.channels.ntfied).toHaveLength(0);
    await n.at('2026-12-07T14:15:40Z');
    expect(n.channels.pushed).toHaveLength(1);

    const list = await n.call('GET', '/notifications');
    expect(list.body.unread).toBe(1);
    expect(list.body.items[0]).toMatchObject({ title: 'Call Sam', channels: { push: '1/1 devices' } });
  });

  it('falls back to ntfy when push fails, and drops expired devices', async () => {
    const n = setup();
    const id = n.addTask('Stretch', '2026-12-07T09:01:00');
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 0 } }]);
    await n.call('POST', '/push/subscriptions', {
      endpoint: 'https://push.example/old',
      keys: { p256dh: 'k', auth: 'a' },
    });
    n.channels.pushResult = 'gone';
    await n.at('2026-12-07T14:01:05Z');
    expect(n.channels.ntfied.map((m) => m.title)).toEqual(['Stretch']);
    expect((await n.call('GET', '/push/subscriptions')).body.items).toEqual([]);
  });

  it('sends ntfy too when set to always, and email when asked', async () => {
    const n = setup();
    n.run([
      {
        type: 'settings_update',
        args: { notifications: { ntfy: 'always', emailReminders: true, digestEmail: 'me@example.com' } },
      },
    ]);
    const id = n.addTask('Pay rent', '2026-12-07T09:01:00');
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 0 } }]);
    await n.call('POST', '/push/subscriptions', {
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'k', auth: 'a' },
    });
    await n.at('2026-12-07T14:01:05Z');
    expect(n.channels.pushed).toHaveLength(1);
    expect(n.channels.ntfied).toHaveLength(1);
    expect(n.channels.emailed).toEqual([
      expect.objectContaining({ to: 'me@example.com', subject: 'Pay rent' }),
    ]);
  });

  it('skips reminders missed during long downtime', async () => {
    const n = setup('2026-12-07T10:00:00Z');
    const id = n.addTask('Old', '2026-12-07T06:00:00');
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 0 } }]);
    await n.at('2026-12-07T10:00:00Z');
    await n.at('2026-12-07T13:00:00Z'); // 11:00Z ring time is 2 h back
    expect(n.channels.ntfied).toHaveLength(0);
  });

  it('advances a repeating reminder after it rings so clients see the next time', async () => {
    const n = setup('2026-12-07T12:59:00Z');
    const id = n.addTask('Meds', '2026-12-20');
    n.run([
      {
        type: 'reminder_add',
        args: {
          taskId: id,
          type: 'absolute',
          due: { date: '2026-12-07T08:00:00', string: 'every day 8am', isRecurring: true },
        },
      },
    ]);
    await n.at('2026-12-07T13:00:10Z');
    expect(n.channels.ntfied.map((m) => m.title)).toEqual(['Meds']);
    const r = loose(n.a.engine.sync({ syncToken: '*', resourceTypes: ['reminders'] })).reminders[0];
    expect(r.due.date).toBe('2026-12-08T08:00:00');
  });

  it('completes and snoozes from a notification', async () => {
    const n = setup();
    const id = n.addTask('Water plants', '2026-12-07T09:01:00', {
      string: 'every day 9:01am',
      isRecurring: true,
    });
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 0 } }]);
    await n.at('2026-12-07T14:01:05Z');
    const first = (await n.call('GET', '/notifications')).body.items[0];

    const snoozed = await n.call('POST', `/notifications/${first.id}/snooze`, { minutes: 10 });
    expect(snoozed.body.fireAt).toBe('2026-12-07T14:11:05.000Z');
    await n.at('2026-12-07T14:11:10Z');
    expect(n.channels.ntfied.map((m) => m.body)).toEqual([
      'Now · 9:01 AM · Inbox',
      'Snoozed 10 min · Now · 9:01 AM · Inbox',
    ]);

    const done = await n.call('POST', `/notifications/${first.id}/complete`);
    expect(done.body).toEqual({ ok: true, status: 'ok' });
    const task = loose(n.a.engine.sync({ syncToken: '*', resourceTypes: ['tasks'] })).tasks.find(
      (t: { id: string }) => t.id === id,
    );
    expect(task.due.date).toBe('2026-12-08T09:01:00');
    expect((await n.call('GET', '/notifications')).body.unread).toBe(0);
  });

  it('drops a snoozed reminder when the task gets completed meanwhile', async () => {
    const n = setup();
    const id = n.addTask('Email Jo', '2026-12-07T09:01:00');
    n.run([{ type: 'reminder_add', args: { taskId: id, type: 'relative', minuteOffset: 0 } }]);
    await n.at('2026-12-07T14:01:05Z');
    const first = (await n.call('GET', '/notifications')).body.items[0];
    await n.call('POST', `/notifications/${first.id}/snooze`, { minutes: 5 });
    n.run([{ type: 'task_complete', args: { id } }]);
    await n.at('2026-12-07T14:07:00Z');
    expect(n.channels.ntfied).toHaveLength(1);
    expect((await n.call('GET', '/notifications')).body.items).toHaveLength(1);
  });

  it('sends the morning overview and the daily digest email', async () => {
    const n = setup('2026-12-07T12:59:40Z');
    n.run([
      {
        type: 'settings_update',
        args: {
          notifications: {
            morningOverviewTime: '08:00',
            dailyDigestEmail: true,
            digestEmail: 'me@example.com',
          },
        },
      },
    ]);
    n.addTask('Standup', '2026-12-07T09:30:00');
    n.addTask('Taxes', '2026-12-01');
    await n.at('2026-12-07T13:00:05Z');
    expect(n.channels.ntfied[0]).toMatchObject({
      title: 'Today: 1 task, 1 overdue',
      body: 'Taxes\n9:30 AM Standup',
    });
    expect(n.channels.emailed[0]).toMatchObject({ subject: 'Your day: 2 tasks' });
    expect(n.channels.emailed[0]!.text).toContain('Overdue (1)\nTaxes');
  });

  it('exposes channel config and a test endpoint', async () => {
    const n = setup();
    const cfg = await n.call('GET', '/notify/config');
    expect(cfg.body).toEqual({
      push: { publicKey: 'test-public-key' },
      ntfy: { url: 'https://ntfy.example', topic: 'topic', subscribeUrl: 'https://ntfy.example/topic' },
      email: true,
    });
    const t = await n.call('POST', '/notify/test', { channel: 'ntfy' });
    expect(t.body.result).toEqual({ ntfy: 'ok' });
    expect((await n.call('POST', '/notify/test', { channel: 'fax' })).status).toBe(400);
    await n.call('POST', '/notifications/read', {});
    expect((await n.call('GET', '/notifications')).body.unread).toBe(0);
  });
});
