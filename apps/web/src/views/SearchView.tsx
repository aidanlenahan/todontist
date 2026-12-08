/**
 * Search results: ranked matches from the data on this device, filter-syntax results when the query
 * looks like a filter, and completed/archived tasks from the server.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Project, Task } from '@todontist/core';
import { filterView } from '@todontist/client';
import { apiFetch } from '../api.js';
import { useData, useNow } from '../data.js';
import { colorHex, plural } from '../format.js';
import { plainText } from '../markdown.js';
import { Link, navigate } from '../router.js';
import { forgetSearches, looksLikeFilter, recentSearches, rememberSearch } from '../search/match.js';
import { searchState } from '../search/search.js';
import { ProjectMark } from '../shell/ProjectEditor.js';
import { TaskList } from '../tasks/TaskList.js';
import { EmptyState } from '../ui/empty.js';
import { Icon } from '../ui/icons.js';
import { useTitle, ViewHeader } from './common.js';
import { CompletedRow } from './Layout.js';

const flat = (tasks: Task[]) => tasks.map((task) => ({ task, children: [] }));

type Remote =
  { state: 'idle' | 'loading' | 'offline' } | { state: 'done'; tasks: Task[]; projects: Project[] };

/** Completed tasks and archived projects live only on the server. */
function useRemoteSearch(q: string): Remote {
  const [r, setR] = useState<Remote>({ state: 'idle' });
  useEffect(() => {
    const query = q.trim();
    if (!query) return setR({ state: 'idle' });
    setR({ state: 'loading' });
    let live = true;
    const t = setTimeout(() => {
      apiFetch<{ tasks: Task[]; projects: Project[] }>(`/search?q=${encodeURIComponent(query)}&limit=50`)
        .then((res) => live && setR({ state: 'done', ...res }))
        .catch(() => live && setR({ state: 'offline' }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return r;
}

export function SearchView({ q }: { q: string }) {
  const { state } = useData();
  const now = useNow();
  useTitle(q ? `Search: ${q}` : 'Search');
  const results = useMemo(() => searchState(state, q), [state, q]);
  const asFilter = useMemo(() => (looksLikeFilter(q) ? filterView(state, q, now) : null), [state, q, now]);
  const remote = useRemoteSearch(q);
  const [recents, setRecents] = useState(recentSearches);

  // Remember a search once the person has paused on it.
  useEffect(() => {
    if (!q.trim()) return;
    const t = setTimeout(() => {
      rememberSearch(q);
      setRecents(recentSearches());
    }, 1500);
    return () => clearTimeout(t);
  }, [q]);

  if (!q.trim()) {
    return (
      <>
        <ViewHeader title="Search" />
        {recents.length > 0 ? (
          <section className="task-group">
            <header className="group-head">
              <h2>Recent searches</h2>
              <button
                type="button"
                className="link small"
                onClick={() => {
                  forgetSearches();
                  setRecents([]);
                }}
              >
                Clear
              </button>
            </header>
            <ul className="fl-list">
              {recents.map((r) => (
                <li key={r}>
                  <button
                    type="button"
                    className="fl-item plain-btn"
                    onClick={() => navigate({ name: 'search', q: r })}
                  >
                    <Icon name="clock" />
                    <span className="nav-label">{r}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <EmptyState art="search" title="Search your tasks">
            Type in the search box above. Filter queries like <code>#Work &amp; p1</code> work too.
          </EmptyState>
        )}
      </>
    );
  }

  const filterGroups =
    asFilter?.ok === true
      ? asFilter.groups.map((g, i) => ({
          key: `f${i}`,
          title: asFilter.groups.length > 1 ? g.query : 'Matching the filter',
          tasks: flat(g.tasks),
        }))
      : [];
  const filterCount = filterGroups.reduce((n, g) => n + g.tasks.length, 0);
  const remoteTasks = remote.state === 'done' ? remote.tasks : [];
  const remoteProjects = remote.state === 'done' ? remote.projects : [];
  const nothing =
    results.total === 0 && filterCount === 0 && remoteTasks.length === 0 && remoteProjects.length === 0;

  return (
    <>
      <ViewHeader
        title={`Results for “${q}”`}
        subtitle={
          results.total + filterCount > 0
            ? plural(results.total + filterCount + remoteTasks.length, 'result')
            : undefined
        }
      />
      {asFilter && !asFilter.ok && /[&|()#@]/.test(q) && (
        <p className="muted small search-note">
          <Icon name="warn" size={14} /> Not a valid filter ({asFilter.error.message}), so this is a plain
          text search.
        </p>
      )}
      {filterCount > 0 && (
        <TaskList listId="search:filter" groups={filterGroups} options={{ showProject: true }} />
      )}
      {results.tasks.length > 0 && (
        <TaskList
          listId="search:tasks"
          groups={[{ key: 't', title: 'Tasks', tasks: flat(results.tasks) }]}
          options={{ showProject: true }}
        />
      )}
      {results.descriptions.length > 0 && (
        <TaskList
          listId="search:desc"
          groups={[{ key: 'd', title: 'In descriptions', tasks: flat(results.descriptions) }]}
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
              <Link to={p.isInbox ? { name: 'inbox' } : { name: 'project', id: p.id }} className="fl-item">
                {p.isInbox ? <Icon name="inbox" /> : <ProjectMark project={p} />}
                <span className="nav-label">{p.isInbox ? 'Inbox' : p.name}</span>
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
                <code className="query">{f.query}</code>
              </Link>
            </li>
          ))}
        </ResultList>
      )}

      {(remoteTasks.length > 0 || remoteProjects.length > 0) && (
        <section className="task-group">
          <header className="group-head">
            <h2>Completed &amp; archived</h2>
          </header>
          <ul className="tasks">
            {remoteTasks.map((t) =>
              t.checked ? (
                <CompletedRow key={t.id} task={t} />
              ) : (
                <li key={t.id} className="task-li">
                  <Link to={{ name: 'project', id: t.projectId }} className="fl-item">
                    <Icon name="archive" />
                    <span className="nav-label">{plainText(t.content)}</span>
                    <span className="muted small">in an archived project</span>
                  </Link>
                </li>
              ),
            )}
          </ul>
          {remoteProjects.length > 0 && (
            <ul className="fl-list">
              {remoteProjects.map((p) => (
                <li key={p.id}>
                  <Link to={{ name: 'project', id: p.id }} className="fl-item">
                    <Icon name="archive" />
                    <span className="nav-label">{p.name}</span>
                    <span className="muted small">archived project</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {remote.state === 'loading' && <p className="muted small search-note">Searching completed tasks…</p>}
      {remote.state === 'offline' && (
        <p className="muted small search-note">
          You’re offline, so completed and archived tasks aren’t included.
        </p>
      )}

      {nothing && remote.state !== 'loading' && (
        <EmptyState art="search" title="No results">
          Try fewer or shorter words.
        </EmptyState>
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
