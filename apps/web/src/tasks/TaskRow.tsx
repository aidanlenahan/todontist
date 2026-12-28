/** One task in a list: checkbox, content, chips. */
import { isUncompletable, type Task } from '@todontist/core';
import type { Settings } from '@todontist/sync';
import { completeTasks } from '../actions.js';
import { useDataSelector } from '../data.js';
import { dueLocal } from '@todontist/client';
import { colorHex, deadlineChip, dueChip, durationLabel, formatTimeOfDay } from '../format.js';
import { renderInline, plainText } from '../markdown.js';
import { Link, openTask } from '../router.js';
import { Icon } from '../ui/icons.js';

export interface RowOptions {
  /** Show the project (and section) the task lives in — for cross-project views. */
  showProject?: boolean;
  /** Hide the date chip (e.g. inside a day group). */
  hideDate?: boolean;
}

export function TaskCheckbox({ task, onComplete }: { task: Task; onComplete?: (forever: boolean) => void }) {
  if (isUncompletable(task.content)) return <span className="check-space" aria-hidden="true" />;
  const label = `${task.checked ? 'Reopen' : 'Complete'} ${plainText(task.content)}`;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={task.checked}
      aria-label={label}
      title={task.due?.isRecurring ? 'Complete (Shift-click: complete forever)' : 'Complete'}
      className={`task-check prio-${task.priority} ${task.checked ? 'checked' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        if (onComplete) onComplete(e.shiftKey);
        else completeTasks([task.id], { forever: e.shiftKey });
      }}
    >
      <Icon name="check" size={12} />
    </button>
  );
}

export function TaskChips({
  task,
  settings,
  now,
  opts,
  counts,
}: {
  task: Task;
  settings: Settings;
  now: Date;
  opts: RowOptions;
  counts: { comments: number; /** "done/all" */ subtasks: string | null };
}) {
  let due = dueChip(task.due, settings, now);
  if (opts.hideDate && due) {
    // Inside a day group only the time (if any) is worth showing.
    const time = dueLocal(task.due, settings.timezone)?.time;
    due = time ? { ...due, label: formatTimeOfDay(time, settings.timeFormat), tone: 'later' } : null;
  }
  const deadline = deadlineChip(task.deadline, settings, now);
  const duration = durationLabel(task.duration);
  const chips = [];
  if (counts.subtasks) {
    chips.push(
      <span key="sub" className="chip chip-muted" title="Sub-tasks completed">
        <Icon name="subtasks" size={13} />
        {counts.subtasks}
      </span>,
    );
  }
  if (due) {
    chips.push(
      <span key="due" className={`chip chip-date tone-${due.tone}`} title={due.title}>
        <Icon name={due.recurring ? 'repeat' : 'calendar'} size={13} />
        {due.label}
      </span>,
    );
  } else if (opts.hideDate && task.due?.isRecurring) {
    chips.push(
      <span key="rec" className="chip chip-muted" title={task.due.string}>
        <Icon name="repeat" size={13} />
        Repeats
      </span>,
    );
  }
  if (deadline) {
    chips.push(
      <span key="dl" className={`chip chip-deadline tone-${deadline.tone}`} title={deadline.title}>
        <Icon name="deadline" size={13} />
        {deadline.label}
      </span>,
    );
  }
  if (duration) {
    chips.push(
      <span key="dur" className="chip chip-muted" title="Duration">
        <Icon name="hourglass" size={13} />
        {duration}
      </span>,
    );
  }
  if (counts.comments) {
    chips.push(
      <span key="c" className="chip chip-muted" title="Comments">
        <Icon name="comment" size={13} />
        {counts.comments}
      </span>,
    );
  }
  for (const l of task.labels) {
    chips.push(<LabelChip key={`l:${l}`} name={l} />);
  }
  if (!chips.length) return null;
  return <div className="task-chips">{chips}</div>;
}

function LabelChip({ name }: { name: string }) {
  const color = useDataSelector(
    (d) => Object.values(d.state.labels).find((l) => l.name.toLowerCase() === name.toLowerCase())?.color,
  );
  return (
    <Link
      to={{ name: 'label', label: name }}
      className="chip chip-label"
      style={{ color: colorHex(color) }}
      onClick={(e) => e.stopPropagation()}
    >
      <Icon name="label" size={13} />
      {name}
    </Link>
  );
}

export function ProjectCrumb({ task }: { task: Task }) {
  const p = useDataSelector((d) => d.state.projects[task.projectId]);
  const sec = useDataSelector((d) => (task.sectionId ? d.state.sections[task.sectionId] : null));
  if (!p) return null;
  return (
    <Link
      to={p.isInbox ? { name: 'inbox' } : { name: 'project', id: p.id }}
      className="task-crumb"
      onClick={(e) => e.stopPropagation()}
    >
      {p.isInbox ? 'Inbox' : p.name}
      {sec && <> / {sec.name}</>}
      {p.isInbox ? (
        <Icon name="inbox" size={13} />
      ) : (
        <span className="dot" style={{ background: colorHex(p.color) }} />
      )}
    </Link>
  );
}

/** Content rendered as inline markdown (links clickable without opening the task). */
export function TaskContent({ task }: { task: Task }) {
  const text = isUncompletable(task.content) ? task.content.slice(2) : task.content;
  return (
    <span
      className="task-content"
      dangerouslySetInnerHTML={{ __html: renderInline(text) }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) e.stopPropagation();
      }}
    />
  );
}

export const openTaskDetail = (id: string) => openTask(id);
