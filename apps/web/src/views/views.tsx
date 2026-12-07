/** The main views. Each hands its tasks to TaskLayout, which applies the Display options. */
import { useEffect, useMemo, useState } from 'react';
import {
  addDays,
  compareDates,
  compileFilter,
  dayNumber,
  formatDate,
  instantToLocal,
  isoWeekday,
  parseDueDate,
  runFilter,
  type CivilDate,
  type Id,
  type Task,
} from '@todontist/core';
import {
  activeTasks,
  byOrder,
  dateContext,
  filterView,
  labelView,
  projectView,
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
import { useDrag } from '../dnd.js';
import { TaskList, type TaskGroup } from '../tasks/TaskList.js';
import { openTaskPopover } from '../tasks/TaskMenu.js';
import { sectionBuckets, type Bucket } from './arrange.js';
import { DisplayMenu } from './DisplayMenu.js';
import { openFilterEditor, openLabelEditor } from './FiltersLabels.js';
import { TaskLayout } from './Layout.js';
import { useViewOptions } from './view-options.js';
import { ProjectMark, sectionLimitReached } from '../shell/ProjectEditor.js';
import { confirmDialog, promptDialog } from '../ui/dialog.js';
import { EmptyState } from '../ui/empty.js';
import { Icon } from '../ui/icons.js';
import { Menu, useAnchor, type MenuEntry } from '../ui/popover.js';
import { Loading, useTitle, ViewHeader } from './common.js';

const flatNodes = (tasks: Task[]) => tasks.map((task) => ({ task, children: [] }));

// ── Today ───────────────────────────────────────────────────────────────────

export function TodayView() {
  const { state, synced } = useData();
  const now = useNow();
  const drag = useDrag();
  const opts = useViewOptions('today', 'today');
  const v = todayView(state, now);
  const today = todayDate(state.settings, now);
  const key = formatDate(today);
  const tomorrow = formatDate(addDays(today, 1));
  useTitle('Today');
  const total = v.today.length + v.overdue.length;
  const tasks = useMemo(() => [...v.overdue, ...v.today], [v.overdue, v.today]);
  const tz = state.settings.timezone;

  const groups = useMemo(() => {
    const out: TaskGroup[] = [];
    if (v.overdue.length)
      out.push({
        key: 'overdue',
        title: (
          <span className="group-title-row">
            Overdue <RescheduleButton ids={v.overdue.map((t) => t.id)} />
          </span>
        ),
        tasks: flatNodes(v.overdue),
        drop: null,
      });
    out.push({
      key: 'today',
      title: v.overdue.length ? dayHeading(today, today, state.settings.dateFormat) : undefined,
      tasks: flatNodes(v.today),
      addDefaults: { dueDate: key },
      drop: { kind: 'date', date: key },
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.overdue, v.today, key, state.settings.dateFormat]);

  // While a task is dragged in the list, a last group offers "move to tomorrow".
  const dragging = drag.data?.listId === 'today' && drag.data.kind === 'task';
  const listGroups = useMemo(
    () =>
      dragging
        ? [
            ...groups,
            {
              key: 'postpone',
              title: (
                <span className="postpone-drop">
                  <Icon name="sun" size={14} /> Drop here to move to tomorrow
                </span>
              ),
              tasks: [],
              drop: { kind: 'date' as const, date: tomorrow },
            },
          ]
        : groups,
    [dragging, groups, tomorrow],
  );

  const columns: Bucket[] = useMemo(
    () => [
      ...(v.overdue.length ? [{ key: 'overdue', title: 'Overdue', tasks: v.overdue, drop: null }] : []),
      {
        key: 'today',
        title: 'Today',
        tasks: v.today,
        drop: { kind: 'date', date: key },
        add: { dueDate: key },
      },
    ],
    [v.overdue, v.today, key],
  );

  return (
    <>
      <ViewHeader
        title="Today"
        subtitle={total ? plural(total, 'task') : undefined}
        actions={<DisplayMenu viewKey="today" kind="today" opts={opts} />}
      />
      {!synced && !total ? (
        <Loading />
      ) : (
        <TaskLayout
          viewKey="today"
          opts={opts}
          tasks={tasks}
          defaultGroups={listGroups}
          listMode="day"
          defaultColumns={columns}
          boardReorder="day"
          rowOptions={{ showProject: true }}
          addDefaults={{ dueDate: key }}
          completed={{
            match: (t) =>
              !!t.completedAt && formatDate(instantToLocal(new Date(t.completedAt), tz).date) === key,
          }}
        />
      )}
      {synced && total === 0 && opts.layout === 'list' && (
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
    'separator',
    {
      label: 'Pick a date…',
      icon: 'calendar',
      onSelect: () =>
        requestAnimationFrame(
          () => m.anchor instanceof HTMLElement && openTaskPopover('schedule', m.anchor, ids),
        ),
    },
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

const MAX_DAYS = 730;

export function UpcomingView({ date }: { date: string | null }) {
  const { state, synced } = useData();
  const now = useNow();
  const opts = useViewOptions('upcoming', 'upcoming');
  const today = todayDate(state.settings, now);
  const start = (date && parseDueDate(date)?.local.date) || today;
  const startDate = compareDates(start, today) < 0 ? today : start;
  const startKey = formatDate(startDate);
  const isTodayStart = startKey === formatDate(today);
  const [days, setDays] = useState(14);
  useEffect(() => setDays(14), [startKey]);
  const v = upcomingView(state, now, { from: startKey, days });
  useTitle('Upcoming');
  const go = (d: string | null) => navigate({ name: 'upcoming', date: d }, { replace: true });
  const more = () => setDays((d) => Math.min(MAX_DAYS, d + 14));

  const groups = useMemo(() => {
    const out: TaskGroup[] = [];
    if (v.overdue.length && isTodayStart)
      out.push({
        key: 'overdue',
        title: (
          <span className="group-title-row">
            Overdue <RescheduleButton ids={v.overdue.map((t) => t.id)} />
          </span>
        ),
        tasks: flatNodes(v.overdue),
        drop: null,
      });
    for (const d of v.days) {
      out.push({
        key: d.date,
        title: dayHeading(parseDueDate(d.date)!.local.date, today, state.settings.dateFormat),
        // Future occurrences of recurring tasks show as their own rows (same task, another day).
        tasks: d.items.map((i) => ({
          task: i.task,
          children: [],
          occurrence: i.isOccurrence ? i.date : undefined,
        })),
        addDefaults: { dueDate: d.date },
        drop: { kind: 'date', date: d.date },
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, isTodayStart, state.settings.dateFormat, today.d]);

  const columns: Bucket[] = useMemo(
    () => [
      ...(v.overdue.length && isTodayStart
        ? [{ key: 'overdue', title: 'Overdue', tasks: v.overdue, drop: null }]
        : []),
      ...v.days.map((d) => ({
        key: d.date,
        title: dayHeading(parseDueDate(d.date)!.local.date, today, state.settings.dateFormat),
        tasks: d.items.filter((i) => !i.isOccurrence).map((i) => i.task),
        drop: { kind: 'date' as const, date: d.date },
        add: { dueDate: d.date },
      })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [v, isTodayStart, state.settings.dateFormat, today.d],
  );

  const all = activeTasks(state);
  const dated = useMemo(
    () => [
      ...(isTodayStart ? v.overdue : []),
      ...v.days.flatMap((d) => d.items.filter((i) => !i.isOccurrence).map((i) => i.task)),
    ],
    [v, isTodayStart],
  );

  // Load more days as the end of the list scrolls into view.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinel;
    if (!el || opts.layout !== 'list') return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && more(), {
      rootMargin: '400px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [sentinel, opts.layout, days]);

  const footer =
    days < MAX_DAYS ? (
      <div ref={setSentinel}>
        <button type="button" className="btn load-more" onClick={more}>
          Show more days
        </button>
      </div>
    ) : null;

  return (
    <>
      <ViewHeader
        title="Upcoming"
        subtitle={`${monthShort(startDate.m)} ${startDate.y}`}
        actions={
          <>
            {opts.layout !== 'calendar' && (
              <div className="week-nav">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Previous week"
                  disabled={isTodayStart}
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
            )}
            <DisplayMenu viewKey="upcoming" kind="upcoming" opts={opts} />
          </>
        }
      />
      {opts.layout === 'list' && (
        <WeekStrip
          start={startDate}
          today={today}
          startDay={state.settings.startDay}
          onPick={(d) => {
            const target = parseDueDate(d)!.local.date;
            const need = dayNumber(target) - dayNumber(startDate) + 1;
            if (need > days) setDays(Math.min(MAX_DAYS, need + 7));
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                document
                  .querySelector(`#main [data-group-key="${d}"]`)
                  ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
              ),
            );
          }}
        />
      )}
      {!synced && !all.length ? (
        <Loading />
      ) : (
        <TaskLayout
          viewKey="upcoming"
          opts={opts}
          tasks={opts.layout === 'calendar' ? all : dated}
          defaultGroups={groups}
          listMode="day"
          defaultColumns={columns}
          boardReorder="day"
          rowOptions={{ showProject: true, hideDate: opts.layout === 'list' }}
          completed={{ match: () => false }}
          footer={opts.layout === 'calendar' ? null : footer}
        />
      )}
    </>
  );
}

function WeekStrip({
  start,
  today,
  startDay,
  onPick,
}: {
  start: CivilDate;
  today: CivilDate;
  startDay: number;
  onPick: (d: string) => void;
}) {
  const first = addDays(start, -((isoWeekday(start) - startDay + 7) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  return (
    <div className="week-strip" role="list" aria-label="Week">
      {days.map((d) => {
        const key = formatDate(d);
        const isToday = key === formatDate(today);
        const past = compareDates(d, today) < 0;
        return (
          <button
            key={key}
            type="button"
            role="listitem"
            disabled={past}
            className={`week-day ${isToday ? 'today' : ''} ${key === formatDate(start) ? 'current' : ''}`}
            onClick={() => onPick(key)}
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
  const viewKey = inbox ? 'inbox' : `project:${id}`;
  const stored = useViewOptions(viewKey, 'project');
  const opts = useMemo(
    () => (project ? { ...stored, layout: project.viewStyle } : stored),
    [stored, project],
  );
  const [showArchived, setShowArchived] = useState(false);
  useTitle(inbox ? 'Inbox' : (project?.name ?? 'Project'));

  // A link to a section (#section-<id>) scrolls to it.
  useEffect(() => {
    const hash = location.hash.slice(1);
    if (hash.startsWith('section-'))
      requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }));
  }, [id]);

  const all = activeTasks(state);
  const tasks = useMemo(() => (id ? all.filter((t) => t.projectId === id).sort(byOrder) : []), [all, id]);
  const sections = useMemo(() => (v ? v.groups.flatMap((g) => (g.section ? [g.section] : [])) : []), [v]);
  const archivedSections = useMemo(
    () =>
      Object.values(state.sections)
        .filter((x) => x.projectId === id && x.isArchived)
        .sort(byOrder),
    [state.sections, id],
  );

  if (!project || !v) {
    if (!synced) return <Loading />;
    return <NotFound what="project" />;
  }
  const groups: TaskGroup[] = v.groups.map((g) => ({
    key: g.section?.id ?? 'none',
    section: g.section,
    tasks: g.tasks,
    addDefaults: { projectId: project.id, sectionId: g.section?.id ?? null },
    drop: { kind: 'section', projectId: project.id, sectionId: g.section?.id ?? null },
  }));
  const columns = sectionBuckets(project.id, tasks, sections);
  const total = tasks.length;
  return (
    <>
      <ViewHeader
        title={inbox ? 'Inbox' : project.name}
        icon={inbox ? undefined : <ProjectMark project={project} large />}
        actions={
          <>
            <DisplayMenu
              viewKey={viewKey}
              kind="project"
              opts={opts}
              onLayout={(viewStyle) =>
                viewStyle !== project.viewStyle &&
                run(
                  { type: 'project_update', args: { id: project.id, viewStyle } },
                  { toast: false, undo: false },
                )
              }
            />
            <button type="button" className="icon-btn" aria-label="Project actions" onClick={menu.toggle}>
              <Icon name="dots" />
            </button>
            {menu.anchor && (
              <Menu
                anchor={menu.anchor}
                onClose={menu.close}
                label="Project actions"
                placement="bottom-end"
                items={[
                  {
                    label: 'Add section',
                    icon: 'section',
                    onSelect: async () => {
                      const name = await promptDialog({
                        title: 'Add section',
                        label: 'Section name',
                        confirmLabel: 'Add',
                      });
                      if (name && !sectionLimitReached(project.id))
                        run({ type: 'section_add', args: { projectId: project.id, name } });
                    },
                  },
                  { label: 'Print', icon: 'print', hint: 'Ctrl+P', onSelect: () => window.print() },
                  'separator',
                  ...projectMenuItems(project, { onCurrent: true }),
                ]}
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
      <TaskLayout
        viewKey={viewKey}
        opts={opts}
        tasks={tasks}
        defaultGroups={groups}
        listMode="project"
        defaultColumns={columns}
        boardReorder="project"
        addDefaults={{ projectId: project.id }}
        project={project}
        sections={sections}
        completed={{ projectId: project.id, match: () => true }}
      />
      {archivedSections.length > 0 && opts.layout === 'list' && (
        <section className="archived-sections">
          <button type="button" className="link small" onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? 'Hide archived sections' : `Show archived sections (${archivedSections.length})`}
          </button>
          {showArchived && (
            <ul className="fl-list">
              {archivedSections.map((sec) => (
                <li key={sec.id} className="fl-item">
                  <Icon name="archive" />
                  <span className="nav-label">{sec.name}</span>
                  <button
                    type="button"
                    className="link small"
                    onClick={() => run({ type: 'section_unarchive', args: { id: sec.id } })}
                  >
                    Unarchive
                  </button>
                  <button
                    type="button"
                    className="link small danger"
                    onClick={async () => {
                      const ok = await confirmDialog({
                        title: 'Delete section?',
                        body: (
                          <>
                            <strong>{sec.name}</strong> will be deleted with its (completed) tasks.
                          </>
                        ),
                        confirmLabel: 'Delete',
                        danger: true,
                      });
                      if (ok) run({ type: 'section_delete', args: { id: sec.id } });
                    }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {total === 0 && sections.length === 0 && opts.layout === 'list' && (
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
  const viewKey = `label:${label.toLowerCase()}`;
  const opts = useViewOptions(viewKey, 'label');
  useTitle(label);
  const name = meta?.name ?? label;
  const groups = useMemo(
    () => [{ key: 'all', tasks: taskTree(tasks), addDefaults: { label: name } }],
    [tasks, name],
  );
  return (
    <>
      <ViewHeader
        title={name}
        icon={<Icon name="label" size={22} style={{ color: colorHex(meta?.color) }} />}
        subtitle={tasks.length ? plural(tasks.length, 'task') : undefined}
        actions={
          <>
            <DisplayMenu viewKey={viewKey} kind="label" opts={opts} />
            <button
              type="button"
              className="icon-btn"
              aria-label="Edit label"
              title={meta ? 'Edit label' : 'Set up label'}
              onClick={() => openLabelEditor(meta, meta ? undefined : name)}
            >
              <Icon name="edit" />
            </button>
          </>
        }
      />
      <TaskLayout
        viewKey={viewKey}
        opts={opts}
        tasks={tasks}
        defaultGroups={groups}
        listMode="static"
        rowOptions={{ showProject: true }}
        addDefaults={{ label: name }}
        completed={{ match: (t) => t.labels.some((l) => l.toLowerCase() === label.toLowerCase()) }}
      />
      {tasks.length === 0 && opts.layout === 'list' && (
        <EmptyState art="label" title="No tasks with this label" />
      )}
    </>
  );
}

export function FilterView({ id }: { id: Id }) {
  const { state, synced } = useData();
  const now = useNow();
  const filter = state.filters[id];
  const viewKey = `filter:${id}`;
  const opts = useViewOptions(viewKey, 'filter');
  useTitle(filter?.name ?? 'Filter');
  const v = filter ? filterView(state, filter.query, now) : null;
  const groups = useMemo(
    () =>
      v?.ok
        ? v.groups.map((g, i) => ({
            key: String(i),
            title: v.groups.length > 1 ? g.query : undefined,
            tasks: flatNodes(g.tasks),
          }))
        : [],
    [v],
  );
  const tasks = useMemo(() => {
    if (!v?.ok) return [];
    const seen = new Set<Id>();
    return v.groups.flatMap((g) => g.tasks).filter((t) => !seen.has(t.id) && !!seen.add(t.id));
  }, [v]);
  const matchCompleted = useMemo(() => {
    if (!filter) return () => false;
    try {
      const compiled = compileFilter(filter.query, dateContext(state.settings, now));
      const lookup = {
        projects: new Map(
          Object.values(state.projects).map((p) => [p.id, { name: p.name, parentId: p.parentId }]),
        ),
        sections: new Map(Object.values(state.sections).map((x) => [x.id, { name: x.name }])),
      };
      return (t: Task) => runFilter(compiled, [t], lookup).some((g) => g.tasks.length > 0);
    } catch {
      return () => false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter?.query, state.projects, state.sections, state.settings]);

  if (!filter || !v) return synced ? <NotFound what="filter" /> : <Loading />;
  return (
    <>
      <ViewHeader
        title={filter.name}
        icon={<Icon name="filter" size={22} style={{ color: colorHex(filter.color) }} />}
        subtitle={<code className="query">{filter.query}</code>}
        actions={
          <>
            <DisplayMenu viewKey={viewKey} kind="filter" opts={opts} />
            <button
              type="button"
              className="icon-btn"
              aria-label="Edit filter"
              title="Edit filter"
              onClick={() => openFilterEditor(filter)}
            >
              <Icon name="edit" />
            </button>
          </>
        }
      />
      {!v.ok ? (
        <p className="banner" role="alert">
          This filter has a problem: {v.error.message}
        </p>
      ) : (
        <>
          <TaskLayout
            viewKey={viewKey}
            opts={opts}
            tasks={tasks}
            defaultGroups={groups}
            listMode="static"
            rowOptions={{ showProject: true }}
            completed={{ match: matchCompleted }}
          />
          {tasks.length === 0 && opts.layout === 'list' && (
            <EmptyState art="search" title="No tasks match this filter" />
          )}
        </>
      )}
    </>
  );
}

export { FiltersLabelsView } from './FiltersLabels.js';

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

interface DateRange {
  from: string;
  to: string;
}

/** since/until as instants: from the start of `from` to the end of `to`, in this browser's zone. */
function rangeParams(qs: URLSearchParams, r: DateRange) {
  if (r.from) qs.set('since', new Date(`${r.from}T00:00:00`).toISOString());
  if (r.to) {
    const d = new Date(`${r.to}T00:00:00`);
    d.setDate(d.getDate() + 1);
    qs.set('until', d.toISOString());
  }
}

function RangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  return (
    <span className="range-pick">
      <input
        type="date"
        aria-label="From date"
        value={value.from}
        max={value.to || undefined}
        onChange={(e) => onChange({ ...value, from: e.target.value })}
      />
      <span aria-hidden="true">–</span>
      <input
        type="date"
        aria-label="To date"
        value={value.to}
        min={value.from || undefined}
        onChange={(e) => onChange({ ...value, to: e.target.value })}
      />
      {(value.from || value.to) && (
        <button
          type="button"
          className="icon-btn"
          aria-label="Clear dates"
          onClick={() => onChange({ from: '', to: '' })}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </span>
  );
}

export function CompletedView() {
  const { state, lastSyncAt } = useData();
  const now = useNow();
  const [projectId, setProjectId] = useState('');
  const [range, setRange] = useState<DateRange>({ from: '', to: '' });
  useTitle('Completed');
  const qs = new URLSearchParams({ limit: '50' });
  if (projectId) qs.set('projectId', projectId);
  rangeParams(qs, range);
  const { rows, loading, error, more, reload } = usePaged<CompletedRow>(`/tasks/completed?${qs}`, [
    projectId,
    range.from,
    range.to,
  ]);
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
            <RangePicker value={range} onChange={setRange} />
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
  const [range, setRange] = useState<DateRange>({ from: '', to: '' });
  useTitle('Activity');
  const qs = new URLSearchParams({ limit: '50' });
  if (eventType) qs.set('eventType', eventType);
  if (objectType) qs.set('objectType', objectType);
  rangeParams(qs, range);
  const { rows, loading, error, more } = usePaged<ActivityRow>(`/activity?${qs}`, [
    eventType,
    objectType,
    range.from,
    range.to,
  ]);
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
            <RangePicker value={range} onChange={setRange} />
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
