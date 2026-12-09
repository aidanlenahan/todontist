import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createToken } from '../db/tokens.js';
import { safePath } from '../log.js';

function setup() {
  const app = createApp(loadConfig({ AUTH_MODE: 'dev', DATA_DIR: '/tmp', STATIC_DIR: '/nonexistent' }), {
    db: openDatabase(':memory:'),
  });
  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { app, json };
}

describe('ops', () => {
  it('serves Prometheus metrics to the owner only', async () => {
    const { app } = setup();
    await app.request('/api/v1/labels');
    await app.request('/api/v1/nope');
    const text = await (await app.request('/api/v1/metrics')).text();
    expect(text).toContain('todontist_http_requests_total{status="2xx"} 1');
    expect(text).toContain('todontist_http_requests_total{status="4xx"} 1');
    expect(text).toMatch(/todontist_http_request_duration_seconds_count \d+/);
    expect(text).toContain('todontist_tasks_open 0');
    expect(text).toMatch(/todontist_db_bytes \d+/);
    const owner = (app.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    const { token } = createToken(app.db, owner, 'script');
    const r = await app.request('/api/v1/metrics', { headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(403);
  });

  it('stores browser error reports, counting repeats', async () => {
    const { app, json } = setup();
    for (let i = 0; i < 2; i++)
      expect(
        (await app.request('/api/v1/client-errors', json({ message: 'boom', stack: 'at x', version: 'v1' })))
          .status,
      ).toBe(204);
    await app.request('/api/v1/client-errors', json({ message: 'other' }));
    expect((await app.request('/api/v1/client-errors', json({ message: '' }))).status).toBe(400);
    const { errors } = (await (await app.request('/api/v1/client-errors')).json()) as {
      errors: { message: string; count: number }[];
    };
    expect(errors.map((e) => [e.message, e.count]).sort()).toEqual([
      ['boom', 2],
      ['other', 1],
    ]);
    await app.request('/api/v1/client-errors', { method: 'DELETE' });
    expect(((await (await app.request('/api/v1/client-errors')).json()) as { errors: [] }).errors).toEqual(
      [],
    );
  });

  it('answers unexpected errors with a plain 500', async () => {
    const { app } = setup();
    app.engine.sync = () => {
      throw new Error('disk on fire');
    };
    const r = await app.request('/api/v1/sync', {
      method: 'POST',
      body: '{"commands":[]}',
      headers: { 'content-type': 'application/json' },
    });
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: 'Something went wrong on the server' });
  });

  it('masks secrets in logged paths', () => {
    expect(safePath('/ical/abcdefghijklmnopqrstuvwx.ics')).toBe('/ical/***.ics');
    expect(safePath('/api/v1/uploads/abc123/file.png')).toBe('/api/v1/uploads/***/file.png');
  });
});
