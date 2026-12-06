import { useEffect, useState, type FormEvent } from 'react';
import { APP_NAME, parseQuickAdd, type Task } from '@todontist/core';
import { dateContext, todayView, type NewCommand } from '@todontist/client';
import { client, signInAgain, startClient, useData, useNow } from './data.js';

/**
 * Phase 3 placeholder screen: proves the offline-first data layer end to end (Quick Add, Today,
 * complete, delete, undo, sync status). The real app shell arrives in Phase 4.
 */
export function App() {
  useEffect(() => {
    startClient();
    // Drop the re-auth marker from the URL after Access sent us back.
    if (location.search.includes('reauth=')) history.replaceState(null, '', location.pathname);
  }, []);
  const snap = useData();
  const now = useNow();
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 10_000);
    return () => clearTimeout(id);
  }, [toast]);

  const run = (cmds: NewCommand | NewCommand[]) => {
    client.dispatch(cmds);
    setToast(client.getSnapshot().undo?.label ?? null);
  };

  const { state } = snap;
  const today = todayView(state, now);

  return (
    <main className="shell">
      <header className="top">
        <h1>{APP_NAME}</h1>
        <SyncBadge />
      </header>

      {snap.status === 'expired' && (
        <p className="banner" role="alert">
          Your sign-in expired. Changes are saved on this device.{' '}
          <button type="button" onClick={signInAgain}>
            Sign in again
          </button>
        </p>
      )}
      {snap.failures.length > 0 && (
        <div className="banner" role="alert">
          <p>
            {snap.failures.length} change{snap.failures.length > 1 ? 's were' : ' was'} refused by the server
            and undone:
          </p>
          <ul>
            {snap.failures.map((f) => (
              <li key={f.uuid}>
                {f.type}: {f.error.error}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => client.dismissFailures()}>
            Dismiss
          </button>
        </div>
      )}

      <QuickAdd onAdd={run} now={now} />

      {!snap.synced && snap.ready && <p className="muted">Loading your tasks…</p>}
      {today.overdue.length > 0 && <TaskList title="Overdue" tasks={today.overdue} onRun={run} />}
      <TaskList title="Today" tasks={today.today} onRun={run} empty="Nothing due today." />

      {toast && (
        <div className="toast" role="status">
          {toast}
          <button
            type="button"
            onClick={() => {
              client.undo();
              setToast(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
    </main>
  );
}

function SyncBadge() {
  const snap = useData();
  const label =
    snap.status === 'syncing'
      ? 'Syncing…'
      : snap.status === 'offline'
        ? 'Offline'
        : snap.status === 'expired'
          ? 'Signed out'
          : snap.status === 'error'
            ? 'Can’t reach server'
            : snap.status === 'starting'
              ? 'Starting…'
              : 'Synced';
  return (
    <p className="sync" title={snap.statusMessage ?? undefined}>
      {label}
      {snap.pendingCount > 0 && ` · ${snap.pendingCount} to send`}{' '}
      <button type="button" className="link" onClick={() => void client.resyncEverything()}>
        Resync everything
      </button>
    </p>
  );
}

function QuickAdd({ onAdd, now }: { onAdd: (c: NewCommand | NewCommand[]) => void; now: Date }) {
  const { state } = useData();
  const [text, setText] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    const r = parseQuickAdd(text, {
      ...dateContext(state.settings, now),
      projects: Object.values(state.projects).filter((p) => !p.isArchived),
      sections: Object.values(state.sections),
      labels: Object.values(state.labels).map((l) => l.name),
      smartDates: state.settings.smartDateRecognition,
    });
    if (!r.content) return;
    const cmds: NewCommand[] = [];
    let projectId = r.project?.id ?? undefined;
    if (r.project && !projectId) {
      projectId = `new-${Date.now()}`;
      cmds.push({ type: 'project_add', args: { name: r.project.name }, tempId: projectId });
    }
    const taskId = `task-${Date.now()}`;
    cmds.push({
      type: 'task_add',
      tempId: taskId,
      args: {
        content: r.content,
        ...(projectId ? { projectId } : {}),
        ...(r.section?.id ? { sectionId: r.section.id } : {}),
        ...(r.priority ? { priority: r.priority } : {}),
        ...(r.labels.length ? { labels: r.labels } : {}),
        ...(r.due ? { due: r.due } : {}),
        ...(r.deadline ? { deadline: { date: r.deadline } } : {}),
        ...(r.duration ? { duration: r.duration } : {}),
      },
    });
    for (const rem of r.reminders) {
      cmds.push({
        type: 'reminder_add',
        args:
          rem.type === 'relative'
            ? { taskId, type: 'relative', minuteOffset: rem.minuteOffset }
            : { taskId, type: 'absolute', due: rem.due },
      });
    }
    onAdd(cmds);
    setText('');
  };

  return (
    <form className="quick-add" onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Add a task: Buy milk tomorrow 5pm #Home p1"
        aria-label="Quick add"
      />
      <button type="submit">Add</button>
    </form>
  );
}

function TaskList({
  title,
  tasks,
  onRun,
  empty,
}: {
  title: string;
  tasks: Task[];
  onRun: (c: NewCommand) => void;
  empty?: string;
}) {
  return (
    <section>
      <h2>{title}</h2>
      {tasks.length === 0 && empty && <p className="muted">{empty}</p>}
      <ul className="tasks">
        {tasks.map((t) => (
          <li key={t.id} className={`p${t.priority}`}>
            <input
              type="checkbox"
              aria-label={`Complete ${t.content}`}
              checked={false}
              disabled={t.content.startsWith('* ')}
              onChange={() => onRun({ type: 'task_close', args: { id: t.id } })}
            />
            <span className="content">{t.content}</span>
            {t.due && <span className="due">{t.due.string || t.due.date}</span>}
            <button
              type="button"
              className="link"
              aria-label={`Delete ${t.content}`}
              onClick={() => onRun({ type: 'task_delete', args: { id: t.id } })}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
