import { describe, expect, it, vi } from 'vitest';
import { handleEmail, isAllowedSender, parseAllowedSenders, TemporaryFailure } from '../src/handler';
import type { Env, FetchFn, InboundMessage } from '../src/handler';

const RAW = 'From: a@example.com\r\nTo: tasks+abc@example.org\r\nSubject: Buy milk tomorrow\r\n\r\nbody\r\n';

function makeMessage(over: Partial<{ from: string; to: string; rawSize: number }> = {}) {
  const bytes = new TextEncoder().encode(RAW);
  const msg = {
    from: over.from ?? 'a@example.com',
    to: over.to ?? 'tasks+abc@example.org',
    raw: new Response(bytes).body!,
    rawSize: over.rawSize ?? bytes.byteLength,
    setReject: vi.fn<(reason: string) => void>(),
  };
  return msg satisfies InboundMessage;
}

const env: Env = {
  APP_URL: 'https://todo.example.net/',
  INBOUND_EMAIL_SECRET: 's3cret',
  CF_ACCESS_CLIENT_ID: 'id.access',
  CF_ACCESS_CLIENT_SECRET: 'access-secret',
  ALLOWED_SENDERS: 'A@example.com, @trusted.example',
  MAX_BYTES: '1000',
};

function respond(status: number, body = '', contentType = 'application/json') {
  return vi.fn<FetchFn>(
    async () => new Response(body || null, { status, headers: { 'content-type': contentType } }),
  );
}

describe('sender allow-list', () => {
  it('matches addresses case-insensitively and @domain entries', () => {
    const list = parseAllowedSenders(' A@Example.com ,, @trusted.example ');
    expect(list).toEqual(['a@example.com', '@trusted.example']);
    expect(isAllowedSender('a@EXAMPLE.com', list)).toBe(true);
    expect(isAllowedSender('bob@trusted.example', list)).toBe(true);
    expect(isAllowedSender('bob@sub.trusted.example', list)).toBe(false);
    expect(isAllowedSender('b@example.com', list)).toBe(false);
    expect(isAllowedSender('', list)).toBe(false);
  });

  it('rejects everyone when the list is empty', async () => {
    const msg = makeMessage();
    const f = respond(200, '{"taskId":"t1"}');
    await handleEmail(msg, { ...env, ALLOWED_SENDERS: '' }, f);
    expect(msg.setReject).toHaveBeenCalledWith('Sender not allowed');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('handleEmail', () => {
  it('streams the message to the app with the right headers', async () => {
    const msg = makeMessage();
    const f = respond(200, '{"taskId":"t1"}');
    await handleEmail(msg, env, f);
    expect(msg.setReject).not.toHaveBeenCalled();
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://todo.example.net/api/v1/inbound-email');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.headers).toMatchObject({
      'Content-Type': 'message/rfc822',
      Authorization: 'Bearer s3cret',
      'X-Todontist-To': 'tasks+abc@example.org',
      'X-Todontist-From': 'a@example.com',
      'CF-Access-Client-Id': 'id.access',
      'CF-Access-Client-Secret': 'access-secret',
    });
    expect(await new Response(init.body).text()).toBe(RAW);
  });

  it('rejects unknown senders without calling the app', async () => {
    const msg = makeMessage({ from: 'spam@evil.example' });
    const f = respond(200, '{"taskId":"t1"}');
    await handleEmail(msg, env, f);
    expect(msg.setReject).toHaveBeenCalledWith('Sender not allowed');
    expect(f).not.toHaveBeenCalled();
  });

  it('rejects oversize mail before reading it', async () => {
    const msg = makeMessage({ rawSize: 5000 });
    const f = respond(200, '{"taskId":"t1"}');
    await handleEmail(msg, env, f);
    expect(msg.setReject).toHaveBeenCalledWith(expect.stringContaining('too large'));
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'Unknown address'],
    [413, 'Message too large'],
    [422, 'Rejected by Todontist (HTTP 422)'],
  ])('rejects permanently on %i', async (status, reason) => {
    const msg = makeMessage();
    await handleEmail(msg, env, respond(status));
    expect(msg.setReject).toHaveBeenCalledWith(reason);
  });

  it.each([401, 403, 302, 429, 500, 502, 503])('fails temporarily on %i', async (status) => {
    const msg = makeMessage();
    await expect(handleEmail(msg, env, respond(status))).rejects.toBeInstanceOf(TemporaryFailure);
    expect(msg.setReject).not.toHaveBeenCalled();
  });

  it('treats a non-JSON 200 (Access login page) as a temporary failure', async () => {
    const msg = makeMessage();
    await expect(handleEmail(msg, env, respond(200, '<html>', 'text/html'))).rejects.toBeInstanceOf(
      TemporaryFailure,
    );
  });

  it('fails temporarily when the app is unreachable', async () => {
    const msg = makeMessage();
    const f = vi.fn<FetchFn>(async () => {
      throw new Error('connect timeout');
    });
    await expect(handleEmail(msg, env, f)).rejects.toThrow('Todontist unreachable');
  });

  it('omits Access headers when no service token is configured', async () => {
    const msg = makeMessage();
    const f = respond(200, '{"taskId":"t1"}');
    await handleEmail(msg, { ...env, CF_ACCESS_CLIENT_ID: undefined, CF_ACCESS_CLIENT_SECRET: undefined }, f);
    expect(f.mock.calls[0]![1].headers).not.toHaveProperty('CF-Access-Client-Id');
  });
});
