/** The main views. Layout options (board, calendar, display menu) come in Phase 7. */
import { useEffect, useMemo, useState } from 'react';
import { addDays, formatDate, parseDueDate, type Id, type Task } from '@todontist/core';
import {
  activeTasks,
  byOrder,
  filterView,
  labelView,
  projectView,
  sortedLabels,
  taskTree,
  todayView,
  upcomingView,
} from '@todontist/client';
import { run, scheduleTasks, type QuickDate } from '../actions.js';
import { apiFetch } from '../api.js';
import { useData, useNow } from '../data.js';
import { colorHex, dayHeading, monthShort, plural, relativeDay, todayDate, weekdayName } from '../format.js';
import { plainText } from '../markdown.js';
import { Link, navigate } from '../router.js';
import { addProject, projectMenuItems } from '../shell/project-menu.js';
import { TaskList, type TaskGroup } from '../tasks/TaskList.js';
import { promptDialog } from '../ui/dialog.js';
import { EmptyState } from '../ui/empty.js';
import { Icon } from '../ui/icons.js';
import { Menu, useAnchor, type MenuEntry } from '../ui/popover.js';
import { Loading, useTitle, ViewHeader } from './common.js';

const flatNodes = (tasks: Task[]) => tasks.map((task) => ({ task, children: [] }));

// ── Today ───────────────────────────────────────────────────────────────────

export function TodayView() {
  const { state, synced } = useData();
  const now = useNow();
  const v = todayView(state, now);
  const today = todayDate(state.settings, now);
  const key = formatDate(today);
  useTitle('Today');
  const total = v.today.length + v.overdue.length;
  const overdue: TaskGroup[] = [
    {
      key: 'overdue',
      title: (
        <span className="group-title-row">
          Overdue <RescheduleButton ids={v.overdue.map((t) => t.id)} />
        </span>
      ),
      tasks: flatNodes(v.overdue),
    },
  ];
  const todayGroups: TaskGroup[] = [
    {
      key: 'today',
      title: v.overdue.length ? dayHeading(today, today, state.settings.dateFormat) : undefined,
      tasks: flatNodes(v.today),
      addDefaults: { dueDate: key },
    },
  ];
  return (
    <>
      <ViewHeader title="Today" subtitle={total ? plural(total, 'task') : undefined} />
      {!synced && !total ? (
        <Loading />
      ) : (
        <>
          {v.overdue.length > 0 && (
            <TaskList listId="overdue" groups={overdue} options={{ showProject: true }} />
          )}
          <TaskList listId="today" mode="day" groups={todayGroups} options={{ showProject: true }} />
        </>
      )}
      {synced && total === 0 && (
        <EmptyState art="today" title="Nothing due today">
          Enjoy the free time, or plan something new.
        </EmptyState>
      )}
    </>
  );
}

function RescheduleButton({ ids }: { ids: Id[] }) {
  const m = useAnchor();
  const pick = (p: QuickDate) => () => scheduleTasks(ids, p);
  const items: MenuEntry[] = [
    { label: 'Today', icon: 'today', onSelect: pick('today') },
    { label: 'Tomorrow', icon: 'sun', onSelect: pick('tomorrow') },
    { label: 'This weekend', icon: 'calendar', onSelect: pick('weekend') },
    { label: 'Next week', icon: 'upcoming', onSelect: pick('next-week') },
  ];
  return (
    <>
      <button type="button" className="link small" onClick={m.toggle}>
        Reschedule
      </button>
      {m.anchor && (
        <Menu anchor={m.anchor} onClose={m.close} items={items} label="Reschedule overdue tasks" />
      )}
    </>
  );
}

// ── Upcoming ────────────────────────────────────────────────────────────────

export function UpcomingView({ date }: { date: string | null }) {
  const { state, synced } = useData();
  const now = useNow();
  const today = todayDate(state.settings, now);
  const start = (date && parseDueDate(date)?.local.date) || today;
  const startKey = formatDate(
    start.y * 10000 + start.m * 100 + start.d < today.y * 10000 + today.m * 100 + today.d ? today : start,
  );
  const [days, setDays] = useState(14);
  useEffect(() => setDays(14), [startKey]);
  const v = upcomingView(state, now, { from: startKey, days });
  useTitle('Upcoming');
  const go = (d: string | null) => navigate({ name: 'upcoming', date: d }, { replace: true });
  const startDate = parseDueDate(startKey)!.local.date;

  const groups: TaskGroup[] = [];
  if (v.overdue.length && startKey === formatDate(today))
    groups.push({
      key: 'overdue',
      title: (
        <span className="group-title-row">
          Overdue <RescheduleButton ids={v.overdue.map((t) => t.id)} />
        </span>
      ),
      tasks: flatNodes(v.overdue),
    });
  for (const d of v.days) {
    const cd = parseDueDate(d.date)!.local.date;
    groups.push({
      key: d.date,
      title: dayHeading(cd, today, state.settings.dateFormat),
      // Future occurrences of recurring tasks show as their own rows (same task, another day).
      tasks: d.items.map((i) => ({
        task: i.task,
        children: [],
        occurrence: i.isOccurrence ? i.date : undefined,
      })),
      addDefaults: { dueDate: d.date },
    });
  }
  return (
    <>
      <ViewHeader
        title="Upcoming"
        subtitle={`${monthShort(startDate.m)} ${startDate.y}`}
        actions={
          <div className="week-nav">
            <button
              type="button"
              className="icon-btn"
              aria-label="Previous week"
              onClick={() => go(formatDate(addDays(startDate, -7)))}
            >
              <Icon name="chevronLeft" />
            </button>
            <button type="button" className="btn small" onClick={() => go(null)}>
              Today
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Next week"
              onClick={() => go(formatDate(addDays(startDate, 7)))}
            >
              <Icon name="chevronRight" />
            </button>
          </div>
        }
      />
      <WeekStrip start={startDate} today={today} onPick={(d) => go(d)} />
      {!synced && !activeTasks(state).length ? (
        <Loading />
      ) : (
        <TaskList listId="upcoming" groups={groups} options={{ showProject: true, hideDate: true }} />
      )}
      <button type="button" className="btn load-more" onClick={() => setDays((d) => d + 14)}>
        Show more days
      </button>
    </>
  );
}

function WeekStrip({
  start,
  today,
  onPick,
}: {
  start: ReturnType<typeof todayDate>;
  today: ReturnType<typeof todayDate>;
  onPick: (d: string) => void;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return (
    <div className="week-strip" role="list">
      {days.map((d) => {
        const key = formatDate(d);
        const isToday = key === formatDate(today);
        return (
          <button
            key={key}
            type="button"
            role="listitem"
            className={`week-day ${isToday ? 'today' : ''}`}
            onClick={() => {
              document
                .querySelector(`[data-group-key="${key}"]`)
                ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
              if (!document.querySelector(`[data-group-key="${key}"]`)) onPick(key);
            }}
            aria-label={`${weekdayName(d)}, ${relativeDay(d, today)}`}
          >
            <span className="wd">{weekdayName(d).slice(0, 3)}</span>
            <span className="dn">{d.d}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── Project & Inbox ─────────────────────────────────────────────────────────

export function ProjectView({ id, inbox = false }: { id: Id | null; inbox?: boolean }) {
  const { state, synced } = useData();
  const project = id ? state.projects[id] : null;
  const v = id ? projectView(state, id) : null;
  const menu = useAnchor();
  useTitle(inbox ? 'Inbox' : (project?.name ?? 'Project'));

  if (!project || !v) {
    if (!synced) return <Loading />;
    return <NotFound what="project" />;
  }
  const groups: TaskGroup[] = v.groups.map((g) => ({
    key: g.section?.id ?? 'none',
    section: g.section,
    tasks: g.tasks,
    addDefaults: { projectId: project.id, sectionId: g.section?.id ?? null },
  }));
  const total = v.groups.reduce((n, g) => n + g.tasks.length, 0);
  return (
    <>
      <ViewHeader
        title={inbox ? 'Inbox' : project.name}
        icon={
          inbox ? undefined : <span className="dot dot-lg" style={{ background: colorHex(project.color) }} />
        }
        actions={
          <>
            <button
              type="button"
              className="btn small"
              onClick={async () => {
                const name = await promptDialog({
                  title: 'Add section',
                  label: 'Section name',
                  confirmLabel: 'Add',
                });
                if (name) run({ type: 'section_add', args: { projectId: project.id, name } });
              }}
            >
              Add section
            </button>
            <button type="button" className="icon-btn" aria-label="Project actions" onClick={menu.toggle}>
              <Icon name="dots" />
            </button>
            {menu.anchor && (
              <Menu
                anchor={menu.anchor}
                onClose={menu.close}
                label="Project actions"
                placement="bottom-end"
                items={projectMenuItems(project, { onCurrent: true })}
              />
            )}
          </>
        }
      />
      {project.isArchived && (
        <p className="banner">
          This project is archived.{' '}
          <button
            type="button"
            className="link"
            onClick={() => run({ type: 'project_unarchive', args: { id: project.id } })}
          >
            Unarchive
          </button>
        </p>
      )}
      {project.description && <p className="view-desc">{project.description}</p>}
      <TaskList listId={`project:${project.id}`} mode="project" groups={groups} />
      {total === 0 && v.groups.length === 1 && (
        <EmptyState art={inbox ? 'inbox' : 'project'} title={inbox ? 'Your inbox is empty' : 'No tasks yet'}>
          {inbox ? 'Tasks without a project land here.' : 'Add a task to get started.'}
        </EmptyState>
      )}
    </>
  );
}

// ── Label & Filter ──────────────────────────────────────────────────────────

export function LabelView({ label }: { label: string }) {
  const { state } = useData();
  const tasks = labelView(state, label);
  const meta = Object.values(state.labels).find((l) => l.name.toLowerCase() === label.toLowerCase());
  useTitle(label);
  return (
    <>
      <ViewHeader
        title={meta?.name ?? label}
        icon={<Icon name="label" size={22} style={{ color: colorHex(meta?.color) }} />}
        subtitle={tasks.length ? plural(tasks.length, 'task') : undefined}
      />
      <TaskList
        listId={`label:${label}`}
        groups={[{ key: 'all', tasks: taskTree(tasks), addDefaults: { label: meta?.name ?? label } }]}
        options={{ showProject: true }}
      />
      {tasks.length === 0 && <EmptyState art="label" title="No tasks with this label" />}
    </>
  );
}

export function FilterView({ id }: { id: Id }) {
  const { state, synced } = useData();
  const now = useNow();
  const filter = state.filters[id];
  useTitle(filter?.name ?? 'Filter');
  if (!filter) return synced ? <NotFound what="filter" /> : <Loading />;
  const v = filterView(state, filter.query, now);
  return (
    <>
      <ViewHeader
        title={filter.name}
        icon={<Icon name="filter" size={22} style={{ color: colorHex(filter.color) }} />}
        subtitle={<code className="query">{filter.query}</code>}
      />
      {!v.ok ? (
        <p className="banner" role="alert">
          This filter has a problem: {v.error.message}
        </p>
      ) : (
        <>
          <TaskList
            listId={`filter:${id}`}
            groups={v.groups.map((g, i) => ({
              key: String(i),
              title: v.groups.length > 1 ? g.query : undefined,
              tasks: flatNodes(g.tasks),
            }))}
            options={{ showProject: true }}
          />
          {v.groups.every((g) => !g.tasks.length) && (
            <EmptyState art="search" title="No tasks match this filter" />
          )}
        </>
      )}
    </>
  );
}

// ── Filters & Labels ────────────────────────────────────────────────────────

export function FiltersLabelsView() {
  const { state } = useData();
  const now = useNow();
  useTitle('Filters & Labels');
  const filters = Object.values(state.filters).sort(byOrder);
  const labels = sortedLabels(state.labels);
  const counts = new Map<string, number>();
  for (const t of activeTasks(state))
    for (const l of t.labels) counts.set(l.toLowerCase(), (counts.get(l.toLowerCase()) ?? 0) + 1);

  return (
    <>
      <ViewHeader title="Filters & Labels" />
      <section className="fl-section">
        <header className="group-head">
          <h2>Filters</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Add filter"
            onClick={async () => {
              const name = await promptDialog({ title: 'Add filter', label: 'Name', confirmLabel: 'Next' });
              if (!name) return;
              const query = await promptDialog({
                title: `Query for “${name}”`,
                label: 'Query (e.g. today | overdue)',
                confirmLabel: 'Add',
              });
              if (query) run({ type: 'filter_add', args: { name, query } });
            }}
          >
            <Icon name="plus" size={16} />
          </button>
        </header>
        {filters.length === 0 && <p className="muted">No filters yet.</p>}
        <ul className="fl-list">
          {filters.map((f) => {
            const v = filterView(state, f.query, now);
            const n = v.ok ? v.groups.reduce((s, g) => s + g.tasks.length, 0) : null;
            return (
              <li key={f.id}>
                <Link to={{ name: 'filter', id: f.id }} className="fl-item">
                  <Icon name="filter" style={{ color: colorHex(f.color) }} />
                  <span className="nav-label">{f.name}</span>
                  <code className="query">{f.query}</code>
                  {n !== null ? <span className="nav-count">{n || ''}</span> : <Icon name="warn" size={16} />}
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="fl-section">
        <header className="group-head">
          <h2>Labels</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Add label"
            onClick={async () => {
              const name = await promptDialog({ title: 'Add label', label: 'Name', confirmLabel: 'Add' });
              if (name) run({ type: 'label_add', args: { name: name.replace(/^[@%]/, '') } });
            }}
          >
            <Icon name="plus" size={16} />
          </button>
        </header>
        {labels.length === 0 && <p className="muted">No labels yet.</p>}
        <ul className="fl-list">
          {labels.map((l) => (
            <li key={l.id}>
              <Link to={{ name: 'label', label: l.name }} className="fl-item">
                <Icon name="label" style={{ color: colorHex(l.color) }} />
                <span className="nav-label">{l.name}</span>
                <span className="nav-count">{counts.get(l.name.toLowerCase()) || ''}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

// ── Completed & Activity ────────────────────────────────────────────────────

interface CompletedRow {
  id: string;
  taskId: string;
  projectId: string;
  sectionId: string | null;
  content: string;
  dueDate: string | null;
  completedAt: string;
}

interface Page<T> {
  results: T[];
  nextCursor: string | null;
}

function usePaged<T>(path: string, deps: unknown[]) {
  const [rows, setRows] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = async (c: string | null, reset: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const sep = path.includes('?') ? '&' : '?';
      const page = await apiFetch<Page<T>>(`${path}${c ? `${sep}cursor=${encodeURIComponent(c)}` : ''}`);
      setRows((r) => (reset ? page.results : [...r, ...page.results]));
      setCursor(page.nextCursor);
    } catch (e) {
      setError(
        navigator.onLine
          ? (e as Error).message
          : 'You’re offline. Completed tasks and activity need a connection.',
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return {
    rows,
    loading,
    error,
    more: cursor ? () => void load(cursor, false) : null,
    reload: () => void load(null, true),
  };
}

function byDay<T>(rows: T[], at: (r: T) => string): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const d = new Date(at(r));
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return [...out];
}

export function CompletedView() {
  const { state, lastSyncAt } = useData();
  const now = useNow();
  const [projectId, setProjectId] = useState('');
  useTitle('Completed');
  const { rows, loading, error, more, reload } = usePaged<CompletedRow>(
    `/tasks/completed?limit=50${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`,
    [projectId],
  );
  // Refresh when something syncs (a task was completed elsewhere).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => reload(), [lastSyncAt]);
  const today = todayDate(state.settings, now);
  const projects = Object.values(state.projects).sort(byOrder);
  return (
    <>
      <ViewHeader
        title="Completed"
        actions={
          <>
            <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.isInbox ? 'Inbox' : p.name}
                </option>
              ))}
            </select>
            <Link to={{ name: 'activity' }} className="btn small">
              Activity log
            </Link>
          </>
        }
      />
      {error && <p className="banner">{error}</p>}
      {!loading && !error && rows.length === 0 && <EmptyState art="done" title="Nothing completed yet" />}
      {byDay(rows, (r) => r.completedAt).map(([day, list]) => (
        <section key={day} className="task-group">
          <header className="group-head">
            <h2>{dayHeading(parseDueDate(day)!.local.date, today, state.settings.dateFormat)}</h2>
          </header>
          <ul className="history">
            {list.map((r) => {
              const p = state.projects[r.projectId];
              const t = state.tasks[r.taskId];
              return (
                <li key={r.id} className="history-row">
                  <Icon name="done" className="icon done-icon" />
                  <div className="history-main">
                    <span className="history-text">{plainText(r.content)}</span>
                    <span className="muted small">
                      {new Date(r.completedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      {p && <> · {p.isInbox ? 'Inbox' : p.name}</>}
                    </span>
                  </div>
                  {t?.checked && (
                    <button
                      type="button"
                      className="link small"
                      onClick={() => run({ type: 'task_uncomplete', args: { id: r.taskId } })}
                    >
                      Reopen
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {loading && <Loading />}
      {more && !loading && (
        <button type="button" className="btn load-more" onClick={more}>
          Load more
        </button>
      )}
    </>
  );
}

interface ActivityRow {
  id: number;
  objectType: string;
  objectId: string;
  eventType: string;
  parentProjectId: string | null;
  extraData: Record<string, unknown> | null;
  eventDate: string;
}

const EVENT_TYPES = [
  'added',
  'updated',
  'completed',
  'uncompleted',
  'deleted',
  'moved',
  'archived',
  'unarchived',
];

export function ActivityView() {
  const { state } = useData();
  const now = useNow();
  const [eventType, setEventType] = useState('');
  const [objectType, setObjectType] = useState('');
  useTitle('Activity');
  const qs = new URLSearchParams({ limit: '50' });
  if (eventType) qs.set('eventType', eventType);
  if (objectType) qs.set('objectType', objectType);
  const { rows, loading, error, more } = usePaged<ActivityRow>(`/activity?${qs}`, [eventType, objectType]);
  const today = todayDate(state.settings, now);
  const nameOf = (r: ActivityRow) => {
    const x = r.extraData ?? {};
    const text = (x.content ?? x.name) as string | undefined;
    if (text) return plainText(text);
    const obj =
      r.objectType === 'task'
        ? state.tasks[r.objectId]?.content
        : r.objectType === 'project'
          ? state.projects[r.objectId]?.name
          : r.objectType === 'section'
            ? state.sections[r.objectId]?.name
            : undefined;
    return obj ? plainText(obj) : `a ${r.objectType}`;
  };
  return (
    <>
      <ViewHeader
        title="Activity"
        actions={
          <>
            <select
              aria-label="Object type"
              value={objectType}
              onChange={(e) => setObjectType(e.target.value)}
            >
              <option value="">Everything</option>
              {['task', 'project', 'section', 'comment', 'label', 'filter'].map((t) => (
                <option key={t} value={t}>
                  {t[0]!.toUpperCase() + t.slice(1)}s
                </option>
              ))}
            </select>
            <select aria-label="Event type" value={eventType} onChange={(e) => setEventType(e.target.value)}>
              <option value="">All events</option>
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t[0]!.toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
          </>
        }
      />
      {error && <p className="banner">{error}</p>}
      {!loading && !error && rows.length === 0 && <EmptyState art="done" title="No activity yet" />}
      {byDay(rows, (r) => r.eventDate).map(([day, list]) => (
        <section key={day} className="task-group">
          <header className="group-head">
            <h2>{dayHeading(parseDueDate(day)!.local.date, today, state.settings.dateFormat)}</h2>
          </header>
          <ul className="history">
            {list.map((r) => {
              const p = r.parentProjectId ? state.projects[r.parentProjectId] : null;
              return (
                <li key={r.id} className="history-row">
                  <span className={`event-badge ev-${r.eventType}`}>{r.eventType}</span>
                  <div className="history-main">
                    <span className="history-text">
                      {r.objectType === 'task' && state.tasks[r.objectId] ? (
                        <Link to={{ name: 'task', id: r.objectId }}>{nameOf(r)}</Link>
                      ) : (
                        nameOf(r)
                      )}
                    </span>
                    <span className="muted small">
                      {r.objectType} ·{' '}
                      {new Date(r.eventDate).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      {p && <> · {p.isInbox ? 'Inbox' : p.name}</>}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {loading && <Loading />}
      {more && !loading && (
        <button type="button" className="btn load-more" onClick={more}>
          Load more
        </button>
      )}
    </>
  );
}

// ── Search ──────────────────────────────────────────────────────────────────

export function SearchView({ q }: { q: string }) {
  const { state } = useData();
  useTitle(q ? `Search: ${q}` : 'Search');
  const needle = q.trim().toLowerCase();
  const results = useMemo(() => {
    if (!needle) return null;
    const has = (s: string) => s.toLowerCase().includes(needle);
    const active = activeTasks(state);
    return {
      tasks: active.filter((t) => has(t.content)),
      descriptions: active.filter((t) => !has(t.content) && has(t.description)),
      projects: Object.values(state.projects).filter((p) => !p.isInbox && has(p.name)),
      sections: Object.values(state.sections).filter((s) => !s.isArchived && has(s.name)),
      labels: Object.values(state.labels).filter((l) => has(l.name)),
      filters: Object.values(state.filters).filter((f) => has(f.name)),
      comments: Object.values(state.comments).filter(
        (c) => c.taskId && state.tasks[c.taskId] && has(c.content),
      ),
    };
  }, [needle, state]);

  return (
    <>
      <ViewHeader title={q ? `Results for “${q}”` : 'Search'} />
      {!results && (
        <EmptyState art="search" title="Search your tasks">
          Type in the search box above.
        </EmptyState>
      )}
      {results && (
        <>
          {results.tasks.length > 0 && (
            <TaskList
              listId="search:tasks"
              groups={[{ key: 't', title: 'Tasks', tasks: flatNodes(results.tasks) }]}
              options={{ showProject: true }}
            />
          )}
          {results.descriptions.length > 0 && (
            <TaskList
              listId="search:desc"
              groups={[{ key: 'd', title: 'In descriptions', tasks: flatNodes(results.descriptions) }]}
              options={{ showProject: true }}
            />
          )}
          {results.comments.length > 0 && (
            <ResultList title="Comments">
              {results.comments.map((c) => (
                <li key={c.id}>
                  <Link to={{ name: 'task', id: c.taskId! }} className="fl-item">
                    <Icon name="comment" />
                    <span className="nav-label">{plainText(c.content)}</span>
                    <span className="muted small">{plainText(state.tasks[c.taskId!]?.content ?? '')}</span>
                  </Link>
                </li>
              ))}
            </ResultList>
          )}
          {results.projects.length > 0 && (
            <ResultList title="Projects">
              {results.projects.map((p) => (
                <li key={p.id}>
                  <Link to={{ name: 'project', id: p.id }} className="fl-item">
                    <span className="dot" style={{ background: colorHex(p.color) }} />
                    <span className="nav-label">{p.name}</span>
                    {p.isArchived && <span className="muted small">archived</span>}
                  </Link>
                </li>
              ))}
            </ResultList>
          )}
          {results.sections.length > 0 && (
            <ResultList title="Sections">
              {results.sections.map((s) => (
                <li key={s.id}>
                  <Link to={{ name: 'project', id: s.projectId }} className="fl-item">
                    <Icon name="section" />
                    <span className="nav-label">{s.name}</span>
                    <span className="muted small">{state.projects[s.projectId]?.name}</span>
                  </Link>
                </li>
              ))}
            </ResultList>
          )}
          {results.labels.length > 0 && (
            <ResultList title="Labels">
              {results.labels.map((l) => (
                <li key={l.id}>
                  <Link to={{ name: 'label', label: l.name }} className="fl-item">
                    <Icon name="label" style={{ color: colorHex(l.color) }} />
                    <span className="nav-label">{l.name}</span>
                  </Link>
                </li>
              ))}
            </ResultList>
          )}
          {results.filters.length > 0 && (
            <ResultList title="Filters">
              {results.filters.map((f) => (
                <li key={f.id}>
                  <Link to={{ name: 'filter', id: f.id }} className="fl-item">
                    <Icon name="filter" style={{ color: colorHex(f.color) }} />
                    <span className="nav-label">{f.name}</span>
                  </Link>
                </li>
              ))}
            </ResultList>
          )}
          {Object.values(results).every((r) => r.length === 0) && (
            <EmptyState art="search" title="No results" />
          )}
        </>
      )}
    </>
  );
}

function ResultList({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="task-group">
      <header className="group-head">
        <h2>{title}</h2>
      </header>
      <ul className="fl-list">{children}</ul>
    </section>
  );
}

// ── Not found ───────────────────────────────────────────────────────────────

export function NotFound({ what = 'page' }: { what?: string }) {
  useTitle('Not found');
  return (
    <EmptyState art="search" title={`This ${what} doesn’t exist`}>
      It may have been deleted. <Link to={{ name: 'today' }}>Go to Today</Link>
    </EmptyState>
  );
}

export { addProject };
