/**
 * Renders a view's tasks in the layout its Display options ask for (list, board, calendar, table),
 * applying grouping and sorting. Views hand over their tasks plus their own default grouping.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { Id, Project, Section, Task } from '@todontist/core';
import { projectTree, sortedLabels, taskTree, type TaskNode } from '@todontist/client';
import { uncompleteTasks } from '../actions.js';
import { apiFetch } from '../api.js';
import { useData, useNow } from '../data.js';
import { todayDate } from '../format.js';
import { plainText } from '../markdown.js';
import { openTask } from '../router.js';
import { Icon } from '../ui/icons.js';
import type { QuickAddDefaults } from '../ui-state.js';
import { TaskList, type ListMode, type ListNode, type TaskGroup } from '../tasks/TaskList.js';
import { ProjectCrumb, TaskContent, type RowOptions } from '../tasks/TaskRow.js';
import { comparator, groupTasks, sortTree, type ArrangeCtx, type Bucket } from './arrange.js';
import { Board, type BoardReorder } from './Board.js';
import type { ViewOpts } from './options.js';

const CalendarLayout = lazy(() => import('./Calendar.js').then((m) => ({ default: m.CalendarLayout })));
const TableLayout = lazy(() => import('./Table.js').then((m) => ({ default: m.TableLayout })));

export function useArrangeCtx(): ArrangeCtx {
  const { state } = useData();
  const now = useNow();
  const today = todayDate(state.settings, now);
  const tree = projectTree(state);
  return useMemo(() => {
    const order: Id[] = tree.inbox ? [tree.inbox.id] : [];
    const walk = (nodes: typeof tree.roots) =>
      nodes.forEach((n) => {
        order.push(n.project.id);
        walk(n.children);
      });
    walk(tree.roots);
    return {
      timezone: state.settings.timezone,
      dateFormat: state.settings.dateFormat,
      today,
      projects: state.projects,
      projectOrder: order,
      labels: sortedLabels(state.labels),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, state.settings, state.projects, state.labels, today.y, today.m, today.d]);
}

const toNodes = (nodes: TaskNode[]): ListNode[] => nodes;

/** Buckets → list groups, with sub-tasks nested where their parent is in the same group. */
export function bucketsToGroups(
  buckets: Bucket[],
  cmp: (a: Task, b: Task) => number,
  base: QuickAddDefaults | undefined,
): TaskGroup[] {
  return buckets.map((b) => ({
    key: b.key,
    title: b.title || undefined,
    tasks: sortTree(toNodes(taskTree(b.tasks)), cmp),
    drop: b.drop,
    addDefaults: base || b.add ? { ...base, ...b.add } : undefined,
  }));
}

export interface LayoutProps {
  viewKey: string;
  opts: ViewOpts;
  /** Every task the view shows (active, flat, sub-tasks included). */
  tasks: Task[];
  /** List groups for the view's own ("default") grouping. */
  defaultGroups: TaskGroup[];
  /** Reorder behaviour of the default list (manual order in projects, day order in Today). */
  listMode: ListMode;
  /** Board columns for the default grouping (sections, days); defaults to the list groups. */
  defaultColumns?: Bucket[];
  boardReorder?: BoardReorder;
  rowOptions?: RowOptions;
  /** Where new tasks go when nothing more specific applies (project, label…). */
  addDefaults?: QuickAddDefaults;
  /** Board: section columns can be dragged, collapsed and added (project views). */
  project?: Project;
  sections?: Section[];
  /** Completed tasks to show with "Show completed": which ones belong to this view. */
  completed?: { projectId?: Id; match: (t: Task) => boolean };
  /** Lists: hide groups without tasks (non-default groupings always do). */
  emptyGroupsHidden?: boolean;
  /** Upcoming: load more days at the bottom. */
  footer?: React.ReactNode;
}

export function TaskLayout(p: LayoutProps) {
  const ctx = useArrangeCtx();
  const { opts } = p;
  const cmp = useMemo(
    () => comparator(opts.sortBy, opts.sortDir, ctx.timezone),
    [opts.sortBy, opts.sortDir, ctx.timezone],
  );
  const manual = opts.sortBy === 'manual';
  const isDefault = opts.groupBy === 'default';

  const groups: TaskGroup[] = useMemo(() => {
    if (isDefault)
      return manual ? p.defaultGroups : p.defaultGroups.map((g) => ({ ...g, tasks: sortTree(g.tasks, cmp) }));
    return bucketsToGroups(groupTasks(p.tasks, opts.groupBy, ctx), cmp, p.addDefaults);
  }, [isDefault, manual, p.defaultGroups, p.tasks, opts.groupBy, ctx, cmp, p.addDefaults]);

  const completed = useCompleted(opts.showCompleted && opts.layout !== 'calendar', p.completed);

  if (opts.layout === 'board') {
    const columns: Bucket[] =
      isDefault && p.defaultColumns
        ? p.defaultColumns.map((c) => ({ ...c, tasks: manual ? c.tasks : sortFlat(c.tasks, cmp) }))
        : groups.map((g) => ({
            key: g.key,
            title: typeof g.title === 'string' ? g.title : g.section?.name || '',
            tasks: g.tasks.map((n) => n.task),
            drop: g.drop ?? null,
            add: g.addDefaults,
          }));
    return (
      <>
        <Board
          boardId={`board:${p.viewKey}`}
          columns={columns}
          reorder={isDefault && manual ? (p.boardReorder ?? 'none') : 'none'}
          rowOptions={p.rowOptions ?? {}}
          project={isDefault ? p.project : undefined}
          sections={isDefault ? p.sections : undefined}
          addDefaults={p.addDefaults}
          completed={completed}
        />
        {p.footer}
      </>
    );
  }

  if (opts.layout === 'calendar')
    return (
      <Suspense fallback={null}>
        <CalendarLayout viewKey={p.viewKey} opts={opts} tasks={p.tasks} addDefaults={p.addDefaults} />
      </Suspense>
    );

  if (opts.layout === 'table')
    return (
      <>
        <Suspense fallback={null}>
          <TableLayout groups={groups} rowOptions={p.rowOptions ?? {}} />
        </Suspense>
        <CompletedList tasks={completed} />
        {p.footer}
      </>
    );

  const mode: ListMode = isDefault && manual ? p.listMode : 'static';
  return (
    <>
      <TaskList
        listId={p.viewKey}
        mode={mode}
        groups={groups}
        options={p.rowOptions}
        emptyGroupsHidden={!isDefault || p.emptyGroupsHidden}
      />
      <CompletedList tasks={completed} />
      {p.footer}
    </>
  );
}

const sortFlat = (tasks: Task[], cmp: (a: Task, b: Task) => number) =>
  tasks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => cmp(a.t, b.t) || a.i - b.i)
    .map((x) => x.t);

// ── Completed tasks ─────────────────────────────────────────────────────────

/** Completed tasks for "Show completed" (fetched; they aren't part of the synced state). */
function useCompleted(enabled: boolean, spec: LayoutProps['completed']): Task[] {
  const { lastSyncAt } = useData();
  const [rows, setRows] = useState<Task[]>([]);
  const projectId = spec?.projectId;
  useEffect(() => {
    if (!enabled || !spec) return setRows([]);
    let live = true;
    const qs = new URLSearchParams({ limit: '200' });
    if (projectId) qs.set('projectId', projectId);
    apiFetch<{ results: Task[] }>(`/tasks/completed/objects?${qs}`)
      .then((r) => live && setRows(r.results))
      .catch(() => live && setRows([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, projectId, lastSyncAt]);
  const match = spec?.match;
  return useMemo(() => (match ? rows.filter((t) => t.checked && match(t)) : []), [rows, match]);
}

export function CompletedList({ tasks }: { tasks: Task[] }) {
  if (!tasks.length) return null;
  return (
    <section className="task-group completed-group">
      <header className="group-head">
        <h2>Completed</h2>
        <span className="group-count">{tasks.length}</span>
      </header>
      <ul className="tasks">
        {tasks.map((t) => (
          <CompletedRow key={t.id} task={t} />
        ))}
      </ul>
    </section>
  );
}

export function CompletedRow({ task: t }: { task: Task }) {
  const { state } = useData();
  return (
    <li className="task-li">
      <div className="task-row completed-row">
        <span className="tree-toggle-space" />
        <button
          type="button"
          role="checkbox"
          aria-checked="true"
          aria-label={`Reopen ${plainText(t.content)}`}
          className={`task-check prio-${t.priority} checked`}
          onClick={() => uncompleteTasks([t.id])}
        >
          <Icon name="check" size={12} />
        </button>
        <button type="button" className="task-main plain" onClick={() => state.tasks[t.id] && openTask(t.id)}>
          <TaskContent task={t} />
          {state.projects[t.projectId] && (
            <div className="task-meta">
              <ProjectCrumb task={t} />
            </div>
          )}
        </button>
      </div>
    </li>
  );
}
