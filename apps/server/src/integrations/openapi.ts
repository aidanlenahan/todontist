/**
 * The API description (OpenAPI 3.1) at /api/v1/openapi.json, and a readable page at /api/v1/docs
 * (plain HTML, no scripts, so it fits the app's CSP).
 */
import { Hono } from 'hono';
import type { AccessEnv } from '../access.js';
import { WEBHOOK_EVENTS } from './webhooks.js';

type Op = {
  summary: string;
  description?: string;
  params?: { name: string; in: 'path' | 'query'; description: string; required?: boolean }[];
  body?: Record<string, unknown>;
  bodyExample?: unknown;
  returns: string;
};

const id = { name: 'id', in: 'path' as const, description: 'Task id', required: true };

const TASK_FIELDS = {
  content: { type: 'string', description: 'Task name (Markdown).' },
  description: { type: 'string' },
  priority: { type: 'integer', minimum: 1, maximum: 4, description: '1 = highest (p1), 4 = none.' },
  labels: { type: 'array', items: { type: 'string' } },
  dueString: { type: 'string', description: 'Natural language date, e.g. "tomorrow 5pm" or "every mon".' },
  deadline: { type: 'string', format: 'date' },
  projectId: { type: 'string' },
  sectionId: { type: 'string' },
  parentId: { type: 'string' },
};

export const OPERATIONS: Record<string, Record<string, Op>> = {
  '/tasks': {
    get: {
      summary: 'List open tasks',
      description: 'Sorted by date, then priority. With `filter`, uses the same filter syntax as the app.',
      params: [
        {
          name: 'filter',
          in: 'query',
          description: 'Filter query, e.g. `today | overdue`, `#Work & p1`, `@calls`.',
        },
        { name: 'projectId', in: 'query', description: 'Only this project.' },
        { name: 'limit', in: 'query', description: '1–500, default 200.' },
      ],
      returns: '{ tasks: Task[], total: number }',
    },
    post: {
      summary: 'Add a task',
      description:
        'Give `text` to use Quick Add syntax (dates, #project, /section, @label, p1–p4), or `content` with fields.',
      body: {
        text: { type: 'string', description: 'Quick Add text, e.g. "Call Sam tomorrow 3pm #Work p1".' },
        ...TASK_FIELDS,
      },
      bodyExample: { text: 'Call Sam tomorrow 3pm #Work p1 @calls' },
      returns: 'Task (201)',
    },
  },
  '/tasks/batch': {
    post: {
      summary: 'Make the same change to up to 100 tasks',
      description:
        'All or none. A `dueString` that only names a day keeps each task’s time and repeat; `null` removes the dates. Sub-tasks move with their parent.',
      body: {
        ids: { type: 'array', items: { type: 'string' } },
        dueString: { type: ['string', 'null'] },
        priority: TASK_FIELDS.priority,
        projectId: { type: 'string' },
        sectionId: { type: 'string' },
      },
      bodyExample: { ids: ['TASK_ID'], dueString: 'tomorrow' },
      returns: '{ tasks: Task[] }',
    },
  },
  '/tasks/{id}': {
    get: {
      summary: 'Get a task with its comments and sub-tasks',
      params: [id],
      returns: 'Task & { comments, subtasks }',
    },
    patch: {
      summary: 'Change a task',
      description: '`dueString: null` removes the date. Giving projectId / sectionId / parentId moves it.',
      params: [id],
      body: {
        ...TASK_FIELDS,
        dueString: { type: ['string', 'null'] },
        deadline: { type: ['string', 'null'] },
      },
      bodyExample: { dueString: 'next mon', priority: 2 },
      returns: 'Task',
    },
    delete: { summary: 'Delete a task (and its sub-tasks)', params: [id], returns: '204' },
  },
  '/tasks/{id}/close': {
    post: {
      summary: 'Complete a task',
      description: 'A repeating task moves to its next date.',
      params: [id],
      returns: 'Task',
    },
  },
  '/tasks/{id}/reopen': { post: { summary: 'Reopen a completed task', params: [id], returns: 'Task' } },
  '/tasks/{id}/comments': {
    post: {
      summary: 'Comment on a task',
      params: [id],
      body: { content: { type: 'string' } },
      bodyExample: { content: 'Left a voicemail' },
      returns: 'Comment (201)',
    },
  },
  '/comments': {
    get: {
      summary: 'Search task comments, newest first',
      params: [
        { name: 'q', in: 'query', description: 'Words that must all be in the comment.', required: true },
        { name: 'limit', in: 'query', description: '1–200, default 50.' },
      ],
      returns:
        '{ comments: { id, taskId, taskContent, checked, projectId, projectName, content, createdAt }[] }',
    },
  },
  '/completed': {
    get: {
      summary: 'Completed tasks (each repeat counts)',
      params: [
        { name: 'since', in: 'query', description: 'ISO time, default a week ago.' },
        { name: 'until', in: 'query', description: 'ISO time, default now.' },
        { name: 'limit', in: 'query', description: '1–500, default 200.' },
      ],
      returns: '{ items: { taskId, projectId, projectName, content, dueDate, completedAt }[] }',
    },
  },
  '/projects': {
    get: {
      summary: 'Projects with their sections',
      params: [{ name: 'archived', in: 'query', description: '`true` to include archived projects.' }],
      returns: '{ projects: (Project & { sections })[] }',
    },
    post: {
      summary: 'Add a project',
      body: {
        name: { type: 'string' },
        color: { type: 'string' },
        parentId: { type: 'string' },
        viewStyle: { enum: ['list', 'board', 'calendar', 'table'] },
      },
      bodyExample: { name: 'Garden', color: 'green' },
      returns: 'Project (201)',
    },
  },
  '/projects/{id}': {
    patch: {
      summary: 'Change a project',
      description: '`parentId: null` makes it a top-level project. `archived` archives or brings it back.',
      params: [{ name: 'id', in: 'path', description: 'Project id', required: true }],
      body: {
        name: { type: 'string' },
        color: { type: 'string' },
        parentId: { type: ['string', 'null'] },
        viewStyle: { enum: ['list', 'board', 'calendar', 'table'] },
        isFavorite: { type: 'boolean' },
        archived: { type: 'boolean' },
      },
      bodyExample: { name: 'Garden', color: 'green' },
      returns: 'Project',
    },
  },
  '/sections': {
    post: {
      summary: 'Add a section to a project',
      description: 'It goes after the project’s other sections.',
      body: { name: { type: 'string' }, projectId: { type: 'string' } },
      bodyExample: { name: 'Books', projectId: 'PROJECT_ID' },
      returns: 'Section (201)',
    },
  },
  '/labels': { get: { summary: 'Labels', returns: '{ labels: Label[] }' } },
  '/filters': { get: { summary: 'Saved filters', returns: '{ filters: Filter[] }' } },
  '/productivity': {
    get: { summary: 'Goals, recent completions by day and week, karma', returns: 'Productivity' },
  },
  '/search': {
    get: {
      summary: 'Search completed tasks and archived projects (full text)',
      params: [{ name: 'q', in: 'query', description: 'Words to find (prefix match).', required: true }],
      returns: '{ tasks: Task[], projects: Project[] }',
    },
  },
  '/sync': {
    post: {
      summary: 'Sync protocol (what the apps use)',
      description:
        'Body `{ syncToken, commands: [{ type, uuid, tempId?, args }] }`. Returns changes since `syncToken` (`"*"` = everything) and a status per command. Command types and their arguments are in packages/sync/src/commands.ts.',
      returns: 'SyncResponse',
    },
  },
};

export function openApiSpec(serverUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [p, ops] of Object.entries(OPERATIONS)) {
    paths[p] = {};
    for (const [method, op] of Object.entries(ops)) {
      paths[p]![method] = {
        summary: op.summary,
        ...(op.description ? { description: op.description } : {}),
        parameters: (op.params ?? []).map((x) => ({
          name: x.name,
          in: x.in,
          required: x.required ?? x.in === 'path',
          description: x.description,
          schema: { type: 'string' },
        })),
        ...(op.body
          ? {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: op.body },
                    ...(op.bodyExample ? { example: op.bodyExample } : {}),
                  },
                },
              },
            }
          : {}),
        responses: { default: { description: op.returns } },
      };
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Todontist API',
      version: '1',
      description:
        'Authenticate with a personal API token from Settings › Integrations: `Authorization: Bearer tdt_…`. Behind Cloudflare Access, also send an Access service token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`). Errors are `{ error: string }` with a 4xx status.',
    },
    servers: [{ url: serverUrl }],
    security: [{ bearer: [] }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    paths,
    'x-webhook-events': WEBHOOK_EVENTS,
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const md = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

export function docsPage(base: string): string {
  const sections = Object.entries(OPERATIONS)
    .flatMap(([p, ops]) =>
      Object.entries(ops).map(([method, op]) => {
        const params = (op.params ?? [])
          .map(
            (x) =>
              `<li><code>${esc(x.name)}</code> <small>(${x.in}${x.required ? ', required' : ''})</small> ${md(x.description)}</li>`,
          )
          .join('');
        const body = op.body
          ? `<p class="k">Body (JSON)</p><ul>${Object.entries(op.body)
              .map(
                ([k, v]) =>
                  `<li><code>${esc(k)}</code> ${md(String((v as { description?: string }).description ?? ''))}</li>`,
              )
              .join('')}</ul>`
          : '';
        const example = `curl ${method === 'get' ? '' : `-X ${method.toUpperCase()} `}"${base}${p.replace('{id}', 'TASK_ID')}" \\\n  -H "Authorization: Bearer $TODONTIST_TOKEN"${
          op.bodyExample
            ? ` \\\n  -H "content-type: application/json" \\\n  -d '${JSON.stringify(op.bodyExample)}'`
            : ''
        }`;
        return `<section><h2><span class="m ${method}">${method.toUpperCase()}</span> <code>${esc(p)}</code></h2>
<p>${md(op.summary)}${op.description ? ` — ${md(op.description)}` : ''}</p>
${params ? `<p class="k">Parameters</p><ul>${params}</ul>` : ''}${body}
<p class="k">Returns</p><p><code>${esc(op.returns)}</code></p>
<pre>${esc(example)}</pre></section>`;
      }),
    )
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Todontist API</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:0 auto;padding:24px;color:#222;background:#faf9f6}
h1{font-size:1.6rem}h2{font-size:1.05rem;margin:0 0 4px}section{border-top:1px solid #ddd;padding:16px 0}
code,pre{font:13px ui-monospace,monospace}pre{background:#20262a;color:#e8ece9;padding:10px 12px;border-radius:8px;overflow:auto}
.m{display:inline-block;min-width:58px;text-align:center;border-radius:5px;color:#fff;font-size:.75rem;padding:1px 6px;margin-right:4px}
.get{background:#2f6fd0}.post{background:#2f8f5e}.patch{background:#b8862b}.delete{background:#c2413b}
.k{font-weight:600;margin:8px 0 2px;font-size:.85rem;color:#555}ul{margin:2px 0}small{color:#666}
@media (prefers-color-scheme:dark){body{background:#161817;color:#e6e6e3}section{border-color:#333}.k,small{color:#aaa}}
</style></head><body>
<h1>Todontist API</h1>
<p>Base URL <code>${esc(base)}</code>. Create a token in <b>Settings › Integrations › API tokens</b> and send it as
<code>Authorization: Bearer tdt_…</code>. Behind Cloudflare Access, add an Access service token
(<code>CF-Access-Client-Id</code>, <code>CF-Access-Client-Secret</code>). Errors are <code>{"error": "…"}</code> with a 4xx status.
Machine-readable: <a href="${esc(base)}/openapi.json">openapi.json</a>.</p>
<p>Webhooks (Settings › Integrations) POST <code>{ webhookId, event, eventDate, objectType, objectId, projectId, changes, data }</code>,
signed with <code>X-Todontist-Signature: sha256=HMAC(secret, body)</code>. Events: ${WEBHOOK_EVENTS.map((e) => `<code>${e}</code>`).join(', ')}.</p>
${sections}
</body></html>`;
}

export function docsRoutes(appUrl: string | null) {
  const api = new Hono<AccessEnv>();
  const base = (reqUrl: string) => `${(appUrl ?? new URL(reqUrl).origin).replace(/\/$/, '')}/api/v1`;
  api.get('/openapi.json', (c) => c.json(openApiSpec(base(c.req.url))));
  api.get('/docs', (c) => c.html(docsPage(base(c.req.url))));
  return api;
}
