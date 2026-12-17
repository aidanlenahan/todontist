/**
 * Who is calling the remote MCP gateway, and which Todontist API token acts for them.
 *
 * Two ways in:
 *  - Through Cloudflare Access (public hostname, Managed OAuth or a service token). Access puts a signed
 *    JWT in `Cf-Access-Jwt-Assertion`; we verify it again here (issuer, audience, allowed identity) so the
 *    gateway stays closed even if it's reached some other way. The gateway then uses its own API token.
 *  - Over the tailnet (no Access in the path): `Authorization: Bearer tdt_…`, a personal API token. It is
 *    passed through to the app, which checks it. Used by kindle-dash and by MCP clients on the tailnet.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export type Caller =
  | { kind: 'user'; email: string; apiToken: string }
  | { kind: 'service'; clientId: string; apiToken: string }
  | { kind: 'token'; apiToken: string }
  | { kind: 'dev'; apiToken: string };

export type AuthResult = { ok: true; caller: Caller } | { ok: false; status: 401 | 403; error: string };

export interface AuthOptions {
  mode: 'access' | 'dev';
  /** e.g. "yourteam.cloudflareaccess.com" */
  teamDomain: string;
  /** Audience tags accepted (the MCP Access application's AUD; more than one while rotating). */
  aud: string[];
  allowedEmails: string[];
  allowedServiceTokens: string[];
  /** The gateway's own API token, used for callers that came through Access. */
  gatewayToken: string;
  /** Override the key set (tests). */
  jwks?: JWTVerifyGetKey;
}

/** Header lookup that works for both Node's IncomingHttpHeaders and plain records. */
type Headers = Record<string, string | string[] | undefined>;
const header = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

export function createAuthenticator(opts: AuthOptions) {
  const issuer = `https://${opts.teamDomain}`;
  // Without a team domain and AUD the Access path is off (tailnet tokens only).
  const accessOn = opts.mode === 'access' && !!opts.teamDomain && opts.aud.length > 0;
  const jwks = accessOn
    ? (opts.jwks ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)))
    : undefined;
  const emails = new Set(opts.allowedEmails.map((e) => e.toLowerCase()));
  const services = new Set(opts.allowedServiceTokens);

  return async function authenticate(headers: Headers): Promise<AuthResult> {
    const assertion = header(headers, 'cf-access-jwt-assertion');
    if (assertion && !jwks && opts.mode !== 'dev')
      return { ok: false, status: 401, error: 'access_not_configured' };
    if (assertion && jwks) {
      let payload;
      try {
        ({ payload } = await jwtVerify(assertion, jwks, { issuer, audience: opts.aud }));
      } catch {
        return { ok: false, status: 401, error: 'invalid_token' };
      }
      if (!opts.gatewayToken) return { ok: false, status: 401, error: 'gateway_token_missing' };
      const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
      if (email) {
        return emails.has(email)
          ? { ok: true, caller: { kind: 'user', email, apiToken: opts.gatewayToken } }
          : { ok: false, status: 403, error: 'forbidden' };
      }
      const clientId = typeof payload.common_name === 'string' ? payload.common_name : undefined;
      if (clientId && services.has(clientId))
        return { ok: true, caller: { kind: 'service', clientId, apiToken: opts.gatewayToken } };
      return { ok: false, status: 403, error: 'forbidden' };
    }

    // Only Todontist tokens are passed on: Access's own OAuth bearer tokens may also arrive in this header.
    const bearer = /^Bearer\s+(tdt_\S+)$/i.exec(header(headers, 'authorization') ?? '')?.[1];
    if (bearer) return { ok: true, caller: { kind: 'token', apiToken: bearer } };

    if (opts.mode === 'dev' && opts.gatewayToken)
      return { ok: true, caller: { kind: 'dev', apiToken: opts.gatewayToken } };
    return { ok: false, status: 401, error: 'unauthenticated' };
  };
}
