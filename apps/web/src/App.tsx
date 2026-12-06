import { useEffect, useState } from 'react';
import { APP_NAME } from '@todontist/core';
import { AccessSessionExpiredError, apiFetch } from './api.js';

type Status =
  | { state: 'loading' }
  | { state: 'ok'; version: string; who: string }
  | { state: 'expired' }
  | { state: 'error'; message: string };

type Identity = { kind: 'user' | 'dev'; email: string } | { kind: 'service'; clientId: string };

export function App() {
  const [status, setStatus] = useState<Status>({ state: 'loading' });

  useEffect(() => {
    Promise.all([apiFetch<{ version: string }>('/version'), apiFetch<{ identity: Identity }>('/me')])
      .then(([v, me]) =>
        setStatus({
          state: 'ok',
          version: v.version,
          who: me.identity.kind === 'service' ? me.identity.clientId : me.identity.email,
        }),
      )
      .catch((e: unknown) =>
        setStatus(
          e instanceof AccessSessionExpiredError
            ? { state: 'expired' }
            : { state: 'error', message: e instanceof Error ? e.message : String(e) },
        ),
      );
  }, []);

  return (
    <main className="shell">
      <h1>{APP_NAME}</h1>
      {status.state === 'loading' && <p>Connecting…</p>}
      {status.state === 'ok' && (
        <p>
          Signed in as <strong>{status.who}</strong> · server {status.version}
        </p>
      )}
      {status.state === 'expired' && (
        <p>
          Your session expired.{' '}
          <button type="button" onClick={() => window.location.reload()}>
            Sign in again
          </button>
        </p>
      )}
      {status.state === 'error' && <p role="alert">Couldn’t reach the server: {status.message}</p>}
    </main>
  );
}
