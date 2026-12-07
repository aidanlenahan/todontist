/** Project ⇄ template rows, and the commands that apply a template. */
import {
  compareKeys,
  LIMITS,
  parseDue,
  type DateContext,
  type Due,
  type Id,
  type Task,
} from '@todontist/core';
import type { DataState, NewCommand } from '@todontist/client';
import type { Template, TemplateRow } from './csv.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Date text for export: recurring dues keep their rule; one-off dates become an absolute date
 * ("Dec 8 2026 09:30"), since text like "tomorrow" would mean another day when imported later.
 */
export function dueText(due: Due): string {
  if (due.isRecurring && due.string) return due.string;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(due.date);
  if (!m) return due.string;
  const date = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])} ${m[1]}`;
  return m[4] && !due.date.endsWith('Z') ? `${date} ${m[4]}:${m[5]}` : date;
}

const byKey = (a: { orderKey: string }, b: { orderKey: string }) => compareKeys(a.orderKey, b.orderKey);

/** A project's open tasks, sections and comments as template rows. */
export function projectToTemplate(s: DataState, projectId: Id): Template {
  const p = s.projects[projectId];
  const rows: TemplateRow[] = [];
  if (p && p.viewStyle !== 'list') rows.push({ type: 'meta', viewStyle: p.viewStyle });
  const tasks = Object.values(s.tasks).filter((t) => t.projectId === projectId && !t.checked && !t.deletedAt);
  const comments = Object.values(s.comments).filter((c) => !c.deletedAt);
  const kids = new Map<Id | null, Task[]>();
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) {
    const k = t.parentId && ids.has(t.parentId) ? t.parentId : null;
    kids.set(k, [...(kids.get(k) ?? []), t]);
  }
  const walk = (list: Task[], indent: number) => {
    for (const t of [...list].sort(byKey)) {
      rows.push({
        type: 'task',
        content: t.content,
        description: t.description,
        priority: t.priority,
        indent: Math.min(indent, 5),
        labels: t.labels,
        date: t.due ? dueText(t.due) : '',
        duration: t.duration,
        deadline: t.deadline?.date ?? null,
      });
      for (const c of comments
        .filter((c) => c.taskId === t.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
        if (c.content.trim()) rows.push({ type: 'note', content: c.content });
      walk(kids.get(t.id) ?? [], indent + 1);
    }
  };
  const roots = kids.get(null) ?? [];
  walk(
    roots.filter((t) => !t.sectionId),
    1,
  );
  const sections = Object.values(s.sections)
    .filter((x) => x.projectId === projectId && !x.isArchived && !x.deletedAt)
    .sort(byKey);
  for (const sec of sections) {
    rows.push({ type: 'section', name: sec.name, description: sec.description });
    walk(
      roots.filter((t) => t.sectionId === sec.id),
      1,
    );
  }
  return { name: p?.isInbox ? 'Inbox' : (p?.name ?? 'Project'), color: p?.color, rows };
}

export interface ApplyResult {
  commands: NewCommand[];
  /** The project the template went into (a temp id for a new project). */
  projectId: string;
  /** Dates that couldn't be read and were left off. */
  badDates: string[];
}

export class TemplateError extends Error {}

/**
 * Commands that add a template's sections, tasks and comments to an existing project, or to a new
 * project (`target.newProject`).
 */
export function templateCommands(
  t: Template,
  target: { projectId: Id; existingSections: number } | { newProject: { name: string; color?: string } },
  ctx: DateContext,
  tempId: (kind: string) => string,
): ApplyResult {
  const cmds: NewCommand[] = [];
  const badDates: string[] = [];
  const sectionCount = t.rows.filter((r) => r.type === 'section').length;
  const have = 'projectId' in target ? target.existingSections : 0;
  if (have + sectionCount > LIMITS.maxSectionsPerProject)
    throw new TemplateError(
      `That would make ${have + sectionCount} sections; a project can have at most ${LIMITS.maxSectionsPerProject}.`,
    );
  const taskCount = t.rows.filter((r) => r.type === 'task').length;
  if (taskCount > LIMITS.maxActiveTasksPerProject)
    throw new TemplateError(
      `The template has ${taskCount} tasks; a project can have at most ${LIMITS.maxActiveTasksPerProject}.`,
    );

  let projectId: string;
  if ('projectId' in target) projectId = target.projectId;
  else {
    projectId = tempId('project');
    const meta = t.rows.find((r) => r.type === 'meta');
    cmds.push({
      type: 'project_add',
      tempId: projectId,
      args: {
        name: target.newProject.name,
        ...(target.newProject.color ? { color: target.newProject.color } : {}),
        ...(meta?.type === 'meta' ? { viewStyle: meta.viewStyle } : {}),
      },
    });
  }

  let sectionId: string | null = null;
  // stack[i] = the last task at indent i+1
  const stack: string[] = [];
  let lastTask: string | null = null;
  for (const r of t.rows) {
    if (r.type === 'section') {
      sectionId = tempId('section');
      cmds.push({
        type: 'section_add',
        tempId: sectionId,
        args: { projectId, name: r.name, ...(r.description ? { description: r.description } : {}) },
      });
      stack.length = 0;
      lastTask = null;
    } else if (r.type === 'task') {
      const indent = Math.min(r.indent, stack.length + 1);
      const parentId = indent > 1 ? stack[indent - 2]! : null;
      let due = null;
      if (r.date) {
        const d = parseDue(r.date, ctx);
        if (d && 'due' in d) due = d.due;
        else badDates.push(r.date);
      }
      const id = tempId('task');
      cmds.push({
        type: 'task_add',
        tempId: id,
        args: {
          content: r.content,
          ...(r.description ? { description: r.description } : {}),
          ...(parentId ? { parentId } : sectionId ? { sectionId } : { projectId }),
          ...(r.priority !== 4 ? { priority: r.priority } : {}),
          ...(r.labels.length ? { labels: r.labels } : {}),
          ...(due ? { due } : {}),
          ...(r.duration && due ? { duration: r.duration } : {}),
          ...(r.deadline ? { deadline: { date: r.deadline } } : {}),
        },
      });
      stack.length = indent - 1;
      stack.push(id);
      lastTask = id;
    } else if (r.type === 'note') {
      if (lastTask) cmds.push({ type: 'comment_add', args: { taskId: lastTask, content: r.content } });
      else cmds.push({ type: 'comment_add', args: { projectId, content: r.content } });
    }
  }
  return { commands: cmds, projectId, badDates };
}
