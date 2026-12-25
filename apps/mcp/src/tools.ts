/** The tools Claude gets. Results are short text, so they're cheap to read. */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { createApi } from './api.js';

type Call = ReturnType<typeof createApi>;

interface Task {
  id: string;
  content: string;
  description: string;
  projectName: string | null;
  priority: number;
  labels: string[];
  due: { date: string; string: string; isRecurring: boolean } | null;
  deadline: { date: string } | null;
  parentId: string | null;
  checked: boolean;
}

/** One line per task: "[id] content — due … · p1 · @label · #Project". */
export function taskLine(t: Task): string {
  const bits = [
    t.due
      ? `due ${t.due.date.replace('T', ' ').slice(0, 16)}${t.due.isRecurring ? ` (${t.due.string})` : ''}`
      : null,
    t.deadline ? `deadline ${t.deadline.date}` : null,
    t.priority < 4 ? `p${t.priority}` : null,
    ...t.labels.map((l) => `@${l}`),
    t.projectName ? `#${t.projectName}` : null,
    t.parentId ? 'sub-task' : null,
    t.checked ? 'completed' : null,
  ].filter(Boolean);
  return `[${t.id}] ${t.content}${bits.length ? ` — ${bits.join(' · ')}` : ''}`;
}

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

const taskFields = {
  content: z.string().optional().describe('Task name (Markdown).'),
  description: z.string().optional(),
  priority: z.number().int().min(1).max(4).optional().describe('1 = highest (p1), 4 = none.'),
  labels: z.array(z.string()).optional().describe('Label names (replaces the list).'),
  dueString: z.string().optional().describe('Natural language date: "tomorrow 5pm", "every mon", "dec 20".'),
  deadline: z.string().optional().describe('YYYY-MM-DD'),
  projectId: z.string().optional(),
  sectionId: z.string().optional(),
  parentId: z.string().optional().describe('Make it a sub-task of this task.'),
};

export function registerTools(server: McpServer, call: Call): void {
  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description:
        'Open tasks, sorted by date then priority. `filter` uses Todoist-style filter syntax: "today | overdue", "#Work & p1", "@calls", "7 days", "no date", "search: invoice".',
      inputSchema: {
        filter: z.string().optional(),
        projectId: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ filter, projectId, limit }) => {
      const q = new URLSearchParams();
      if (filter) q.set('filter', filter);
      if (projectId) q.set('projectId', projectId);
      q.set('limit', String(limit ?? 100));
      const r = await call<{ tasks: Task[]; total: number }>('GET', `/tasks?${q}`);
      if (!r.tasks.length) return text('No matching tasks.');
      const more = r.total > r.tasks.length ? `\n…and ${r.total - r.tasks.length} more.` : '';
      return text(r.tasks.map(taskLine).join('\n') + more);
    },
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get a task',
      description: 'A task with its description, sub-tasks and comments.',
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const t = await call<Task & { comments: { content: string; createdAt: string }[]; subtasks: Task[] }>(
        'GET',
        `/tasks/${encodeURIComponent(id)}`,
      );
      const parts = [taskLine(t)];
      if (t.description) parts.push(`Description:\n${t.description}`);
      if (t.subtasks.length) parts.push(`Sub-tasks:\n${t.subtasks.map(taskLine).join('\n')}`);
      if (t.comments.length)
        parts.push(
          `Comments:\n${t.comments.map((c) => `- ${c.createdAt.slice(0, 10)}: ${c.content}`).join('\n')}`,
        );
      return text(parts.join('\n\n'));
    },
  );

  server.registerTool(
    'add_task',
    {
      title: 'Add a task',
      description:
        'Give `text` in Quick Add syntax ("Call Sam tomorrow 3pm #Work p1 @calls"), or `content` plus fields. Explicit projectId/sectionId/parentId win over the text.',
      inputSchema: { text: z.string().optional(), ...taskFields },
    },
    async (args) => text(`Added ${taskLine(await call<Task>('POST', '/tasks', args))}`),
  );

  server.registerTool(
    'update_task',
    {
      title: 'Change a task',
      description: 'Change fields; `dueString: ""` removes the date. projectId/sectionId/parentId move it.',
      inputSchema: { id: z.string(), ...taskFields },
    },
    async ({ id, dueString, ...rest }) => {
      const body = { ...rest, ...(dueString !== undefined ? { dueString: dueString || null } : {}) };
      return text(`Updated ${taskLine(await call<Task>('PATCH', `/tasks/${encodeURIComponent(id)}`, body))}`);
    },
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete a task',
      description: 'Completes it; a repeating task moves to its next date instead.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      const t = await call<Task>('POST', `/tasks/${encodeURIComponent(id)}/close`);
      return text(t.checked ? `Completed ${taskLine(t)}` : `Done for now; next: ${taskLine(t)}`);
    },
  );

  server.registerTool(
    'reopen_task',
    {
      title: 'Reopen a task',
      description: 'Undo completing a (non-repeating) task.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      text(`Reopened ${taskLine(await call<Task>('POST', `/tasks/${encodeURIComponent(id)}/reopen`))}`),
  );

  server.registerTool(
    'delete_task',
    {
      title: 'Delete a task',
      description: 'Deletes the task and its sub-tasks. Prefer complete_task unless asked to delete.',
      inputSchema: { id: z.string() },
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      await call('DELETE', `/tasks/${encodeURIComponent(id)}`);
      return text(`Deleted task ${id}.`);
    },
  );

  server.registerTool(
    'add_comment',
    {
      title: 'Comment on a task',
      description: 'Adds a comment (Markdown).',
      inputSchema: { id: z.string(), content: z.string() },
    },
    async ({ id, content }) => {
      await call('POST', `/tasks/${encodeURIComponent(id)}/comments`, { content });
      return text('Comment added.');
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'Projects (with ids) and their sections.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const r = await call<{
        projects: {
          id: string;
          name: string;
          parentId: string | null;
          sections: { id: string; name: string }[];
        }[];
      }>('GET', '/projects');
      return text(
        r.projects
          .map(
            (p) =>
              `[${p.id}] ${p.name}${p.parentId ? ` (in ${r.projects.find((x) => x.id === p.parentId)?.name ?? '?'})` : ''}` +
              p.sections.map((s) => `\n    section [${s.id}] ${s.name}`).join(''),
          )
          .join('\n'),
      );
    },
  );

  server.registerTool(
    'add_project',
    {
      title: 'Add a project',
      description: 'Creates a project and returns its id. Check list_projects first to avoid a duplicate.',
      inputSchema: {
        name: z.string(),
        parentId: z.string().optional().describe('Put it inside this project.'),
        color: z.string().optional().describe('Color name, e.g. "green". Default: charcoal.'),
        viewStyle: z.enum(['list', 'board', 'calendar', 'table']).optional().describe('Default: list.'),
      },
    },
    async (args) => {
      const p = await call<{ id: string; name: string }>('POST', '/projects', args);
      return text(`Added project [${p.id}] ${p.name}`);
    },
  );

  server.registerTool(
    'add_section',
    {
      title: 'Add a section',
      description: 'Adds a section at the end of a project and returns its id.',
      inputSchema: { projectId: z.string(), name: z.string() },
    },
    async (args) => {
      const s = await call<{ id: string; name: string }>('POST', '/sections', args);
      return text(`Added section [${s.id}] ${s.name}`);
    },
  );

  server.registerTool(
    'list_labels_and_filters',
    { title: 'Labels and saved filters', inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => {
      const [l, f] = await Promise.all([
        call<{ labels: { name: string }[] }>('GET', '/labels'),
        call<{ filters: { name: string; query: string }[] }>('GET', '/filters'),
      ]);
      return text(
        `Labels: ${l.labels.map((x) => `@${x.name}`).join(', ') || 'none'}\nFilters:\n${
          f.filters.map((x) => `- ${x.name}: ${x.query}`).join('\n') || 'none'
        }`,
      );
    },
  );

  server.registerTool(
    'completed_tasks',
    {
      title: 'Completed tasks',
      description: 'What was completed in a time range (default: the last 7 days). Each repeat counts.',
      inputSchema: {
        since: z.string().optional().describe('ISO date/time'),
        until: z.string().optional().describe('ISO date/time'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ since, until }) => {
      const q = new URLSearchParams();
      if (since) q.set('since', new Date(since).toISOString());
      if (until) q.set('until', new Date(until).toISOString());
      const r = await call<{ items: { content: string; projectName: string | null; completedAt: string }[] }>(
        'GET',
        `/completed?${q}`,
      );
      return text(
        r.items
          .map((i) => `${i.completedAt.slice(0, 16).replace('T', ' ')} ${i.content} #${i.projectName ?? '?'}`)
          .join('\n') || 'Nothing completed in that range.',
      );
    },
  );

  server.registerTool(
    'productivity',
    {
      title: 'Productivity',
      description: 'Today and this week against the goals, and karma.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const p = await call<{
        today: { count: number; goal: number };
        week: { count: number; goal: number };
        vacation: boolean;
        karma: { points: number; level: { name: string } } | null;
      }>('GET', '/productivity');
      return text(
        `Today: ${p.today.count}/${p.today.goal}. This week: ${p.week.count}/${p.week.goal}.` +
          (p.vacation ? ' On vacation.' : '') +
          (p.karma ? ` Karma: ${p.karma.points} (${p.karma.level.name}).` : ''),
      );
    },
  );
}
