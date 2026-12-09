import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { addressToken, cleanBody, htmlToText } from './inbound-email.js';
import { fold, icsText } from './ical.js';
import { sign } from './webhooks.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loose = (v: unknown): any => v;

function setup(env: Record<string, string> = {}, fetchImpl?: typeof fetch) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-int-'));
  const config = loadConfig({
    AUTH_MODE: 'dev',
    DATA_DIR: dataDir,
    STATIC_DIR: '/nonexistent',
    APP_URL: 'https://todo.example.com',
    ...env,
  });
  const now = Date.parse('2026-12-09T15:00:00Z');
  const a = createApp(config, {
    db: openDatabase(':memory:'),
    clock: () => now,
    engine: { clock: () => new Date(now) },
    fetch: fetchImpl,
  });
  let n = 0;
  const run = (type: string, args: Record<string, unknown>, tempId?: string) =>
    loose(a.engine.sync({ commands: [{ type, args, tempId, uuid: `u${n++}` }] }));
  const add = (content: string, extra: Record<string, unknown> = {}) =>
    run('task_add', { content, ...extra }, 't').tempIdMapping.t as string;
  const json = async (p: string, init?: RequestInit) => {
    const r = await a.request(p, init);
    return { status: r.status, body: loose(await r.json().catch(() => null)) };
  };
  const post = (p: string, body: unknown) =>
    json(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  run('settings_update', { timezone: 'America/New_York' });
  return { a, run, add, json, post, dataDir };
}

const email = (o: { to: string; from?: string; subject: string; body?: string; attachment?: boolean }) =>
  [
    `From: Me <${o.from ?? 'me@example.com'}>`,
    `To: ${o.to}`,
    `Subject: ${o.subject}`,
    'MIME-Version: 1.0',
    ...(o.attachment
      ? [
          'Content-Type: multipart/mixed; boundary="b1"',
          '',
          '--b1',
          'Content-Type: text/plain; charset=utf-8',
          '',
          o.body ?? '',
          '--b1',
          'Content-Type: text/plain; name="notes.txt"',
          'Content-Disposition: attachment; filename="notes.txt"',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from('hello file').toString('base64'),
          '--b1--',
        ]
      : ['Content-Type: text/plain; charset=utf-8', '', o.body ?? '']),
  ].join('\r\n');

describe('calendar feed', () => {
  it('escapes and folds lines', () => {
    expect(icsText('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
    const long = `SUMMARY:${'é'.repeat(60)}`;
    const folded = fold(long);
    expect(folded.split('\r\n ').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
  });

  it('serves open dated tasks: all-day, timed with duration, repeats expanded, deadlines', async () => {
    const { add, post, a, run } = setup();
    add('Pay rent', { due: { date: '2026-12-10', string: 'dec 10' } });
    add('Dentist', {
      due: { date: '2026-12-11T09:30:00', string: 'dec 11 9:30' },
      duration: { amount: 45, unit: 'minute' },
    });
    add('Standup', { due: { date: '2026-12-09T10:00:00', string: 'every weekday 10am', isRecurring: true } });
    const done = add('Done already', { due: { date: '2026-12-10', string: 'dec 10' } });
    run('task_complete', { id: done });
    add('Report', { deadline: { date: '2026-12-20' } });
    add('No date');
    const feed = (await post('/api/v1/feeds', { kind: 'ical', projectId: null })).body;
    expect(feed.token).toMatch(/^[a-z2-7]{24}$/);
    const res = await a.request(`/ical/${feed.token}.ics`);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    const ics = (await res.text()).replace(/\r\n /g, '');
    expect(ics).toContain('SUMMARY:Pay rent');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261210');
    expect(ics).toContain('DTEND;VALUE=DATE:20261211');
    // 9:30 New York = 14:30 UTC, 45 minutes long.
    expect(ics).toContain('DTSTART:20261211T143000Z');
    expect(ics).toContain('DTEND:20261211T151500Z');
    expect(ics).toContain('SUMMARY:Deadline: Report');
    expect(ics).not.toContain('Done already');
    expect(ics).not.toContain('No date');
    expect(ics.match(/SUMMARY:Standup/g)!.length).toBeGreaterThan(100);
    expect(ics).toContain('URL:https://todo.example.com/app/task/');
    expect((await a.request('/ical/aaaaaaaaaaaaaaaaaaaaaaaa.ics')).status).toBe(404);
  });

  it('per-project feeds only show that project, and a reset breaks the old link', async () => {
    const { add, post, a, run } = setup();
    const p = run('project_add', { name: 'Work' }, 'p').tempIdMapping.p as string;
    add('Work thing', { projectId: p, due: { date: '2026-12-10', string: 'dec 10' } });
    add('Home thing', { due: { date: '2026-12-10', string: 'dec 10' } });
    const feed = (await post('/api/v1/feeds', { kind: 'ical', projectId: p })).body;
    const ics = await (await a.request(`/ical/${feed.token}.ics`)).text();
    expect(ics).toContain('Work thing');
    expect(ics).not.toContain('Home thing');
    expect(ics).toContain('X-WR-CALNAME:Todontist: Work');
    const again = (await post('/api/v1/feeds', { kind: 'ical', projectId: p })).body;
    expect(again.token).toBe(feed.token);
    const reset = (await post(`/api/v1/feeds/${feed.id}/reset`, {})).body;
    expect(reset.token).not.toBe(feed.token);
    expect((await a.request(`/ical/${feed.token}.ics`)).status).toBe(404);
  });
});

describe('email to task', () => {
  it('reads tokens and cleans bodies', () => {
    expect(addressToken('tasks+abc@example.com')).toBe('abc');
    expect(addressToken('Me <Tasks+ABC@example.com>')).toBe('abc');
    expect(addressToken('tasks@example.com')).toBeNull();
    expect(cleanBody('Hi\n> quoted\nthere\n-- \nsig')).toBe('Hi\nthere');
    expect(htmlToText('<p>One</p><p>Two &amp; three</p>')).toBe('One\nTwo & three');
  });

  const env = {
    INBOUND_EMAIL_SECRET: 's3cret',
    INBOUND_EMAIL_ADDRESS: 'tasks@example.com',
    INBOUND_EMAIL_ALLOWED_SENDERS: 'me@example.com',
  };
  const send = (
    a: ReturnType<typeof setup>['a'],
    raw: string,
    to: string,
    from = 'me@example.com',
    secret = 's3cret',
  ) =>
    a.request('/api/v1/inbound-email', {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'x-todontist-to': to, 'x-todontist-from': from },
      body: raw,
    });

  it('adds a task from the subject with Quick Add syntax, body as description, attachments as comments', async () => {
    const s = setup(env);
    const work = s.run('project_add', { name: 'Work' }, 'p').tempIdMapping.p as string;
    s.run('label_add', { name: 'calls' });
    const feed = (await s.post('/api/v1/feeds', { kind: 'email', projectId: work })).body;
    const to = `tasks+${feed.token}@example.com`;
    const res = await send(
      s.a,
      email({
        to,
        subject: 'Fwd: Call Sam tomorrow 3pm p1 @calls',
        body: 'Number is 555\n> old reply',
        attachment: true,
      }),
      to,
      'someone@else.com', // a project address doesn't need an allowed sender
    );
    expect(res.status).toBe(200);
    const { taskId } = loose(await res.json());
    const t = s.a.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<
      string,
      string | number
    >;
    expect(t).toMatchObject({ content: 'Call Sam', project_id: work, priority: 1 });
    expect(JSON.parse(t.labels as string)).toEqual(['calls']);
    expect(JSON.parse(t.due as string).date).toBe('2026-12-10T15:00:00');
    expect(t.description).toContain('Number is 555');
    expect(t.description).not.toContain('old reply');
    const comments = s.a.db.prepare('SELECT * FROM comments WHERE task_id = ?').all(taskId) as {
      attachment: string;
    }[];
    expect(comments).toHaveLength(1);
    expect(JSON.parse(comments[0]!.attachment).fileName).toBe('notes.txt');
  });

  it('the plain address goes to the Inbox, only from allowed senders', async () => {
    const s = setup(env);
    const ok = await send(s.a, email({ to: 'tasks@example.com', subject: 'Buy milk' }), 'tasks@example.com');
    expect(ok.status).toBe(200);
    const bad = await send(
      s.a,
      email({ to: 'tasks@example.com', subject: 'Spam' }),
      'tasks@example.com',
      'x@spam.com',
    );
    expect(bad.status).toBe(403);
    const unknown = await send(
      s.a,
      email({ to: 'tasks+zzzzzzzzzzzzzzzzzzzzzzzz@example.com', subject: 'x' }),
      'tasks+zzzzzzzzzzzzzzzzzzzzzzzz@example.com',
    );
    expect(unknown.status).toBe(404);
    const wrongSecret = await send(
      s.a,
      email({ to: 'tasks@example.com', subject: 'x' }),
      'tasks@example.com',
      'me@example.com',
      'nope',
    );
    expect(wrongSecret.status).toBe(401);
  });

  it('is off without a secret', async () => {
    const s = setup();
    const r = await send(
      s.a,
      email({ to: 'tasks@example.com', subject: 'x' }),
      'tasks@example.com',
      'me@example.com',
      '',
    );
    expect(r.status).toBe(401);
    expect((await s.json('/api/v1/feeds')).body.email.enabled).toBe(false);
  });
});

describe('webhooks', () => {
  it('posts signed events from the log, in order, and retries from where it failed', async () => {
    const calls: { body: string; sig: string }[] = [];
    let fail = false;
    const fake = (async (_url: string, init: RequestInit) => {
      if (fail) return new Response('no', { status: 500 });
      calls.push({
        body: init.body as string,
        sig: (init.headers as Record<string, string>)['x-todontist-signature']!,
      });
      return new Response('ok');
    }) as unknown as typeof fetch;
    const s = setup({}, fake);
    s.add('before the webhook existed');
    const created = (
      await s.post('/api/v1/webhooks', {
        url: 'https://hooks.example.com/x',
        events: ['task.added', 'task.completed'],
      })
    ).body;
    expect(created.secret).toMatch(/^whsec_/);
    const id = s.add('A');
    s.run('project_add', { name: 'ignored' });
    s.run('task_complete', { id });
    await s.a.webhooks.run();
    const events = calls.map((c) => JSON.parse(c.body));
    expect(events.map((e) => e.event)).toEqual(['task.added', 'task.completed']);
    expect(events[0].data.content).toBe('A');
    expect(calls[0]!.sig).toBe(sign(created.secret, calls[0]!.body));

    fail = true;
    s.add('B');
    await s.a.webhooks.run();
    expect((await s.json('/api/v1/webhooks')).body.webhooks[0]).toMatchObject({
      failures: 1,
      lastStatus: 500,
    });
    fail = false;
    await s.a.webhooks.run();
    expect(calls.map((c) => JSON.parse(c.body).data.content)).toEqual(['A', 'A', 'B']);
    expect((await s.json('/api/v1/webhooks')).body.webhooks[0].failures).toBe(0);
  });

  it('rejects bad urls and unknown events', async () => {
    const s = setup();
    expect((await s.post('/api/v1/webhooks', { url: 'ftp://x', events: ['*'] })).status).toBe(400);
    expect(
      (await s.post('/api/v1/webhooks', { url: 'https://x.com', events: ['task.exploded'] })).status,
    ).toBe(400);
  });
});
