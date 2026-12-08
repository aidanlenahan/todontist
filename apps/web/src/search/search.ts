/** Searching the data held on the device (active tasks, comments, projects, sections, labels, filters). */
import type { Comment, Filter, Label, Project, Section, Task } from '@todontist/core';
import { activeTasks, type DataState } from '@todontist/client';
import { plainText } from '../markdown.js';
import { matchScore, words } from './match.js';

export interface SearchResults {
  tasks: Task[];
  descriptions: Task[];
  comments: Comment[];
  projects: Project[];
  sections: Section[];
  labels: Label[];
  filters: Filter[];
  total: number;
}

function ranked<T>(items: T[], text: (x: T) => string, q: string[]): T[] {
  return items
    .map((x) => ({ x, s: matchScore(q, text(x)) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((r) => r.x);
}

export function searchState(s: DataState, query: string): SearchResults {
  const q = words(query);
  const empty: SearchResults = {
    tasks: [],
    descriptions: [],
    comments: [],
    projects: [],
    sections: [],
    labels: [],
    filters: [],
    total: 0,
  };
  if (!q.length) return empty;
  const active = activeTasks(s);
  const tasks = ranked(active, (t) => plainText(t.content), q);
  const inTitle = new Set(tasks.map((t) => t.id));
  const descriptions = ranked(
    active.filter((t) => !inTitle.has(t.id) && t.description),
    (t) => plainText(t.description),
    q,
  );
  const comments = ranked(
    Object.values(s.comments).filter(
      (c) => !c.deletedAt && c.taskId && s.tasks[c.taskId] && !s.tasks[c.taskId]!.checked,
    ),
    (c) => plainText(c.content),
    q,
  );
  const projects = ranked(
    Object.values(s.projects).filter((p) => !p.deletedAt && !p.isArchived),
    (p) => (p.isInbox ? 'Inbox' : p.name),
    q,
  );
  const sections = ranked(
    Object.values(s.sections).filter(
      (x) => !x.deletedAt && !x.isArchived && s.projects[x.projectId] && !s.projects[x.projectId]!.isArchived,
    ),
    (x) => x.name,
    q,
  );
  const labels = ranked(Object.values(s.labels), (l) => l.name.replace(/_/g, ' '), q);
  const filters = ranked(Object.values(s.filters), (f) => f.name, q);
  return {
    tasks,
    descriptions,
    comments,
    projects,
    sections,
    labels,
    filters,
    total:
      tasks.length +
      descriptions.length +
      comments.length +
      projects.length +
      sections.length +
      labels.length +
      filters.length,
  };
}
