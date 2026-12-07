/**
 * Task detail as a centered modal over the current view (route /app/task/:id): name, description,
 * sub-tasks, comments with attachments, activity; and on the side project, date, deadline, duration,
 * priority, labels and reminders. Ctrl+↑/↓ steps through the list underneath.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { byOrder, dueLocal, taskTree } from '@todontist/client';
import { isUncompletable, type Comment, type Id, type Reminder, type Task } from '@todontist/core';
import { completeTasks, moveTasks, run, setLabels, setPriority, uncompleteTasks } from '../actions.js';
import { apiFetch, uploadFile } from '../api.js';
import { useData, useNow } from '../data.js';
import {
  colorHex,
  deadlineChip,
  dueChip,
  durationLabel,
  formatTimeOfDay,
  monthShort,
  plural,
} from '../format.js';
import { plainText, renderBlock } from '../markdown.js';
import { closeTask, navigate, openTask } from '../router.js';
import { confirmDialog, Modal } from '../ui/dialog.js';
import { EmptyState } from '../ui/empty.js';
import { Icon, type IconName } from '../ui/icons.js';
import { useAnchor } from '../ui/popover.js';
import { showToast } from '../ui/toast.js';
import { parseInput } from './add.js';
import { adjacentTask } from './keys.js';
import { LabelPopover, MovePopover, PriorityPopover, SchedulePopover } from './pickers.js';
import { TaskEditor } from './TaskEditor.js';
import { saveEdit, TaskList } from './TaskList.js';
import { openTaskPopover } from './TaskMenu.js';
import { TaskCheckbox, TaskContent } from './TaskRow.js';

export function TaskModal({ id }: { id: string }) {
  const { state, synced } = useData();
  const task = state.tasks[id];
  const prev = adjacentTask(id, -1);
  const next = adjacentTask(id, 1);
  const go = (to: string | null) => to && openTask(to);
  // Opened from a link: closing shows the task's project (the view drawn underneath).
  const project = task ? state.projects[task.projectId] : null;
  const close = () =>
    closeTask(project ? (project.isInbox ? '/app/inbox' : `/app/project/${project.id}`) : '/app');
  return (
    <Modal label={task ? plainText(task.content) : 'Task'} onClose={close} className="task-modal">
      <div
        className="task-modal-inner"
        onKeyDown={(e) => {
          if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
          if (e.key === 'ArrowUp' && prev) {
            e.preventDefault();
            go(prev);
          } else if (e.key === 'ArrowDown' && next) {
            e.preventDefault();
            go(next);
          }
        }}
      >
        <div className="task-modal-head">
          {task ? <Crumb task={task} /> : <span />}
          <button
            type="button"
            className="icon-btn"
            aria-label="Previous task"
            title="Previous (Ctrl+↑)"
            disabled={!prev}
            onClick={() => go(prev)}
          >
            <Icon name="up" />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Next task"
            title="Next (Ctrl+↓)"
            disabled={!next}
            onClick={() => go(next)}
          >
            <Icon name="down" />
          </button>
          {task && (
            <button
              type="button"
              className="icon-btn"
              aria-label="More actions"
              onClick={(e) => openTaskPopover('menu', e.currentTarget, [task.id])}
            >
              <Icon name="dots" />
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        {!task ? (
          synced ? (
            <EmptyState art="search" title="This task doesn’t exist">
              It may have been deleted or completed.
            </EmptyState>
          ) : (
            <p className="muted loading">Loading…</p>
          )
        ) : (
          <Detail key={task.id} task={task} />
        )}
      </div>
    </Modal>
  );
}

function Crumb({ task }: { task: Task }) {
  const { state } = useData();
  const p = state.projects[task.projectId];
  const sec = task.sectionId ? state.sections[task.sectionId] : null;
  const parent = task.parentId ? state.tasks[task.parentId] : null;
  return (
    <div className="detail-crumb">
      {p && (
        <button
          type="button"
          className="link-plain"
          onClick={() => navigate(p.isInbox ? { name: 'inbox' } : { name: 'project', id: p.id })}
        >
          {p.isInbox ? (
            <Icon name="inbox" size={15} />
          ) : (
            <span className="dot" style={{ background: colorHex(p.color) }} />
          )}
          {p.isInbox ? 'Inbox' : p.name}
          {sec && <span className="muted"> / {sec.name}</span>}
        </button>
      )}
      {parent && (
        <button type="button" className="link-plain parent-link" onClick={() => openTask(parent.id)}>
          <Icon name="chevronRight" size={14} />
          {plainText(parent.content)}
        </button>
      )}
    </div>
  );
}

function Detail({ task }: { task: Task }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="task-detail">
      <div className="task-detail-body">
        {editing ? (
          <TaskEditor
            initialText={task.content}
            initialDescription={task.description}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={(r) => {
              saveEdit(task, r);
              setEditing(false);
            }}
          />
        ) : (
          <>
            <div className="detail-title">
              <TaskCheckbox
                task={task}
                onComplete={(forever) => {
                  if (task.checked) uncompleteTasks([task.id]);
                  else completeTasks([task.id], { forever });
                }}
              />
              <h2 className="detail-name" onClick={() => setEditing(true)} title="Click to edit">
                <TaskContent task={task} />
              </h2>
            </div>
            <Description task={task} onEdit={() => setEditing(true)} />
          </>
        )}
        <Subtasks task={task} />
        <Comments task={task} />
        <TaskActivity task={task} />
      </div>
      <aside className="task-detail-side" aria-label="Task fields">
        <Fields task={task} />
      </aside>
    </div>
  );
}

// ── Description ───────────────────────────────────────────────────────────

function Description({ task, onEdit }: { task: Task; onEdit: () => void }) {
  if (!task.description)
    return (
      <button type="button" className="detail-desc-empty" onClick={onEdit}>
        <Icon name="menu" size={16} /> Description
      </button>
    );
  return (
    <div
      className="markdown detail-desc"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('a, input')) onEdit();
      }}
      dangerouslySetInnerHTML={{ __html: renderBlock(task.description) }}
    />
  );
}

// ── Sub-tasks ─────────────────────────────────────────────────────────────

function Subtasks({ task }: { task: Task }) {
  const { state } = useData();
  const [showDone, setShowDone] = useState(false);
  const [done, setDone] = useState<Task[] | null>(null);
  const tree = useMemo(() => {
    const all: Task[] = [];
    const walk = (pid: Id) => {
      for (const t of Object.values(state.tasks)) {
        if (t.parentId === pid && !t.checked) {
          all.push(t);
          walk(t.id);
        }
      }
    };
    walk(task.id);
    return taskTree(all);
  }, [state.tasks, task.id]);
  const counts = useMemo(() => {
    const kids = Object.values(state.tasks).filter((t) => t.parentId === task.id);
    return [kids.filter((k) => k.checked).length, kids.length] as const;
  }, [state.tasks, task.id]);

  const doneCount = counts[0];
  useEffect(() => {
    if (!showDone) return;
    let alive = true;
    apiFetch<{ results: Task[] }>(
      `/tasks/completed/objects?parentId=${encodeURIComponent(task.id)}&limit=100`,
    )
      .then((r) => alive && setDone(r.results))
      .catch(() => alive && setDone([]));
    return () => {
      alive = false;
    };
  }, [showDone, task.id, doneCount]);

  const completed = useMemo(() => {
    const local = Object.values(state.tasks).filter((t) => t.parentId === task.id && t.checked);
    const ids = new Set(local.map((t) => t.id));
    return [...local, ...(done ?? []).filter((t) => !ids.has(t.id) && state.tasks[t.id]?.checked !== false)];
  }, [state.tasks, task.id, done]);

  return (
    <section className="detail-section">
      <header className="detail-section-head">
        <h3>
          Sub-tasks
          {counts[1] > 0 && (
            <span className="muted">
              {' '}
              {counts[0]}/{counts[1]}
            </span>
          )}
        </h3>
        <button type="button" className="link small" onClick={() => setShowDone((v) => !v)}>
          {showDone ? 'Hide completed' : 'Show completed'}
        </button>
      </header>
      <TaskList
        listId={`sub:${task.id}`}
        mode="project"
        rootParentId={task.id}
        groups={[
          {
            key: 'sub',
            tasks: tree,
            addDefaults: { parentId: task.id, projectId: task.projectId },
          },
        ]}
      />
      {showDone && completed.length > 0 && (
        <ul className="done-list">
          {completed.sort(byOrder).map((t) => (
            <li key={t.id} className="done-row">
              <TaskCheckbox task={{ ...t, checked: true }} onComplete={() => uncompleteTasks([t.id])} />
              <span className="done-text">{plainText(t.content)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── Comments ──────────────────────────────────────────────────────────────

function Comments({ task }: { task: Task }) {
  const { state } = useData();
  const comments = useMemo(
    () =>
      Object.values(state.comments)
        .filter((c) => c.taskId === task.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [state.comments, task.id],
  );
  return (
    <section className="detail-section">
      <header className="detail-section-head">
        <h3>Comments{comments.length > 0 && <span className="muted"> {comments.length}</span>}</h3>
      </header>
      <ul className="comments">
        {comments.map((c) => (
          <CommentItem key={c.id} comment={c} />
        ))}
      </ul>
      <CommentComposer taskId={task.id} />
    </section>
  );
}

function CommentItem({ comment }: { comment: Comment }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(comment.content);
  const a = comment.attachment;
  const save = () => {
    if (text.trim() !== comment.content)
      run({ type: 'comment_update', args: { id: comment.id, content: text } }, { toast: false });
    setEditing(false);
  };
  return (
    <li className="comment">
      <div className="comment-head">
        <span className="muted small">
          {new Date(comment.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
        </span>
        <div className="comment-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="Edit comment"
            onClick={() => setEditing(true)}
          >
            <Icon name="edit" size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Delete comment"
            onClick={async () => {
              if (await confirmDialog({ title: 'Delete comment?', confirmLabel: 'Delete', danger: true }))
                run({ type: 'comment_delete', args: { id: comment.id } });
            }}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
      </div>
      {editing ? (
        <div className="comment-edit">
          <textarea
            autoFocus
            value={text}
            rows={3}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={save}>
              Save
            </button>
          </div>
        </div>
      ) : (
        comment.content && (
          <div className="markdown" dangerouslySetInnerHTML={{ __html: renderBlock(comment.content) }} />
        )
      )}
      {a && <AttachmentView a={a} />}
    </li>
  );
}

function AttachmentView({ a }: { a: NonNullable<Comment['attachment']> }) {
  const size =
    a.fileSize > 1e6
      ? `${(a.fileSize / 1e6).toFixed(1)} MB`
      : `${Math.max(1, Math.round(a.fileSize / 1e3))} KB`;
  if (a.fileType.startsWith('image/'))
    return (
      <a href={a.url} target="_blank" rel="noopener noreferrer" className="attachment-image">
        <img src={a.url} alt={a.fileName} loading="lazy" />
      </a>
    );
  return (
    <a href={a.url} target="_blank" rel="noopener noreferrer" className="attachment">
      <Icon name="attach" size={16} />
      <span>{a.fileName}</span>
      <span className="muted small">{size}</span>
    </a>
  );
}

function CommentComposer({ taskId }: { taskId: Id }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const post = () => {
    if (!text.trim()) return;
    run({ type: 'comment_add', args: { taskId, content: text.trim() } }, { toast: false });
    setText('');
  };
  const attach = async (files: FileList | File[] | null) => {
    const list = files ? [...files] : [];
    if (!list.length) return;
    setBusy(true);
    try {
      for (const f of list) {
        const att = await uploadFile(f);
        run(
          {
            type: 'comment_add',
            args: { taskId, content: list.length === 1 ? text.trim() : '', attachment: att },
          },
          { toast: false },
        );
      }
      if (list.length === 1) setText('');
    } catch (e) {
      showToast({ message: `Upload failed: ${(e as Error).message}`, tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
      <textarea
        placeholder="Comment (Markdown supported)"
        aria-label="Add a comment"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            post();
          }
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            void attach(e.clipboardData.files);
          }
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            void attach(e.dataTransfer.files);
          }
        }}
      />
      <div className="composer-foot">
        <input ref={fileRef} type="file" hidden multiple onChange={(e) => void attach(e.target.files)} />
        <button
          type="button"
          className="icon-btn"
          aria-label="Attach a file"
          title="Attach a file"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          <Icon name="attach" size={17} />
        </button>
        {busy && <span className="muted small">Uploading…</span>}
        <button
          type="button"
          className="btn btn-primary small"
          disabled={!text.trim() || busy}
          onClick={post}
        >
          Comment
        </button>
      </div>
    </div>
  );
}

// ── Activity ──────────────────────────────────────────────────────────────

interface Ev {
  id: number;
  eventType: string;
  extraData: Record<string, unknown> | null;
  eventDate: string;
}

function TaskActivity({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<Ev[] | null>(null);
  useEffect(() => {
    if (!open) return;
    apiFetch<{ results: Ev[] }>(`/activity?objectType=task&objectId=${encodeURIComponent(task.id)}&limit=50`)
      .then((r) => setEvents(r.results))
      .catch(() => setEvents([]));
  }, [open, task.id, task.updatedAt]);
  return (
    <section className="detail-section">
      <header className="detail-section-head">
        <button type="button" className="link-plain" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={15} />
          <h3>Activity</h3>
        </button>
      </header>
      {open && (
        <ul className="history">
          {events === null && <li className="muted small">Loading…</li>}
          {events?.length === 0 && <li className="muted small">No activity recorded.</li>}
          {events?.map((ev) => (
            <li key={ev.id} className="history-row">
              <span className={`event-badge ev-${ev.eventType}`}>{ev.eventType}</span>
              <span className="history-main">
                <span className="history-text small">{describeChange(ev)}</span>
                <span className="muted small">
                  {new Date(ev.eventDate).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function describeChange(ev: Ev): string {
  const x = ev.extraData ?? {};
  const changed = Object.keys(x).filter((k) => !k.startsWith('last') && k !== 'content');
  if (ev.eventType === 'updated' && changed.length) return `Changed ${changed.join(', ')}`;
  if (ev.eventType === 'updated' && 'content' in x)
    return `Renamed from “${plainText(String(x.lastContent ?? ''))}”`;
  return typeof x.content === 'string' ? plainText(x.content) : '';
}

// ── Side fields ───────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field-row">
      <span className="field-label">{label}</span>
      {children}
    </div>
  );
}

function FieldButton({
  icon,
  children,
  onClick,
  style,
  empty,
}: {
  icon: IconName;
  children: ReactNode;
  onClick: (e: { currentTarget: HTMLElement }) => void;
  style?: React.CSSProperties;
  empty?: boolean;
}) {
  return (
    <button type="button" className={`field-btn ${empty ? 'empty' : ''}`} onClick={onClick} style={style}>
      <Icon name={icon} size={16} />
      <span>{children}</span>
    </button>
  );
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

function Fields({ task }: { task: Task }) {
  const { state } = useData();
  const now = useNow();
  const project = useAnchor();
  const date = useAnchor();
  const prio = useAnchor();
  const labels = useAnchor();
  const p = state.projects[task.projectId];
  const sec = task.sectionId ? state.sections[task.sectionId] : null;
  const due = dueChip(task.due, state.settings, now);
  const deadline = deadlineChip(task.deadline, state.settings, now);
  const dur = durationLabel(task.duration);
  const time = dueLocal(task.due, state.settings.timezone)?.time;

  return (
    <>
      <Field label="Project">
        <FieldButton
          icon={p?.isInbox ? 'inbox' : 'hash'}
          onClick={project.toggle}
          style={p && !p.isInbox ? { color: colorHex(p.color) } : undefined}
        >
          <span className="field-text">
            {p?.isInbox ? 'Inbox' : p?.name}
            {sec && <span className="muted"> / {sec.name}</span>}
          </span>
        </FieldButton>
        {project.anchor && (
          <MovePopover
            anchor={project.anchor}
            ids={[task.id]}
            onClose={project.close}
            onPick={(dest) => moveTasks([task.id], dest)}
          />
        )}
      </Field>

      <Field label="Date">
        <div className="field-inline">
          <FieldButton
            icon={task.due?.isRecurring ? 'repeat' : 'calendar'}
            onClick={date.toggle}
            empty={!due}
          >
            <span className={due ? `tone-${due.tone}` : ''}>{due ? due.label : 'No date'}</span>
          </FieldButton>
          {task.due && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Remove date"
              onClick={() => run({ type: 'task_update', args: { id: task.id, due: null } })}
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
        {task.due?.isRecurring && <span className="muted small field-note">{task.due.string}</span>}
        {date.anchor && <SchedulePopover anchor={date.anchor} ids={[task.id]} onClose={date.close} />}
      </Field>

      <Field label="Deadline">
        <div className="field-inline">
          <label className={`field-btn ${deadline ? '' : 'empty'}`}>
            <Icon name="deadline" size={16} />
            <span className={deadline ? `tone-${deadline.tone}` : ''}>
              {deadline ? deadline.label : 'No deadline'}
            </span>
            <input
              type="date"
              className="date-overlay"
              aria-label="Deadline"
              value={task.deadline?.date ?? ''}
              onChange={(e) =>
                run(
                  {
                    type: 'task_update',
                    args: { id: task.id, deadline: e.target.value ? { date: e.target.value } : null },
                  },
                  { toast: false },
                )
              }
            />
          </label>
          {task.deadline && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Remove deadline"
              onClick={() => run({ type: 'task_update', args: { id: task.id, deadline: null } })}
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      </Field>

      <Field label="Duration">
        <label className={`field-btn ${dur ? '' : 'empty'}`}>
          <Icon name="hourglass" size={16} />
          <select
            aria-label="Duration"
            value={
              task.duration?.unit === 'minute' ? String(task.duration.amount) : task.duration ? 'day' : ''
            }
            onChange={(e) => {
              const v = e.target.value;
              run(
                {
                  type: 'task_update',
                  args: { id: task.id, duration: v ? { amount: Number(v), unit: 'minute' } : null },
                },
                { toast: false },
              );
            }}
          >
            <option value="">No duration</option>
            {task.duration &&
              task.duration.unit === 'minute' &&
              !DURATIONS.includes(task.duration.amount) && (
                <option value={task.duration.amount}>{dur}</option>
              )}
            {task.duration?.unit === 'day' && <option value="day">{dur}</option>}
            {DURATIONS.map((m) => (
              <option key={m} value={m}>
                {durationLabel({ amount: m, unit: 'minute' })}
              </option>
            ))}
          </select>
        </label>
        {task.duration && !time && (
          <span className="muted small field-note">Add a time to the date to block it out.</span>
        )}
      </Field>

      <Field label="Priority">
        <FieldButton icon="flag" onClick={prio.toggle} style={{ color: `var(--p${task.priority})` }}>
          <span className="field-text-plain">Priority {task.priority}</span>
        </FieldButton>
        {prio.anchor && (
          <PriorityPopover
            anchor={prio.anchor}
            ids={[task.id]}
            current={task.priority}
            onClose={prio.close}
            onPick={(pr) => setPriority([task.id], pr)}
          />
        )}
      </Field>

      <Field label="Labels">
        <div className="field-labels">
          {task.labels.map((l) => {
            const meta = Object.values(state.labels).find((x) => x.name.toLowerCase() === l.toLowerCase());
            return (
              <span key={l} className="label-pill" style={{ color: colorHex(meta?.color) }}>
                <Icon name="label" size={13} />
                {l}
                <button
                  type="button"
                  className="chip-x"
                  aria-label={`Remove ${l}`}
                  onClick={() =>
                    setLabels(
                      task.id,
                      task.labels.filter((x) => x !== l),
                    )
                  }
                >
                  ×
                </button>
              </span>
            );
          })}
          <button type="button" className="icon-btn" aria-label="Add label" onClick={labels.toggle}>
            <Icon name="plus" size={15} />
          </button>
        </div>
        {labels.anchor && (
          <LabelPopover
            anchor={labels.anchor}
            ids={[task.id]}
            onClose={labels.close}
            value={task.labels}
            onChange={(v) => setLabels(task.id, v)}
          />
        )}
      </Field>

      <Field label="Reminders">
        <Reminders task={task} />
      </Field>

      {isUncompletable(task.content) && (
        <p className="muted small">This task can’t be completed (its name starts with “* ”).</p>
      )}
      <p className="muted small detail-meta">
        Added {new Date(task.createdAt).toLocaleDateString([], { dateStyle: 'medium' })}
      </p>
    </>
  );
}

function Reminders({ task }: { task: Task }) {
  const { state } = useData();
  const [text, setText] = useState('');
  const reminders = Object.values(state.reminders).filter((r) => r.taskId === task.id);
  const add = () => {
    const raw = text.trim().replace(/^!/, '');
    if (!raw) return;
    const parsed = parseInput(`x !${raw.replace(/\s+/g, ' ')}`, state);
    if (!parsed.reminders.length) {
      showToast({ message: 'Try “30m before”, “1h before”, “tomorrow 9am” or “fri 5pm”', tone: 'error' });
      return;
    }
    for (const r of parsed.reminders) {
      if (r.type === 'relative' && !task.due) {
        showToast({ message: 'Give the task a time first for a “before” reminder', tone: 'error' });
        return;
      }
    }
    run(
      parsed.reminders.map((r) => ({
        type: 'reminder_add' as const,
        args:
          r.type === 'relative'
            ? { taskId: task.id, type: 'relative' as const, minuteOffset: r.minuteOffset }
            : { taskId: task.id, type: 'absolute' as const, due: r.due },
      })),
      { toast: false },
    );
    setText('');
  };
  return (
    <div className="reminders">
      {reminders.length === 0 && <span className="muted small">None</span>}
      <ul>
        {reminders.map((r) => (
          <li key={r.id}>
            <Icon name="alarm" size={15} />
            <span>{describeReminder(r, state.settings)}</span>
            <button
              type="button"
              className="chip-x"
              aria-label="Remove reminder"
              onClick={() => run({ type: 'reminder_delete', args: { id: r.id } })}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <input
        className="schedule-input"
        placeholder="Add: 30m before, fri 9am…"
        aria-label="Add a reminder"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            add();
          }
        }}
      />
    </div>
  );
}

function describeReminder(r: Reminder, settings: ReturnType<typeof useData>['state']['settings']): string {
  if (r.type === 'relative') {
    const m = r.minuteOffset ?? 0;
    if (m === 0) return 'At the time of the task';
    if (m % 1440 === 0) return `${plural(m / 1440, 'day')} before`;
    if (m % 60 === 0) return `${plural(m / 60, 'hour')} before`;
    return `${m} min before`;
  }
  const l = dueLocal(r.due, settings.timezone);
  if (!l) return r.due?.string ?? 'At a set time';
  const t = l.time ? ` ${formatTimeOfDay(l.time, settings.timeFormat)}` : '';
  const base = `${monthShort(l.date.m)} ${l.date.d}${t}`;
  return r.due?.isRecurring ? `${r.due.string} (next ${base})` : base;
}
