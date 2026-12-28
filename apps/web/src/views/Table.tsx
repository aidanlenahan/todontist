/**
 * Table layout: one row per task (sub-tasks indented under their parent), columns for the fields.
 * Header clicks sort (within each group); cells open the matching picker.
 */
import { useMemo, useState, type MouseEvent } from 'react';
import { isUncompletable, type Task } from '@todontist/core';
import { completeTasks } from '../actions.js';
import { useData, useNow } from '../data.js';
import { colorHex, deadlineChip, dueChip, durationLabel } from '../format.js';
import { plainText } from '../markdown.js';
import { openTask } from '../router.js';
import {
  focusTask,
  getSelection,
  rangeSelect,
  targetIds,
  toggleSelect,
  useTaskSelection,
} from '../selection.js';
import { Icon } from '../ui/icons.js';
import type { ListNode, TaskGroup } from '../tasks/TaskList.js';
import { menuTargets, openTaskPopover, type TaskPopoverKind } from '../tasks/TaskMenu.js';
import { TaskCheckbox, TaskContent, type RowOptions } from '../tasks/TaskRow.js';
import { comparator, sortTree } from './arrange.js';

type Col = 'task' | 'project' | 'section' | 'date' | 'deadline' | 'priority' | 'labels' | 'duration';
const COLS: { id: Col; label: string }[] = [
  { id: 'task', label: 'Task' },
  { id: 'project', label: 'Project' },
  { id: 'section', label: 'Section' },
  { id: 'date', label: 'Date' },
  { id: 'deadline', label: 'Deadline' },
  { id: 'priority', label: 'Priority' },
  { id: 'labels', label: 'Labels' },
  { id: 'duration', label: 'Duration' },
];

interface Row {
  node: ListNode;
  depth: number;
}

export function TableLayout({ groups }: { groups: TaskGroup[]; rowOptions: RowOptions }) {
  const { state } = useData();
  const [sort, setSort] = useState<{ col: Col; dir: 'asc' | 'desc' } | null>(null);
  const tz = state.settings.timezone;

  const cmp = useMemo(() => {
    if (!sort) return null;
    const sign = sort.dir === 'asc' ? 1 : -1;
    const text = (f: (t: Task) => string) => (a: Task, b: Task) =>
      sign * f(a).localeCompare(f(b), undefined, { sensitivity: 'base', numeric: true });
    switch (sort.col) {
      case 'task':
        return comparator('name', sort.dir, tz);
      case 'date':
        return comparator('date', sort.dir, tz);
      case 'deadline':
        return comparator('deadline', sort.dir, tz);
      case 'priority':
        return comparator('priority', sort.dir, tz);
      case 'project':
        return text((t) => state.projects[t.projectId]?.name ?? '');
      case 'section':
        return text((t) => (t.sectionId ? (state.sections[t.sectionId]?.name ?? '') : ''));
      case 'labels':
        return text((t) => t.labels.join(','));
      case 'duration': {
        const mins = (t: Task) =>
          t.duration ? t.duration.amount * (t.duration.unit === 'day' ? 1440 : 1) : -1;
        return (a: Task, b: Task) => sign * (mins(a) - mins(b));
      }
    }
  }, [sort, tz, state.projects, state.sections]);

  const rowsOf = (nodes: ListNode[]): Row[] => {
    const out: Row[] = [];
    const walk = (list: ListNode[], depth: number) => {
      for (const n of cmp ? sortTree(list, cmp) : list) {
        out.push({ node: n, depth });
        if (!n.task.isCollapsed) walk(n.children, depth + 1);
      }
    };
    walk(nodes, 0);
    return out;
  };

  const header = (c: (typeof COLS)[number]) => {
    const on = sort?.col === c.id;
    return (
      <th key={c.id} scope="col" aria-sort={on ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button
          type="button"
          className="th-sort"
          onClick={() =>
            setSort(!on ? { col: c.id, dir: 'asc' } : sort!.dir === 'asc' ? { col: c.id, dir: 'desc' } : null)
          }
        >
          {c.label}
          {on && <Icon name={sort!.dir === 'asc' ? 'up' : 'down'} size={13} />}
        </button>
      </th>
    );
  };

  const visible = groups.filter((g) => g.tasks.length);
  if (!visible.length) return null;
  return (
    <div className="table-wrap">
      <table className="task-table">
        <thead>
          <tr>{COLS.map(header)}</tr>
        </thead>
        {visible.map((g) => (
          <tbody key={g.key}>
            {(g.title || g.section) && (
              <tr className="table-group">
                <th colSpan={COLS.length} scope="rowgroup">
                  {g.section?.name ?? g.title}
                </th>
              </tr>
            )}
            {rowsOf(g.tasks).map((r) => (
              <TableRow
                key={r.node.occurrence ? `${r.node.task.id}@${r.node.occurrence}` : r.node.task.id}
                row={r}
              />
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function TableRow({ row }: { row: Row }) {
  const { state: s } = useData();
  const now = useNow();
  const t = row.node.task;
  const sel = useTaskSelection(t.id);
  const occ = !!row.node.occurrence;
  const project = s.projects[t.projectId];
  const section = t.sectionId ? s.sections[t.sectionId] : null;
  const due = dueChip(t.due, s.settings, now);
  const deadline = deadlineChip(t.deadline, s.settings, now);
  const pop = (kind: TaskPopoverKind) => (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (!occ) openTaskPopover(kind, e.currentTarget, menuTargets(t.id));
  };
  const onClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button')) return;
    if (e.metaKey || e.ctrlKey) return toggleSelect(t.id);
    if (e.shiftKey) return rangeSelect(t.id);
    if (getSelection().selected.size) return toggleSelect(t.id);
    focusTask(t.id);
    openTask(t.id);
  };
  return (
    <tr
      className={`task-row table-row ${sel.focused && !occ ? 'focused' : ''} ${sel.selected ? 'selected' : ''} ${occ ? 'occurrence' : ''}`}
      data-task-id={occ ? undefined : t.id}
      onClick={onClick}
      onContextMenu={(e) => {
        if (occ) return;
        e.preventDefault();
        focusTask(t.id);
        openTaskPopover('menu', { x: e.clientX, y: e.clientY }, menuTargets(t.id));
      }}
    >
      <td className="td-task">
        <div className="td-task-inner" style={{ paddingLeft: row.depth * 20 }}>
          <TaskCheckbox
            task={t}
            onComplete={(forever) =>
              !isUncompletable(t.content) && completeTasks(targetIds(t.id), { forever })
            }
          />
          <div
            className="task-main"
            tabIndex={occ ? -1 : 0}
            aria-label={plainText(t.content)}
            onFocus={() => !occ && getSelection().focused !== t.id && focusTask(t.id)}
          >
            <TaskContent task={t} />
          </div>
        </div>
      </td>
      <td>
        <button type="button" className="cell-btn" onClick={pop('move')}>
          {project && (
            <>
              {project.isInbox ? (
                <Icon name="inbox" size={13} />
              ) : (
                <span className="dot" style={{ background: colorHex(project.color) }} />
              )}
              {project.isInbox ? 'Inbox' : project.name}
            </>
          )}
        </button>
      </td>
      <td>
        <button type="button" className="cell-btn" onClick={pop('move')}>
          {section?.name ?? <span className="muted">—</span>}
        </button>
      </td>
      <td>
        <button
          type="button"
          className={`cell-btn ${due ? `tone-${due.tone}` : ''}`}
          title={due?.title}
          onClick={pop('schedule')}
        >
          {occ ? row.node.occurrence : (due?.label ?? <span className="muted">—</span>)}
          {due?.recurring && <Icon name="repeat" size={12} />}
        </button>
      </td>
      <td>
        <button
          type="button"
          className={`cell-btn ${deadline ? `tone-${deadline.tone}` : ''}`}
          title={deadline?.title}
          onClick={pop('deadline')}
        >
          {deadline?.label ?? <span className="muted">—</span>}
        </button>
      </td>
      <td>
        <button type="button" className={`cell-btn prio-text-${t.priority}`} onClick={pop('priority')}>
          <Icon name="flag" size={13} />P{t.priority}
        </button>
      </td>
      <td>
        <button type="button" className="cell-btn" onClick={pop('labels')}>
          {t.labels.length ? t.labels.join(', ') : <span className="muted">—</span>}
        </button>
      </td>
      <td className="muted">{durationLabel(t.duration) ?? '—'}</td>
    </tr>
  );
}
