/**
 * Import from Todoist with its official API (v1) and a personal API token (Todoist › Settings ›
 * Integrations › Developer). Brings over labels, filters, projects (nested, favorites, view),
 * sections, tasks (sub-tasks, order, priority, labels, dates incl. repeating, deadlines, durations),
 * comments with their files, reminders, archived projects (imported archived), and the whole completion
 * history since the account was opened: completed tasks come over as completed tasks (with their
 * description, sub-tasks, comments and files), and every completion counts for productivity and karma.
 * A dry run reports what would happen without changing anything.
 *
 * Re-running is safe: every imported object is remembered in `import_map`, so it's skipped the
 * second time and only new things come over. The token is used for this run only and never stored.
 */
import { randomUUID } from 'node:crypto';
import { keyAfter, parseRecurrence, ulid } from '@todontist/core';
import type { DB } from '../db/database.js';
import { Store } from '../db/store.js';
import { storeUpload } from '../routes/uploads.js';
import type { SyncEngine } from '../sync/engine.js';
import { dateContextOf, loadSettings } from './ical.js';

const API = 'https://api.todoist.com/api/v1';
const SOURCE = 'todoist';
const MAX_FILE = 100 * 1024 * 1024;
const MAX_FILES_TOTAL = 1024 * 1024 * 1024;
/** How far back completion history goes when Todoist doesn't say when the account was opened. */
const HISTORY_DAYS = 20 * 365;
/** Todoist's completed-tasks endpoint takes windows of at most three months. */
const WINDOW_DAYS = 89;

// ── Todoist shapes (only the fields we use) ────────────────────────────────

interface TDue {
  date: string;
  string?: string;
  is_recurring?: boolean;
  timezone?: string | null;
  lang?: string;
}
interface TProject {
  id: string;
  name: string;
  color?: string;
  parent_id?: string | null;
  child_order?: number;
  is_favorite?: boolean;
  view_style?: string;
  inbox_project?: boolean;
  is_archived?: boolean;
  is_deleted?: boolean;
  description?: string;
}
interface TSection {
  id: string;
  name: string;
  project_id: string;
  section_order?: number;
  is_archived?: boolean;
  is_deleted?: boolean;
  collapsed?: boolean;
}
interface TItem {
  id: string;
  content: string;
  description?: string;
  project_id: string;
  section_id?: string | null;
  parent_id?: string | null;
  child_order?: number;
  priority?: number;
  labels?: string[];
  due?: TDue | null;
  deadline?: { date: string } | null;
  duration?: { amount: number; unit: string } | null;
  checked?: boolean;
  is_deleted?: boolean;
  collapsed?: boolean;
}
interface TLabel {
  id: string;
  name: string;
  color?: string;
  item_order?: number;
  is_favorite?: boolean;
  is_deleted?: boolean;
}
interface TFilter {
  id: string;
  name: string;
  query: string;
  color?: string;
  item_order?: number;
  is_favorite?: boolean;
  is_deleted?: boolean;
}
interface TFile {
  file_name?: string;
  file_type?: string;
  file_url?: string;
  file_size?: number;
  resource_type?: string;
}
interface TNote {
  id: string;
  item_id?: string;
  project_id?: string;
  content?: string;
  file_attachment?: TFile | null;
  posted_at?: string;
  is_deleted?: boolean;
}
interface TReminder {
  id: string;
  item_id: string;
  type: string;
  minute_offset?: number;
  due?: TDue | null;
  is_deleted?: boolean;
}
/** A completed task: the full task as it was, plus when it was completed. */
interface TCompleted extends Omit<TItem, 'id'> {
  id?: string;
  task_id?: string;
  completed_at: string;
}

export interface TodoistData {
  projects: TProject[];
  sections: TSection[];
  items: TItem[];
  labels: TLabel[];
  filters: TFilter[];
  notes: TNote[];
  project_notes: TNote[];
  reminders: TReminder[];
  completed: TCompleted[];
  /** Start of the completion history fetched (the account's opening date when Todoist gives it). */
  historyFrom?: string;
  /** Things the fetch couldn't get (archived project contents etc.), reported, not fatal. */
  warnings?: string[];
}

export class TodoistError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

// ── Fetching ───────────────────────────────────────────────────────────────

/** GET with Todoist's rate limits in mind: waits and retries on 429 (honouring Retry-After). */
export async function todoistGet(
  f: typeof fetch,
  url: string,
  token: string,
  opts: { sleep?: (ms: number) => Promise<void>; tries?: number } = {},
): Promise<Response> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.tries ?? 6;
  for (let i = 0; ; i++) {
    const r = await f(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60_000),
    });
    if ((r.status !== 429 && r.status !== 503) || i >= tries - 1) return r;
    const after = Number(r.headers.get('retry-after'));
    await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 900) * 1000 : 15_000 * (i + 1));
  }
}

/** Every page of a `{ results, next_cursor }` list. */
async function allPages<T>(
  f: typeof fetch,
  url: string,
  token: string,
  sleep?: (ms: number) => Promise<void>,
) {
  const out: T[] = [];
  let cursor: string | null = null;
  do {
    const u = new URL(url);
    u.searchParams.set('limit', '200');
    if (cursor) u.searchParams.set('cursor', cursor);
    const r = await todoistGet(f, u.toString(), token, { sleep });
    if (!r.ok) throw new TodoistError(`Todoist answered ${r.status} for ${u.pathname}`, 502);
    const page = (await r.json()) as { results?: T[]; next_cursor?: string | null };
    out.push(...(page.results ?? []));
    cursor = page.next_cursor ?? null;
  } while (cursor);
  return out;
}

export async function fetchTodoist(
  token: string,
  opts: {
    completed: boolean;
    now: Date;
    fetchImpl?: typeof fetch;
    onProgress?: (m: string) => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<TodoistData> {
  const f = opts.fetchImpl ?? fetch;
  const auth = { authorization: `Bearer ${token}` };
  const res = await f(`${API}/sync`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ sync_token: '*', resource_types: '["all"]' }).toString(),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 401 || res.status === 403) throw new TodoistError('Todoist rejected the token', 401);
  if (!res.ok) throw new TodoistError(`Todoist answered ${res.status}`, 502);
  const all = (await res.json()) as Partial<TodoistData> & { user?: { joined_at?: string } };
  const live = <T extends { is_deleted?: boolean }>(xs: T[] | undefined) =>
    (xs ?? []).filter((x) => !x.is_deleted);
  const data: TodoistData = {
    projects: live(all.projects),
    sections: live(all.sections),
    items: live(all.items).filter((i) => !i.checked),
    labels: live(all.labels),
    filters: live(all.filters),
    notes: live(all.notes),
    project_notes: live(all.project_notes),
    reminders: live(all.reminders),
    completed: [],
    warnings: [],
  };

  // Archived projects aren't in a sync; list them, and what's still open inside them.
  opts.onProgress?.('Archived projects');
  try {
    const archived = await allPages<TProject>(f, `${API}/projects/archived`, token, opts.sleep);
    const known = new Set(data.projects.map((p) => p.id));
    for (const p of archived) {
      if (known.has(p.id) || p.is_deleted) continue;
      data.projects.push({ ...p, is_archived: true });
      try {
        const open = await allPages<TItem>(
          f,
          `${API}/tasks?project_id=${encodeURIComponent(p.id)}`,
          token,
          opts.sleep,
        );
        data.items.push(...open.filter((i) => !i.checked && !i.is_deleted));
      } catch (e) {
        data.warnings!.push(
          `Open tasks of archived project "${p.name}" couldn't be read (${(e as Error).message})`,
        );
      }
    }
  } catch (e) {
    data.warnings!.push(`Archived projects couldn't be listed (${(e as Error).message})`);
  }

  if (opts.completed) {
    // The whole history: from when the account was opened (or 20 years back), in 3-month windows.
    const end = opts.now.getTime();
    const joined = Date.parse(all.user?.joined_at ?? '');
    const from = Math.max(Number.isFinite(joined) ? joined - 86_400_000 : 0, end - HISTORY_DAYS * 86_400_000);
    data.historyFrom = new Date(from).toISOString();
    for (let until = end; until > from; until -= WINDOW_DAYS * 86_400_000) {
      const since = Math.max(until - WINDOW_DAYS * 86_400_000, from);
      let cursor: string | null = null;
      do {
        const q = new URLSearchParams({
          since: new Date(since).toISOString().slice(0, 19),
          until: new Date(until).toISOString().slice(0, 19),
          limit: '200',
          ...(cursor ? { cursor } : {}),
        });
        const r = await todoistGet(f, `${API}/tasks/completed/by_completion_date?${q}`, token, {
          sleep: opts.sleep,
        });
        if (!r.ok) throw new TodoistError(`Todoist answered ${r.status} for completed tasks`, 502);
        const page = (await r.json()) as { items?: TCompleted[]; next_cursor?: string | null };
        data.completed.push(...(page.items ?? []));
        cursor = page.next_cursor ?? null;
        opts.onProgress?.(
          `Fetched ${data.completed.length} completed tasks (back to ${new Date(since).toISOString().slice(0, 10)})`,
        );
      } while (cursor);
    }
  }
  return data;
}

// ── Mapping ────────────────────────────────────────────────────────────────

const COLORS = new Set([
  'berry_red',
  'red',
  'orange',
  'yellow',
  'olive_green',
  'lime_green',
  'green',
  'mint_green',
  'teal',
  'sky_blue',
  'light_blue',
  'blue',
  'grape',
  'violet',
  'lavender',
  'magenta',
  'salmon',
  'charcoal',
  'grey',
  'taupe',
]);
const color = (c?: string) => (c && COLORS.has(c) ? { color: c } : {});
const DUE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$/;

/** Todoist's priority 4 is the most urgent; ours is 1. */
export const priorityOf = (p?: number) => (p && p >= 1 && p <= 4 ? 5 - p : 4);

export function dueOf(d: TDue | null | undefined) {
  if (!d?.date) return null;
  const date = d.date.replace(/\.\d+/, '');
  if (!DUE_RE.test(date)) return null;
  return {
    date,
    string: (d.string ?? '').slice(0, 150),
    isRecurring: !!d.is_recurring,
    timezone: d.timezone ?? null,
    lang: 'en',
  };
}

function durationOf(d: TItem['duration']) {
  if (!d || !(d.amount > 0)) return null;
  return { amount: Math.round(d.amount), unit: d.unit === 'day' ? ('day' as const) : ('minute' as const) };
}

const byOrder =
  <T>(key: (x: T) => number | undefined) =>
  (a: T, b: T) =>
    (key(a) ?? 0) - (key(b) ?? 0);

function depthOf<T extends { id: string }>(
  xs: T[],
  parent: (x: T) => string | null | undefined,
): Map<string, number> {
  const ids = new Map(xs.map((x) => [x.id, x]));
  const memo = new Map<string, number>();
  const depth = (x: T, seen = 0): number => {
    if (memo.has(x.id)) return memo.get(x.id)!;
    const p = parent(x);
    const d = p && ids.has(p) && seen < 20 ? depth(ids.get(p)!, seen + 1) + 1 : 0;
    memo.set(x.id, d);
    return d;
  };
  xs.forEach((x) => depth(x));
  return memo;
}

// ── Report ────────────────────────────────────────────────────────────────

export interface ImportCounts {
  labels: number;
  filters: number;
  projects: number;
  sections: number;
  tasks: number;
  comments: number;
  files: number;
  reminders: number;
  /** Completed tasks brought over as tasks (with description, sub-tasks, comments). */
  completedTasks: number;
  /** Completions counted in the history (several per repeating task). */
  completed: number;
}
const zero = (): ImportCounts => ({
  labels: 0,
  filters: 0,
  projects: 0,
  sections: 0,
  tasks: 0,
  comments: 0,
  files: 0,
  reminders: 0,
  completedTasks: 0,
  completed: 0,
});

export interface ImportReport {
  dryRun: boolean;
  /** New things (that would be) added. */
  added: ImportCounts;
  /** Already imported earlier (skipped). */
  skipped: ImportCounts;
  /** Things that couldn't come over, with why. */
  problems: string[];
  /** Repeating dates our parser doesn't understand (kept, but they won't advance correctly). */
  unparsedRepeats: string[];
  /** How far back the completion history went. */
  historyFrom: string | null;
}

// ── Running ────────────────────────────────────────────────────────────────

type Cmd = { type: string; args: Record<string, unknown>; tempId?: string; uuid: string };

export async function importTodoist(
  db: DB,
  engine: SyncEngine,
  ownerId: string,
  data: TodoistData,
  opts: {
    dryRun: boolean;
    token: string;
    attachments: boolean;
    dataDir: string;
    fetchImpl?: typeof fetch;
    onProgress?: (m: string) => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<ImportReport> {
  const report: ImportReport = {
    dryRun: opts.dryRun,
    added: zero(),
    skipped: zero(),
    problems: [...(data.warnings ?? [])],
    unparsedRepeats: [],
    historyFrom: data.historyFrom ?? null,
  };
  const mapped = (kind: string, id: string) =>
    (
      db
        .prepare(
          'SELECT local_id FROM import_map WHERE owner_id = ? AND source = ? AND kind = ? AND source_id = ?',
        )
        .get(ownerId, SOURCE, kind, id) as { local_id: string } | undefined
    )?.local_id ?? null;
  const remember = (kind: string, id: string, local: string) =>
    db
      .prepare(
        'INSERT OR REPLACE INTO import_map (owner_id, source, kind, source_id, local_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(ownerId, SOURCE, kind, id, local);
  // Something we mapped earlier may since have been deleted here: then it's gone for good, skip.
  const ids = new Map<string, string>(); // `${kind}:${todoistId}` → local id (this run and earlier runs)
  const local = (kind: string, id: string | null | undefined) =>
    id ? (ids.get(`${kind}:${id}`) ?? null) : null;

  const inbox = (
    db.prepare('SELECT id FROM projects WHERE owner_id = ? AND is_inbox = 1').get(ownerId) as { id: string }
  ).id;
  let fake = 0;

  /** Runs commands (in batches); records each new id. In a dry run, pretends. */
  const apply = (cmds: (Cmd & { kind: string; sourceId: string; label: string })[]) => {
    for (let i = 0; i < cmds.length; i += 100) {
      const batch = cmds.slice(i, i + 100);
      if (opts.dryRun) {
        for (const c of batch) {
          ids.set(`${c.kind}:${c.sourceId}`, `dry-${fake++}`);
          report.added[c.kind as keyof ImportCounts]++;
        }
        continue;
      }
      const res = engine.sync({
        commands: batch.map(({ type, args, tempId, uuid }) => ({ type, args, tempId, uuid })),
      }) as {
        syncStatus: Record<string, unknown>;
        tempIdMapping: Record<string, string>;
      };
      for (const c of batch) {
        const st = res.syncStatus[c.uuid];
        const real = c.tempId ? res.tempIdMapping[c.tempId] : undefined;
        if (st === 'ok' && real) {
          ids.set(`${c.kind}:${c.sourceId}`, real);
          remember(c.kind, c.sourceId, real);
          report.added[c.kind as keyof ImportCounts]++;
        } else if (st === 'ok') {
          report.added[c.kind as keyof ImportCounts]++;
          remember(c.kind, c.sourceId, 'done');
        } else {
          const err = (st as { error?: string } | undefined)?.error ?? 'failed';
          report.problems.push(`${c.label}: ${err}`);
        }
      }
    }
  };
  const seen = (kind: keyof ImportCounts, id: string) => {
    const m = mapped(kind, id);
    if (!m) return false;
    ids.set(`${kind}:${id}`, m);
    report.skipped[kind]++;
    return true;
  };
  const cmd = (
    kind: keyof ImportCounts,
    sourceId: string,
    label: string,
    type: string,
    args: Record<string, unknown>,
    withId = true,
  ) => ({
    kind,
    sourceId,
    label,
    type,
    args,
    uuid: randomUUID(),
    ...(withId ? { tempId: `td-${kind}-${sourceId}` } : {}),
  });

  // Labels and filters.
  opts.onProgress?.('Labels and filters');
  const existingLabels = new Set(
    (
      db.prepare('SELECT name FROM labels WHERE owner_id = ? AND deleted_at IS NULL').all(ownerId) as {
        name: string;
      }[]
    ).map((l) => l.name.toLowerCase()),
  );
  apply(
    [...data.labels]
      .sort(byOrder((l) => l.item_order))
      .filter((l) => !seen('labels', l.id))
      .filter((l) => {
        if (!existingLabels.has(l.name.toLowerCase())) return true;
        report.skipped.labels++;
        return false;
      })
      .map((l) =>
        cmd('labels', l.id, `Label ${l.name}`, 'label_add', {
          name: l.name,
          ...color(l.color),
          isFavorite: !!l.is_favorite,
        }),
      ),
  );
  apply(
    [...data.filters]
      .sort(byOrder((f) => f.item_order))
      .filter((f) => !seen('filters', f.id))
      .map((f) =>
        cmd('filters', f.id, `Filter ${f.name}`, 'filter_add', {
          name: f.name,
          query: f.query.slice(0, 1024),
          ...color(f.color),
          isFavorite: !!f.is_favorite,
        }),
      ),
  );

  // Projects, parents first. Todoist's Inbox is ours.
  opts.onProgress?.('Projects and sections');
  // Archived projects come over too (archived again once their contents are in).
  const projects = data.projects;
  for (const p of projects) if (p.inbox_project) ids.set(`projects:${p.id}`, inbox);
  const pDepth = depthOf(projects, (p) => p.parent_id);
  const levels = [...new Set(pDepth.values())].sort((a, b) => a - b);
  for (const lvl of levels) {
    apply(
      projects
        .filter((p) => !p.inbox_project && pDepth.get(p.id) === lvl)
        .sort(byOrder((p) => p.child_order))
        .filter((p) => !seen('projects', p.id))
        .map((p) => {
          const parentId = local('projects', p.parent_id);
          return cmd('projects', p.id, `Project ${p.name}`, 'project_add', {
            name: p.name.slice(0, 1024),
            ...color(p.color),
            ...(parentId && parentId !== inbox ? { parentId } : {}),
            isFavorite: !!p.is_favorite,
            ...(p.view_style === 'board' || p.view_style === 'calendar' ? { viewStyle: p.view_style } : {}),
            ...(p.description ? { description: p.description.slice(0, 16_000) } : {}),
          });
        }),
    );
  }

  apply(
    data.sections
      .filter((s) => !s.is_archived)
      .sort(byOrder((s) => s.section_order))
      .filter((s) => !seen('sections', s.id))
      .flatMap((s) => {
        const projectId = local('projects', s.project_id);
        if (!projectId) return [];
        return [
          cmd('sections', s.id, `Section ${s.name}`, 'section_add', {
            name: s.name.slice(0, 1024),
            projectId,
          }),
        ];
      }),
  );

  // Tasks, parents first, in Todoist's order.
  opts.onProgress?.('Tasks');
  const ctx = dateContextOf(loadSettings(db, ownerId), new Date());
  const tDepth = depthOf(data.items, (i) => i.parent_id);
  for (const lvl of [...new Set(tDepth.values())].sort((a, b) => a - b)) {
    apply(
      data.items
        .filter((i) => tDepth.get(i.id) === lvl)
        .sort(byOrder((i) => i.child_order))
        .filter((i) => !seen('tasks', i.id))
        .flatMap((i) => {
          const parentId = local('tasks', i.parent_id);
          const sectionId = local('sections', i.section_id);
          const projectId = local('projects', i.project_id);
          if (i.parent_id && !parentId) {
            report.problems.push(`Task "${i.content.slice(0, 60)}": its parent wasn't imported`);
            return [];
          }
          if (!parentId && !projectId) {
            report.problems.push(`Task "${i.content.slice(0, 60)}": its project wasn't imported`);
            return [];
          }
          const due = dueOf(i.due);
          if (due?.isRecurring && !parseRecurrence(due.string, ctx)) report.unparsedRepeats.push(due.string);
          const content = i.content.trim().slice(0, 1024) || '(untitled)';
          return [
            cmd('tasks', i.id, `Task "${content.slice(0, 60)}"`, 'task_add', {
              content,
              ...(i.description ? { description: i.description.slice(0, 16_000) } : {}),
              ...(parentId ? { parentId } : sectionId ? { sectionId } : { projectId }),
              priority: priorityOf(i.priority),
              ...(i.labels?.length ? { labels: i.labels.slice(0, 100) } : {}),
              ...(due ? { due } : {}),
              ...(i.deadline?.date && /^\d{4}-\d{2}-\d{2}$/.test(i.deadline.date)
                ? { deadline: { date: i.deadline.date } }
                : {}),
              ...(durationOf(i.duration) ? { duration: durationOf(i.duration) } : {}),
              ...(i.collapsed ? { isCollapsed: true } : {}),
            }),
          ];
        }),
    );
  }

  // Reminders.
  apply(
    data.reminders
      .filter((r) => r.type === 'relative' || r.type === 'absolute')
      .filter((r) => !seen('reminders', r.id))
      .flatMap((r) => {
        const taskId = local('tasks', r.item_id);
        if (!taskId) return [];
        if (r.type === 'relative')
          return [
            cmd(
              'reminders',
              r.id,
              'Reminder',
              'reminder_add',
              { taskId, type: 'relative', minuteOffset: Math.max(0, r.minute_offset ?? 0) },
              false,
            ),
          ];
        const due = dueOf(r.due);
        return due
          ? [cmd('reminders', r.id, 'Reminder', 'reminder_add', { taskId, type: 'absolute', due }, false)]
          : [];
      }),
  );
  const locations = data.reminders.filter((r) => r.type === 'location').length;
  if (locations) report.problems.push(`${locations} location reminder(s) left out (not supported)`);

  // Completed tasks, as completed tasks: one per Todoist task (its latest completion), parents first.
  // Written directly (not as commands): they're history, so no "added" activity and no reminders.
  opts.onProgress?.('Completed tasks');
  const latest = new Map<string, TCompleted>();
  for (const c of data.completed) {
    const tid = c.task_id ?? c.id;
    if (!tid) continue;
    const prev = latest.get(tid);
    if (!prev || prev.completed_at < c.completed_at) latest.set(tid, c);
  }
  for (const tid of latest.keys()) {
    const m = mapped('completedTasks', tid);
    if (m) ids.set(`tasks:${tid}`, m);
  }
  const doneTasks = [...latest.entries()].filter(([tid]) => {
    if (local('tasks', tid)) {
      if (mapped('completedTasks', tid)) report.skipped.completedTasks++;
      return false; // still open here (a repeating task), or brought over earlier
    }
    return true;
  });
  const newlyDone: string[] = [];
  if (doneTasks.length) {
    const asItems = doneTasks.map(([tid, c]) => ({ ...c, id: tid }));
    const cDepth = depthOf(asItems, (c) => c.parent_id);
    const store = new Store(db, ownerId, new Date().toISOString());
    let key: string | null = null;
    const write = () => {
      for (const lvl of [...new Set(cDepth.values())].sort((a, b) => a - b)) {
        for (const c of asItems.filter((x) => cDepth.get(x.id) === lvl)) {
          const parentId = local('tasks', c.parent_id);
          const projectId = parentId
            ? (
                db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(parentId) as
                  { project_id: string } | undefined
              )?.project_id
            : (local('projects', c.project_id) ?? inbox);
          if (opts.dryRun) {
            ids.set(`tasks:${c.id}`, `dry-${fake++}`);
            newlyDone.push(c.id);
            report.added.completedTasks++;
            continue;
          }
          const id = ulid();
          key = keyAfter(key);
          const due = dueOf(c.due);
          store.insert('tasks', {
            id,
            projectId: projectId ?? inbox,
            sectionId: parentId ? null : local('sections', c.section_id),
            parentId,
            content: c.content.trim().slice(0, 1024) || '(untitled)',
            description: (c.description ?? '').slice(0, 16_000),
            orderKey: key,
            dayOrderKey: null,
            priority: priorityOf(c.priority),
            labels: (c.labels ?? []).slice(0, 100),
            due: due ? { ...due, isRecurring: false } : null,
            deadline:
              c.deadline?.date && /^\d{4}-\d{2}-\d{2}$/.test(c.deadline.date)
                ? { date: c.deadline.date }
                : null,
            duration: durationOf(c.duration),
            isCollapsed: false,
            checked: true,
            completedAt: new Date(c.completed_at).toISOString(),
          });
          ids.set(`tasks:${c.id}`, id);
          remember('completedTasks', c.id, id);
          newlyDone.push(c.id);
          report.added.completedTasks++;
          // History imported by an earlier run pointed at a placeholder id: point it here now.
          db.prepare('UPDATE completed_occurrences SET task_id = ? WHERE owner_id = ? AND task_id = ?').run(
            id,
            ownerId,
            `todoist-${c.id}`,
          );
        }
      }
    };
    if (opts.dryRun) write();
    else db.transaction(write)();
  }

  // Their comments (and files) aren't in a sync: ask for each completed task once.
  const toAsk = [...latest.keys()].filter(
    (tid) => (newlyDone.includes(tid) || mapped('completedTasks', tid)) && !mapped('completedComments', tid),
  );
  if (toAsk.length && opts.dryRun) {
    report.problems.push(`Comments on ${toAsk.length} completed task(s) are checked during the real import`);
  } else if (toAsk.length) {
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let asked = 0;
    for (const tid of toAsk) {
      try {
        const found = await allPages<TNote>(
          opts.fetchImpl ?? fetch,
          `${API}/comments?task_id=${encodeURIComponent(tid)}`,
          opts.token,
          opts.sleep,
        );
        data.notes.push(...found.filter((n) => !n.is_deleted).map((n) => ({ ...n, item_id: tid })));
        remember('completedComments', tid, 'done');
      } catch (e) {
        report.problems.push(`Comments of a completed task couldn't be read (${(e as Error).message})`);
      }
      if (++asked % 25 === 0)
        opts.onProgress?.(`Checked comments on ${asked} of ${toAsk.length} completed tasks`);
      await sleep(150);
    }
  }

  // Comments, with their files downloaded.
  opts.onProgress?.('Comments and files');
  let filesBytes = 0;
  const comments: (Cmd & { kind: string; sourceId: string; label: string })[] = [];
  for (const n of [...data.notes, ...data.project_notes].sort((a, b) =>
    (a.posted_at ?? '').localeCompare(b.posted_at ?? ''),
  )) {
    if (seen('comments', n.id)) continue;
    const target = n.item_id
      ? { taskId: local('tasks', n.item_id) }
      : { projectId: local('projects', n.project_id) };
    if (!Object.values(target)[0]) continue;
    let attachment: unknown = null;
    const file = n.file_attachment;
    let content = (n.content ?? '').slice(0, 16_000);
    if (file?.file_url) {
      if (!opts.attachments || file.resource_type === 'url') {
        content = [content, file.file_url].filter(Boolean).join('\n\n');
      } else if ((file.file_size ?? 0) > MAX_FILE || filesBytes + (file.file_size ?? 0) > MAX_FILES_TOTAL) {
        report.problems.push(`File "${file.file_name}" too large; linked instead`);
        content = [content, file.file_url].filter(Boolean).join('\n\n');
      } else if (opts.dryRun) {
        report.added.files++;
        filesBytes += file.file_size ?? 0;
      } else {
        try {
          const r = await (opts.fetchImpl ?? fetch)(file.file_url, {
            headers: { authorization: `Bearer ${opts.token}` },
            signal: AbortSignal.timeout(120_000),
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const bytes = Buffer.from(await r.arrayBuffer());
          filesBytes += bytes.length;
          attachment = storeUpload(
            db,
            ownerId,
            opts.dataDir,
            file.file_name || 'file',
            file.file_type || '',
            bytes,
          );
          report.added.files++;
          opts.onProgress?.(`Downloaded ${report.added.files} files`);
        } catch (e) {
          report.problems.push(
            `File "${file.file_name}" couldn't be downloaded (${e instanceof Error ? e.message : e}); linked instead`,
          );
          content = [content, file.file_url].filter(Boolean).join('\n\n');
        }
      }
    }
    if (!content.trim() && !attachment) continue;
    comments.push(
      cmd(
        'comments',
        n.id,
        'Comment',
        'comment_add',
        { ...target, content, ...(attachment ? { attachment } : {}) },
        false,
      ),
    );
  }
  apply(comments);

  // Completion history: counted for productivity and karma (not added as tasks).
  if (data.completed.length) {
    opts.onProgress?.('Completion history');
    const insert = db.prepare(
      `INSERT INTO completed_occurrences (id, owner_id, task_id, project_id, section_id, content, due_date, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const rows = data.completed.filter((c) => {
      const key = `${c.task_id ?? c.id}@${c.completed_at}`;
      if (seen('completed', key)) return false;
      return true;
    });
    if (opts.dryRun) report.added.completed += rows.length;
    else
      db.transaction(() => {
        for (const c of rows) {
          const key = `${c.task_id ?? c.id}@${c.completed_at}`;
          const projectId = local('projects', c.project_id) ?? inbox;
          const id = ulid();
          insert.run(
            id,
            ownerId,
            local('tasks', c.task_id ?? c.id) ?? `todoist-${c.task_id ?? c.id}`,
            projectId,
            local('sections', c.section_id),
            c.content.slice(0, 1024),
            dueOf(c.due)?.date ?? null,
            new Date(c.completed_at).toISOString(),
          );
          remember('completed', key, id);
          report.added.completed++;
        }
      })();
  }
  // Archived projects go back to being archived now that everything is in.
  if (!opts.dryRun) {
    const toArchive = data.projects
      .filter((p) => p.is_archived)
      .map((p) => local('projects', p.id))
      .filter((id): id is string => !!id && id !== inbox)
      .filter(
        (id) =>
          (db.prepare('SELECT is_archived FROM projects WHERE id = ?').get(id) as { is_archived: number })
            ?.is_archived === 0,
      );
    if (toArchive.length)
      engine.sync({
        commands: toArchive.map((id) => ({ type: 'project_archive', args: { id }, uuid: randomUUID() })),
      });
  }
  report.unparsedRepeats = [...new Set(report.unparsedRepeats)];
  return report;
}

// ── Jobs (an import can outlast one HTTP request) ─────────────────────────

export interface ImportJob {
  id: string;
  state: 'running' | 'done' | 'failed';
  progress: string;
  report: ImportReport | null;
  error: string | null;
  startedAt: string;
}

const jobs = new Map<string, ImportJob>();

export function getJob(id: string): ImportJob | null {
  return jobs.get(id) ?? null;
}

export function startImport(
  db: DB,
  engine: SyncEngine,
  ownerId: string,
  opts: {
    token: string;
    dryRun: boolean;
    completed: boolean;
    attachments: boolean;
    dataDir: string;
    fetchImpl?: typeof fetch;
  },
): ImportJob {
  if ([...jobs.values()].some((j) => j.state === 'running'))
    throw new TodoistError('An import is already running', 409);
  const job: ImportJob = {
    id: ulid(),
    state: 'running',
    progress: 'Connecting to Todoist',
    report: null,
    error: null,
    startedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  const onProgress = (m: string) => (job.progress = m);
  void (async () => {
    try {
      const data = await fetchTodoist(opts.token, {
        completed: opts.completed,
        now: new Date(),
        fetchImpl: opts.fetchImpl,
        onProgress,
      });
      job.report = await importTodoist(db, engine, ownerId, data, { ...opts, onProgress });
      job.state = 'done';
      job.progress = 'Done';
    } catch (e) {
      job.state = 'failed';
      job.error = e instanceof Error ? e.message : String(e);
    }
  })();
  return job;
}

/** For tests. */
export const _jobs = jobs;
