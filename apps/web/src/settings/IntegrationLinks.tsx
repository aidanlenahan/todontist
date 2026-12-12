/**
 * Settings › Integrations (calendar feeds, email to task, webhooks) and Settings › Import & export ›
 * Import from Todoist.
 */
import { useEffect, useRef, useState } from 'react';
import { byOrder } from '@todontist/client';
import { apiFetch } from '../api.js';
import { client, useData } from '../data.js';
import { confirmDialog } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { showToast } from '../ui/toast.js';

interface Feed {
  id: string;
  kind: 'ical' | 'email';
  projectId: string | null;
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
}
interface FeedsResponse {
  feeds: Feed[];
  email: { enabled: boolean; address: string | null };
}
interface Webhook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  lastAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  failures: number;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** DELETE (204, no body). */
async function del(path: string): Promise<void> {
  const res = await fetch(`/api/v1${path}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    redirect: 'manual',
  });
  if (!res.ok) throw new Error(`delete failed: ${res.status}`);
}

const copy = (text: string, what: string) => {
  void navigator.clipboard?.writeText(text);
  showToast({ message: `${what} copied` });
};

export const icalUrl = (token: string) => `${location.origin}/ical/${token}.ics`;
export function emailAddress(base: string, token: string): string {
  const [local, domain] = base.split('@');
  return `${local}+${token}@${domain}`;
}

function useProjects() {
  const { state } = useData();
  return Object.values(state.projects)
    .filter((p) => !p.isArchived)
    .sort(byOrder)
    .map((p) => ({ id: p.id, name: p.isInbox ? 'Inbox' : p.name, isInbox: p.isInbox }));
}

function useFeeds() {
  const [data, setData] = useState<FeedsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    apiFetch<FeedsResponse>('/feeds')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(() => setError('Couldn’t load your links. Are you online?'));
  useEffect(() => void load(), []);
  const create = async (kind: Feed['kind'], projectId: string | null) => {
    await apiFetch('/feeds', json('POST', { kind, projectId })).catch(() =>
      setError('Couldn’t create the link.'),
    );
    await load();
  };
  const reset = async (f: Feed, what: string) => {
    const ok = await confirmDialog({
      title: `Reset this ${what}?`,
      body: `You get a new ${what}; the old one stops working right away.`,
      confirmLabel: 'Reset',
      danger: true,
    });
    if (!ok) return;
    await apiFetch(`/feeds/${f.id}/reset`, json('POST', {})).catch(() => setError('Couldn’t reset it.'));
    await load();
  };
  const remove = async (f: Feed) => {
    await del(`/feeds/${f.id}`).catch(() => setError('Couldn’t remove it.'));
    await load();
  };
  return { data, error, create, reset, remove };
}

function ScopePicker({
  used,
  onPick,
  label,
  includeAll,
}: {
  used: Set<string>;
  onPick: (projectId: string | null) => void;
  label: string;
  includeAll: boolean;
}) {
  const projects = useProjects();
  const options = [
    ...(includeAll && !used.has('') ? [{ id: '', name: 'All tasks' }] : []),
    ...projects.filter((p) => !used.has(p.id)),
  ];
  const [pick, setPick] = useState('');
  if (!options.length) return null;
  const value = options.some((o) => o.id === pick) ? pick : options[0]!.id;
  return (
    <div className="set-inline">
      <select aria-label={label} value={value} onChange={(e) => setPick(e.target.value)}>
        {options.map((o) => (
          <option key={o.id || 'all'} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <button type="button" className="btn" onClick={() => onPick(value || null)}>
        {label}
      </button>
    </div>
  );
}

function when(iso: string | null): string {
  if (!iso) return 'never';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function CalendarFeeds() {
  const { data, error, create, reset, remove } = useFeeds();
  const projects = useProjects();
  const name = (id: string | null) =>
    id ? (projects.find((p) => p.id === id)?.name ?? 'Deleted project') : 'All tasks';
  const feeds = data?.feeds.filter((f) => f.kind === 'ical') ?? [];
  return (
    <div className="set-block">
      <p className="set-block-title">Calendar feeds</p>
      <p className="set-note">
        Subscribe in Google Calendar, Apple Calendar or Outlook (“Add calendar from URL”) to see dated tasks
        there. Repeating tasks show their next six months; calendars refresh every few hours. Anyone with a
        link can read those tasks, so keep it private, and reset it if it leaks.
      </p>
      {error && <p className="form-error">{error}</p>}
      {feeds.length > 0 && (
        <ul className="set-list">
          {feeds.map((f) => (
            <li key={f.id}>
              <div className="set-label">
                <span>{name(f.projectId)}</span>
                <small>
                  <code className="feed-url">{icalUrl(f.token)}</code> · last read {when(f.lastUsedAt)}
                </small>
              </div>
              <div className="set-inline">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => copy(icalUrl(f.token), 'Calendar link')}
                >
                  <Icon name="copy" size={15} /> Copy
                </button>
                <button type="button" className="btn small" onClick={() => void reset(f, 'link')}>
                  Reset
                </button>
                <button
                  type="button"
                  className="btn small"
                  aria-label="Remove"
                  onClick={() => void remove(f)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && (
        <ScopePicker
          includeAll
          label="Create link"
          used={new Set(feeds.map((f) => f.projectId ?? ''))}
          onPick={(p) => void create('ical', p)}
        />
      )}
    </div>
  );
}

export function EmailIn() {
  const { data, error, create, reset, remove } = useFeeds();
  const projects = useProjects();
  const feeds = data?.feeds.filter((f) => f.kind === 'email') ?? [];
  const base = data?.email.address;
  return (
    <div className="set-block">
      <p className="set-block-title">Email to task</p>
      {data && !data.email.enabled ? (
        <p className="set-note">
          Not set up on this server yet: it needs the Cloudflare Email Worker and <code>INBOUND_EMAIL_*</code>{' '}
          settings (see <code>workers/email-in/README.md</code>).
        </p>
      ) : (
        <>
          <p className="set-note">
            The subject becomes the task, with Quick Add syntax (“Call Sam tomorrow 3pm p1 @calls”); the
            message becomes its description and attachments become comments. {base && <code>{base}</code>}{' '}
            adds to your Inbox; a project’s address below adds to that project. Only mail from your allowed
            addresses is accepted, and you can reset an address if it leaks.
          </p>
          {base && (
            <div className="set-inline">
              <code>{base}</code>
              <button type="button" className="btn small" onClick={() => copy(base, 'Address')}>
                <Icon name="copy" size={15} /> Copy
              </button>
            </div>
          )}
          {feeds.length > 0 && base && (
            <ul className="set-list">
              {feeds.map((f) => (
                <li key={f.id}>
                  <div className="set-label">
                    <span>{projects.find((p) => p.id === f.projectId)?.name ?? 'Deleted project'}</span>
                    <small>
                      <code>{emailAddress(base, f.token)}</code> · last used {when(f.lastUsedAt)}
                    </small>
                  </div>
                  <div className="set-inline">
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => copy(emailAddress(base, f.token), 'Address')}
                    >
                      <Icon name="copy" size={15} /> Copy
                    </button>
                    <button type="button" className="btn small" onClick={() => void reset(f, 'address')}>
                      Reset
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      aria-label="Remove"
                      onClick={() => void remove(f)}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data && (
            <ScopePicker
              includeAll={false}
              label="Create address"
              used={new Set(feeds.map((f) => f.projectId ?? ''))}
              onPick={(p) => void create('email', p)}
            />
          )}
        </>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

export function Webhooks() {
  const [list, setList] = useState<Webhook[] | null>(null);
  const [events, setEvents] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const [chosen, setChosen] = useState<string[]>(['*']);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    apiFetch<{ webhooks: Webhook[]; events: string[] }>('/webhooks')
      .then((r) => {
        setList(r.webhooks);
        setEvents(r.events);
        setError(null);
      })
      .catch(() => setError('Couldn’t load webhooks. Are you online?'));
  useEffect(() => void load(), []);
  const add = async () => {
    try {
      const r = await apiFetch<{ secret: string }>(
        '/webhooks',
        json('POST', { url: url.trim(), events: chosen }),
      );
      setSecret(r.secret);
      setUrl('');
      await load();
    } catch {
      setError('Couldn’t add it. Use an http(s) address.');
    }
  };
  const ping = async (w: Webhook) => {
    const r = await apiFetch<{ status: number | null; error: string | null }>(
      `/webhooks/${w.id}/ping`,
      json('POST', {}),
    );
    showToast(
      r.error
        ? { message: `Test failed: ${r.error}`, tone: 'error' }
        : { message: `Test delivered (HTTP ${r.status})` },
    );
    await load();
  };
  const toggle = async (w: Webhook) => {
    await apiFetch(`/webhooks/${w.id}`, json('PATCH', { enabled: !w.enabled }));
    await load();
  };
  const remove = async (w: Webhook) => {
    const ok = await confirmDialog({ title: 'Delete this webhook?', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await del(`/webhooks/${w.id}`).catch(() => setError('Couldn’t delete it.'));
    await load();
  };
  const all = chosen.includes('*');
  return (
    <div className="set-block">
      <p className="set-block-title">Webhooks</p>
      <p className="set-note">
        We POST a JSON event to your URL when things change, signed with{' '}
        <code>X-Todontist-Signature: sha256=…</code> (HMAC of the body with the webhook’s secret). Failed
        deliveries are retried every minute, in order; after 50 failures in a row the webhook is turned off.
      </p>
      {secret && (
        <div className="token-fresh" role="status">
          <p>Copy the signing secret now. It won’t be shown again.</p>
          <div className="set-inline">
            <code className="token-value">{secret}</code>
            <button type="button" className="btn small" onClick={() => copy(secret, 'Secret')}>
              <Icon name="copy" size={15} /> Copy
            </button>
          </div>
        </div>
      )}
      {list && list.length > 0 && (
        <ul className="set-list">
          {list.map((w) => (
            <li key={w.id}>
              <div className="set-label">
                <span className={w.enabled ? '' : 'muted'}>{w.url}</span>
                <small>
                  {w.events.includes('*') ? 'All events' : w.events.join(', ')} · last{' '}
                  {w.lastAt ? `${when(w.lastAt)} (${w.lastError ?? `HTTP ${w.lastStatus}`})` : 'never'}
                  {!w.enabled && ' · off'}
                </small>
              </div>
              <div className="set-inline">
                <button type="button" className="btn small" onClick={() => void ping(w)}>
                  Test
                </button>
                <button type="button" className="btn small" onClick={() => void toggle(w)}>
                  {w.enabled ? 'Turn off' : 'Turn on'}
                </button>
                <button
                  type="button"
                  className="btn small"
                  aria-label="Delete"
                  onClick={() => void remove(w)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <form
        className="webhook-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          className="set-text"
          type="url"
          required
          placeholder="https://example.com/hook"
          aria-label="Webhook URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <label className="set-check">
          <input type="checkbox" checked={all} onChange={(e) => setChosen(e.target.checked ? ['*'] : [])} />{' '}
          All events
        </label>
        {!all && (
          <div className="event-grid">
            {events.map((ev) => (
              <label key={ev} className="set-check">
                <input
                  type="checkbox"
                  checked={chosen.includes(ev)}
                  onChange={(e) =>
                    setChosen((c) => (e.target.checked ? [...c, ev] : c.filter((x) => x !== ev)))
                  }
                />{' '}
                {ev}
              </label>
            ))}
          </div>
        )}
        <button type="submit" className="btn" disabled={!url.trim() || !chosen.length}>
          Add webhook
        </button>
      </form>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

// ── Import from Todoist ────────────────────────────────────────────────────

interface Counts {
  labels: number;
  filters: number;
  projects: number;
  sections: number;
  tasks: number;
  comments: number;
  files: number;
  reminders: number;
  completedTasks: number;
  completed: number;
}
interface Job {
  id: string;
  state: 'running' | 'done' | 'failed';
  progress: string;
  error: string | null;
  report: {
    dryRun: boolean;
    added: Counts;
    skipped: Counts;
    problems: string[];
    unparsedRepeats: string[];
    historyFrom?: string | null;
  } | null;
}

const COUNT_LABELS: [keyof Counts, string][] = [
  ['projects', 'projects'],
  ['sections', 'sections'],
  ['tasks', 'tasks'],
  ['labels', 'labels'],
  ['filters', 'filters'],
  ['comments', 'comments'],
  ['files', 'files'],
  ['reminders', 'reminders'],
  ['completedTasks', 'completed tasks'],
  ['completed', 'past completions'],
];

const summary = (c: Counts) =>
  COUNT_LABELS.filter(([k]) => (c[k] ?? 0) > 0)
    .map(([k, l]) => `${c[k]} ${l}`)
    .join(', ') || 'nothing';

export function TodoistImport() {
  const [token, setToken] = useState('');
  const [completed, setCompleted] = useState(true);
  const [attachments, setAttachments] = useState(true);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const poll = (id: string) => {
    timer.current = window.setTimeout(async () => {
      try {
        const j = await apiFetch<Job>(`/import/todoist/${id}`);
        setJob(j);
        if (j.state === 'running') poll(id);
        else if (j.state === 'done' && !j.report?.dryRun) {
          setToken('');
          void client.syncNow();
        }
      } catch {
        poll(id);
      }
    }, 800);
  };
  const start = async (dryRun: boolean) => {
    setError(null);
    try {
      const j = await apiFetch<Job>(
        '/import/todoist',
        json('POST', { token: token.trim(), dryRun, completed, attachments }),
      );
      setJob(j);
      poll(j.id);
    } catch {
      setError('Couldn’t start the import. Is one already running?');
    }
  };
  const running = job?.state === 'running';
  const r = job?.report;
  return (
    <div className="set-block">
      <p className="set-block-title">Import from Todoist</p>
      <p className="set-note">
        Brings over your projects (archived ones too), sections, tasks (with sub-tasks, dates, repeats,
        deadlines and durations), labels, filters, comments and their files, reminders, and your completed
        tasks since you opened your account, with their descriptions, comments and files. Get your API token
        in Todoist under Settings › Integrations › Developer. It’s used for this import only and not saved.
        Running it again only adds what’s new.
      </p>
      <form
        className="set-inline"
        onSubmit={(e) => {
          e.preventDefault();
          void start(true);
        }}
      >
        <input
          className="set-text"
          type="password"
          autoComplete="off"
          placeholder="Todoist API token"
          aria-label="Todoist API token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </form>
      <label className="set-check">
        <input type="checkbox" checked={completed} onChange={(e) => setCompleted(e.target.checked)} /> Include
        completed tasks and their history (for productivity and karma; takes a few minutes)
      </label>
      <label className="set-check">
        <input type="checkbox" checked={attachments} onChange={(e) => setAttachments(e.target.checked)} />{' '}
        Download attached files
      </label>
      <div className="set-inline">
        <button
          type="button"
          className="btn"
          disabled={running || token.trim().length < 10}
          onClick={() => void start(true)}
        >
          Check first (dry run)
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={running || token.trim().length < 10 || !r?.dryRun}
          title={!r?.dryRun ? 'Run the check first' : undefined}
          onClick={() => void start(false)}
        >
          Import
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {running && (
        <p className="set-note" role="status">
          {job.progress}…
        </p>
      )}
      {job?.state === 'failed' && <p className="form-error">{job.error}</p>}
      {r && job?.state === 'done' && (
        <div className="import-report" role="status">
          <p>
            <strong>{r.dryRun ? 'Would add' : 'Added'}:</strong> {summary(r.added)}.
          </p>
          {r.historyFrom && <p>Completed tasks checked back to {r.historyFrom.slice(0, 10)}.</p>}
          {Object.values(r.skipped).some((n) => n > 0) && (
            <p>Already imported (skipped): {summary(r.skipped)}.</p>
          )}
          {r.unparsedRepeats.length > 0 && (
            <p>
              Repeats Todontist doesn’t understand yet (kept, but they won’t move to the next date):{' '}
              {r.unparsedRepeats.map((s) => `“${s}”`).join(', ')}.
            </p>
          )}
          {r.problems.length > 0 && (
            <details>
              <summary>{r.problems.length} note(s)</summary>
              <ul>
                {r.problems.slice(0, 100).map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
