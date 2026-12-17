#!/usr/bin/env node
/**
 * Todontist remote MCP gateway (Streamable HTTP), for MCP clients that run elsewhere (Meta Muse,
 * claude.ai connectors, Claude Code on another machine) and for tailnet devices (kindle-dash).
 *
 *   POST/GET/DELETE /mcp     MCP over Streamable HTTP (stateless: every request stands alone)
 *   ANY /api/v1/*            the app's REST API, for tailnet callers with a personal API token
 *   GET /healthz             liveness
 *
 * Runs next to the app (deploy/compose.yaml) and calls it on the internal network. Who may call is
 * decided in auth.ts: a Cloudflare Access JWT (public hostname) or a tdt_ API token (tailnet).
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createApi } from './api.js';
import { createAuthenticator, type AuthOptions, type Caller } from './auth.js';
import { registerTools } from './tools.js';

export interface GatewayOptions {
  /** The app, e.g. http://app:3000 */
  upstream: string;
  auth: AuthOptions;
  fetchImpl?: typeof fetch;
  /** Called once per request (logging). */
  onRequest?: (entry: {
    method: string;
    path: string;
    status: number;
    who: Caller['kind'] | 'none';
    ms: number;
  }) => void;
}

const MAX_BODY = 1024 * 1024;
const csv = (s: string | undefined) =>
  (s ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}

export function createGateway(opts: GatewayOptions) {
  const authenticate = createAuthenticator(opts.auth);
  const upstream = opts.upstream.replace(/\/+$/, '');
  const f = opts.fetchImpl ?? fetch;

  // A tdt_ token is only checked by the app, and some MCP calls (tools/list) never reach the app: so
  // confirm it there first. Good tokens are remembered for a minute (by hash, not the token itself).
  const goodTokens = new Map<string, number>();
  async function tokenIsValid(token: string): Promise<boolean> {
    const key = createHash('sha256').update(token).digest('hex');
    const until = goodTokens.get(key);
    if (until && until > Date.now()) return true;
    try {
      const r = await f(`${upstream}/api/v1/version`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      await r.arrayBuffer().catch(() => undefined);
      if (!r.ok) return false;
    } catch {
      return false;
    }
    if (goodTokens.size > 100) goodTokens.clear();
    goodTokens.set(key, Date.now() + 60_000);
    return true;
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse, caller: Caller) {
    // Stateless: GET (server-sent stream) and DELETE (end session) have no meaning without sessions.
    if (req.method !== 'POST') {
      return sendJson(
        res,
        405,
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null },
        {
          allow: 'POST',
        },
      );
    }
    let body: unknown;
    try {
      body = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      const status = (e as { status?: number }).status ?? 400;
      return sendJson(res, status, {
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error' },
        id: null,
      });
    }
    const server = new McpServer({ name: 'todontist', version: '0.2.0' });
    registerTools(server, createApi({ url: upstream, token: caller.apiToken, fetchImpl: f }));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function handleRest(req: IncomingMessage, res: ServerResponse, caller: Caller, url: URL) {
    // The pass-through is for tailnet callers with their own token; Access users have the app itself.
    if (caller.kind !== 'token')
      return sendJson(res, 403, { error: 'Use an API token (Authorization: Bearer tdt_…).' });
    const method = req.method ?? 'GET';
    let body: Buffer | undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, (e as { status?: number }).status ?? 400, { error: 'Bad request body' });
      }
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${caller.apiToken}`,
      accept: 'application/json',
    };
    if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type']);
    let r: Response;
    try {
      r = await f(`${upstream}${url.pathname}${url.search}`, {
        method,
        headers,
        body: body?.length ? new Uint8Array(body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return sendJson(res, 502, { error: 'Todontist is unreachable' });
    }
    const out = Buffer.from(await r.arrayBuffer());
    const h: Record<string, string> = { 'cache-control': 'no-store' };
    const ct = r.headers.get('content-type');
    if (ct) h['content-type'] = ct;
    res.writeHead(r.status, h);
    res.end(out);
  }

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const t0 = performance.now();
    const url = new URL(req.url ?? '/', 'http://gateway');
    let who: Caller['kind'] | 'none' = 'none';
    res.on('finish', () =>
      opts.onRequest?.({
        method: req.method ?? '?',
        path: url.pathname,
        status: res.statusCode,
        who,
        ms: Math.round(performance.now() - t0),
      }),
    );
    try {
      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      }
      const isMcp = url.pathname === '/mcp' || url.pathname === '/mcp/';
      const isRest = url.pathname.startsWith('/api/v1/');
      if (!isMcp && !isRest) return sendJson(res, 404, { error: 'not_found' });

      const auth = await authenticate(req.headers);
      if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
      if (auth.caller.kind === 'token' && !(await tokenIsValid(auth.caller.apiToken)))
        return sendJson(res, 401, { error: 'invalid_token' });
      who = auth.caller.kind;
      return isMcp ? await handleMcp(req, res, auth.caller) : await handleRest(req, res, auth.caller, url);
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'request failed', error: String(e) }));
      sendJson(res, 500, { error: 'internal_error' });
    }
  };
}

export function optionsFromEnv(env: NodeJS.ProcessEnv): GatewayOptions & { port: number; host: string } {
  const mode = env.AUTH_MODE === 'dev' ? 'dev' : 'access';
  const auth: AuthOptions = {
    mode,
    teamDomain: env.ACCESS_TEAM_DOMAIN ?? '',
    aud: csv(env.MCP_ACCESS_AUD),
    allowedEmails: csv(env.ACCESS_ALLOWED_EMAILS),
    allowedServiceTokens: csv(env.MCP_ALLOWED_SERVICE_TOKENS ?? env.ACCESS_ALLOWED_SERVICE_TOKENS),
    gatewayToken: env.TODONTIST_TOKEN ?? '',
  };
  if (mode === 'access') {
    if (!auth.teamDomain || !auth.aud.length)
      console.warn(
        'ACCESS_TEAM_DOMAIN / MCP_ACCESS_AUD not set: Cloudflare Access sign-in is off, tailnet API tokens only.',
      );
    else if (!auth.gatewayToken)
      console.warn('MCP_GATEWAY_TOKEN is not set: people signed in through Access will be refused.');
  } else if (env.NODE_ENV === 'production') {
    throw new Error('AUTH_MODE=dev is not allowed in production');
  }
  return {
    upstream: env.TODONTIST_URL ?? 'http://app:3000',
    auth,
    port: Number(env.PORT) || 8787,
    host: env.HOST ?? '0.0.0.0',
  };
}

// Run when started directly (node dist/http.js), not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const o = optionsFromEnv(process.env);
  const handle = createGateway({
    ...o,
    onRequest: (e) => {
      if (e.status >= 400 || process.env.LOG_LEVEL === 'debug')
        console.log(JSON.stringify({ level: 'info', ...e }));
    },
  });
  createServer((req, res) => void handle(req, res)).listen(o.port, o.host, () =>
    console.log(
      JSON.stringify({
        level: 'info',
        msg: `todontist mcp gateway on ${o.host}:${o.port}`,
        upstream: o.upstream,
      }),
    ),
  );
}
