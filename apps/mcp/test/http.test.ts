import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server/src/app.js';
import { loadConfig } from '../../server/src/config.js';
import { openDatabase } from '../../server/src/db/database.js';
import { createToken } from '../../server/src/db/tokens.js';
import { createGateway } from '../src/http.js';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'mcp-aud';
const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function setup() {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'todontist-gw-'));
  const app = createApp(loadConfig({ AUTH_MODE: 'dev', DATA_DIR: dataDir, STATIC_DIR: '/nonexistent' }), {
    db: openDatabase(':memory:'),
  });
  const owner = (app.db.prepare('SELECT id FROM users').get() as { id: string }).id;
  const gatewayToken = createToken(app.db, owner, 'gateway').token;
  const kindleToken = createToken(app.db, owner, 'kindle').token;

  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const sign = (claims: Record<string, unknown>, aud = AUD) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

  const fetchImpl = ((url: string, init: RequestInit) =>
    app.request(url.replace('http://app.test', ''), init)) as unknown as typeof fetch;
  const handle = createGateway({
    upstream: 'http://app.test',
    fetchImpl,
    auth: {
      mode: 'access',
      teamDomain: TEAM,
      aud: [AUD],
      allowedEmails: ['me@example.com'],
      allowedServiceTokens: ['svc.access'],
      gatewayToken,
      jwks: createLocalJWKSet({ keys: [jwk] }),
    },
  });
  const server = createServer((req, res) => void handle(req, res));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const mcp = async (headers: Record<string, string>) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }),
    );
    return client;
  };
  return { base, sign, kindleToken, mcp };
}

const textOf = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join('\n');

describe('remote MCP gateway', () => {
  it('serves the tools to a user signed in through Cloudflare Access', async () => {
    const { sign, mcp } = await setup();
    const client = await mcp({ 'cf-access-jwt-assertion': await sign({ email: 'Me@Example.com' }) });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('add_task');
    expect(textOf(await client.callTool({ name: 'add_task', arguments: { content: 'Buy milk' } }))).toMatch(
      /Buy milk/,
    );
    expect(textOf(await client.callTool({ name: 'list_tasks', arguments: {} }))).toMatch(/Buy milk/);
    await client.close();
  });

  it('accepts an allowed Access service token, and a tdt_ API token on the tailnet', async () => {
    const { sign, mcp, kindleToken } = await setup();
    const svc = await mcp({ 'cf-access-jwt-assertion': await sign({ common_name: 'svc.access' }) });
    expect((await svc.listTools()).tools.length).toBeGreaterThan(5);
    const tok = await mcp({ authorization: `Bearer ${kindleToken}` });
    expect((await tok.listTools()).tools.length).toBeGreaterThan(5);
  });

  it('refuses everyone else', async () => {
    const { base, sign } = await setup();
    const post = (headers: Record<string, string>) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }).then((r) => r.status);
    expect(await post({})).toBe(401);
    expect(await post({ 'cf-access-jwt-assertion': await sign({ email: 'other@example.com' }) })).toBe(403);
    expect(
      await post({ 'cf-access-jwt-assertion': await sign({ email: 'me@example.com' }, 'other-aud') }),
    ).toBe(401);
    expect(await post({ 'cf-access-jwt-assertion': await sign({ common_name: 'nope.access' }) })).toBe(403);
    expect(await post({ 'cf-access-jwt-assertion': 'garbage' })).toBe(401);
    expect(await post({ authorization: 'Bearer tdt_wrong' })).toBe(401);
    // Access's own OAuth bearer tokens are not Todontist tokens and aren't passed on.
    expect(await post({ authorization: 'Bearer eyJhbGciOi.x.y' })).toBe(401);
  });

  it('passes REST calls through for tailnet callers with an API token', async () => {
    const { base, sign, kindleToken } = await setup();
    const auth = { authorization: `Bearer ${kindleToken}` };
    const add = await fetch(`${base}/api/v1/tasks`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'Water plants', dueString: 'today' }),
    });
    expect(add.status).toBeLessThan(300);
    const id = ((await add.json()) as { id: string }).id;
    const list = (await (await fetch(`${base}/api/v1/tasks?filter=today`, { headers: auth })).json()) as {
      tasks: { content: string }[];
    };
    expect(list.tasks.map((t) => t.content)).toEqual(['Water plants']);
    expect(
      (await fetch(`${base}/api/v1/tasks/${id}/close`, { method: 'POST', headers: auth })).status,
    ).toBeLessThan(300);
    // Access callers don't get the pass-through (it would act with the gateway's token).
    const viaAccess = await fetch(`${base}/api/v1/tasks`, {
      headers: { 'cf-access-jwt-assertion': await sign({ email: 'me@example.com' }) },
    });
    expect(viaAccess.status).toBe(403);
    expect((await fetch(`${base}/api/v1/tasks`)).status).toBe(401);
    expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
  });
});
