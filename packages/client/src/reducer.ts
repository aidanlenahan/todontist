/**
 * Optimistic reducer: applies a command to the local state the way the server will, so the UI updates
 * instantly. It doesn't enforce limits or report errors — the server is the judge, and the client
 * rebases (server state + still-pending commands) after every sync, which undoes anything rejected.
 * Mirrors apps/server/src/sync/handlers; keep the two in step.
 */
import {
  compareKeys,
  isUncompletable,
  keyAfter,
  keyBetween,
  nextDue,
  renameInFilter,
  ulid,
  type NamedKind,
  type Due,
  type Id,
  type Label,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import { applySettingsPatch, type CommandArgs, type CommandType } from '@todontist/sync';
import type { DataState, Row, TableName } from './state.js';

/** Same as the server: saved filters follow a rename unless another one keeps the old name. */
function renameFilters(d: Draft, kind: NamedKind, from: string, to: string): void {
  if (from.toLowerCase() === to.toLowerCase()) return;
  const table = kind === 'project' ? 'projects' : kind === 'section' ? 'sections' : 'labels';
  const lower = from.toLowerCase();
  if (d.all(table).filter((x) => !x.deletedAt && x.name.toLowerCase() === lower).length > 1) return;
  for (const f of d.all('filters')) {
    const query = renameInFilter(f.query, kind, from, to);
    if (query !== f.query) d.patch('filters', f.id, { query });
  }
}

/** A command before it gets a uuid. `tempId` names the object an *_add command creates. */
export type NewCommand = {
  [K in CommandType]: { type: K; args: CommandArgs<K>; tempId?: string };
}[CommandType];

export class Draft {
  readonly s: DataState;
  private copied = new Set<TableName>();
  constructor(
    base: DataState,
    readonly now: string,
  ) {
    this.s = { ...base };
  }
  get<K extends TableName>(k: K, id: Id | null | undefined): Row<K> | undefined {
    return id ? (this.s[k][id] as Row<K> | undefined) : undefined;
  }
  all<K extends TableName>(k: K): Row<K>[] {
    return Object.values(this.s[k]) as Row<K>[];
  }
  private table<K extends TableName>(k: K): Record<Id, Row<K>> {
    if (!this.copied.has(k)) {
      (this.s as unknown as Record<string, unknown>)[k] = { ...this.s[k] };
      this.copied.add(k);
    }
    return this.s[k] as Record<Id, Row<K>>;
  }
  put<K extends TableName>(k: K, row: Row<K>): void {
    this.table(k)[row.id] = row;
  }
  patch<K extends TableName>(k: K, id: Id, p: Partial<Row<K>>): void {
    const row = this.get(k, id);
    if (row) this.put(k, { ...row, ...p, updatedAt: this.now } as Row<K>);
  }
  remove(k: TableName, id: Id): void {
    if (this.s[k][id]) delete this.table(k)[id];
  }
  setSettings(settings: DataState['settings']): void {
    this.s.settings = settings;
    this.settingsChanged = true;
  }
  private settingsChanged = false;
  /** Whether anything was written (so a no-op can return the original state object). */
  get changed(): boolean {
    return this.copied.size > 0 || this.settingsChanged;
  }
}

type Handlers = {
  [K in CommandType]: (d: Draft, a: CommandArgs<K>, tempId: string) => void;
};

const owned = (d: Draft, id: Id) => ({
  id,
  ownerId: d.all('projects').find((p) => p.isInbox)?.ownerId ?? '',
  createdAt: d.now,
  updatedAt: d.now,
  deletedAt: null,
});

/** Defined keys of a patch, minus `id`. */
function fields<T extends object>(a: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) if (k !== 'id' && v !== undefined) out[k] = v;
  return out as Partial<T>;
}

function lastKey(rows: { orderKey: string }[]): string | null {
  let max: string | null = null;
  for (const r of rows) if (max === null || compareKeys(r.orderKey, max) > 0) max = r.orderKey;
  return max;
}

function keyRightAfter(rows: { id: Id; orderKey: string }[], anchor: { id: Id; orderKey: string }): string {
  const after = rows
    .filter((r) => r.id !== anchor.id && compareKeys(r.orderKey, anchor.orderKey) > 0)
    .sort((a, b) => compareKeys(a.orderKey, b.orderKey))[0];
  return keyBetween(anchor.orderKey, after?.orderKey ?? null);
}

const taskSiblings = (d: Draft, t: Pick<Task, 'projectId' | 'sectionId' | 'parentId'>) =>
  d
    .all('tasks')
    .filter((x) => x.projectId === t.projectId && x.sectionId === t.sectionId && x.parentId === t.parentId);

/** All tasks below `id`, parents first. */
export function taskDescendants(d: Draft, id: Id): Task[] {
  const out: Task[] = [];
  const all = d.all('tasks');
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const t of all) {
      if (t.parentId === cur) {
        out.push(t);
        queue.push(t.id);
      }
    }
  }
  return out;
}

function projectDescendants(d: Draft, id: Id): Project[] {
  const out: Project[] = [];
  const all = d.all('projects');
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const p of all) {
      if (p.parentId === cur) {
        out.push(p);
        queue.push(p.id);
      }
    }
  }
  return out;
}

/** Creates labels named on a task that don't exist yet (the server does the same). */
function ensureLabels(d: Draft, names: string[] | undefined): void {
  if (!names?.length) return;
  const existing = new Set(d.all('labels').map((l) => l.name.toLowerCase()));
  for (const name of names) {
    if (existing.has(name.toLowerCase())) continue;
    existing.add(name.toLowerCase());
    const label: Label = {
      ...owned(d, `local-label:${name.toLowerCase()}`),
      name,
      color: 'charcoal',
      orderKey: keyAfter(lastKey(d.all('labels'))),
      isFavorite: false,
    };
    d.put('labels', label);
  }
}

function deleteTasks(d: Draft, ids: Id[]): void {
  const set = new Set(ids);
  for (const id of ids) d.remove('tasks', id);
  for (const r of d.all('reminders')) if (set.has(r.taskId)) d.remove('reminders', r.id);
  for (const c of d.all('comments')) if (c.taskId && set.has(c.taskId)) d.remove('comments', c.id);
}

function completeTree(d: Draft, task: Task): void {
  for (const t of [task, ...taskDescendants(d, task.id)]) {
    if (!t.checked) d.patch('tasks', t.id, { checked: true, completedAt: d.now });
  }
}

function completeOccurrence(d: Draft, task: Task, due: Due, resetSubtasks: boolean): void {
  d.patch('tasks', task.id, { due });
  if (resetSubtasks) {
    for (const t of taskDescendants(d, task.id)) {
      if (t.checked) d.patch('tasks', t.id, { checked: false, completedAt: null });
    }
  }
}

function copyTaskTree(d: Draft, source: Task, rootId: Id, placement: Partial<Task>, orderKey: string): void {
  const ids = new Map<Id, Id>([[source.id, rootId]]);
  for (const t of [source, ...taskDescendants(d, source.id)]) {
    if (t.checked && t.id !== source.id) continue;
    const id = ids.get(t.id) ?? ulid();
    ids.set(t.id, id);
    const parentId = t.id === source.id ? (placement.parentId ?? t.parentId) : (ids.get(t.parentId!) ?? null);
    d.put('tasks', {
      ...t,
      ...owned(d, id),
      ...(t.id === source.id ? placement : { projectId: placement.projectId ?? t.projectId }),
      parentId,
      orderKey: t.id === source.id ? orderKey : t.orderKey,
      checked: false,
      completedAt: null,
    });
  }
}

const handlers: Handlers = {
  // ── Tasks ───────────────────────────────────────────────────────────────
  task_add(d, a, tempId) {
    const parent = d.get('tasks', a.parentId);
    const section = d.get('sections', a.sectionId);
    const projectId =
      parent?.projectId ??
      a.projectId ??
      section?.projectId ??
      d.all('projects').find((p) => p.isInbox)?.id ??
      '';
    const sectionId = parent ? parent.sectionId : (a.sectionId ?? null);
    const placement = { projectId, sectionId, parentId: parent?.id ?? null };
    ensureLabels(d, a.labels);
    const task: Task = {
      ...owned(d, tempId),
      content: a.content.trim(),
      description: a.description ?? '',
      ...placement,
      orderKey: a.orderKey ?? keyAfter(lastKey(taskSiblings(d, placement))),
      dayOrderKey: a.dayOrderKey ?? null,
      priority: a.priority ?? 4,
      labels: a.labels ?? [],
      due: (a.due as Due | null | undefined) ?? null,
      deadline: a.deadline ?? null,
      duration: a.duration ?? null,
      isCollapsed: a.isCollapsed ?? false,
      checked: false,
      completedAt: null,
    };
    d.put('tasks', task);
  },
  task_update(d, a) {
    ensureLabels(d, a.labels);
    d.patch('tasks', a.id, fields(a) as Partial<Task>);
  },
  task_move(d, a) {
    const task = d.get('tasks', a.id);
    if (!task) return;
    let placement: Pick<Task, 'projectId' | 'sectionId' | 'parentId'>;
    if (a.parentId) {
      const parent = d.get('tasks', a.parentId);
      if (!parent) return;
      placement = { projectId: parent.projectId, sectionId: parent.sectionId, parentId: parent.id };
    } else if (a.sectionId) {
      const section = d.get('sections', a.sectionId);
      if (!section) return;
      placement = { projectId: section.projectId, sectionId: section.id, parentId: null };
    } else {
      placement = { projectId: a.projectId!, sectionId: null, parentId: null };
    }
    const orderKey =
      a.orderKey ?? keyAfter(lastKey(taskSiblings(d, placement).filter((t) => t.id !== task.id)));
    d.patch('tasks', task.id, { ...placement, orderKey });
    for (const t of taskDescendants(d, task.id)) {
      d.patch('tasks', t.id, { projectId: placement.projectId, sectionId: placement.sectionId });
    }
  },
  task_delete(d, a) {
    deleteTasks(d, [a.id, ...taskDescendants(d, a.id).map((t) => t.id)]);
  },
  task_complete(d, a) {
    const task = d.get('tasks', a.id);
    if (task && !isUncompletable(task.content)) completeTree(d, task);
  },
  task_uncomplete(d, a) {
    for (let t = d.get('tasks', a.id); t; t = d.get('tasks', t.parentId)) {
      if (t.checked) d.patch('tasks', t.id, { checked: false, completedAt: null });
    }
  },
  task_close(d, a) {
    const task = d.get('tasks', a.id);
    if (!task || task.checked || isUncompletable(task.content)) return;
    if (task.due?.isRecurring) {
      const s = d.s.settings;
      let next: Due | null = null;
      try {
        next = nextDue(task.due, d.now, {
          now: d.now,
          timezone: s.timezone,
          dateFormat: s.dateFormat,
          nextWeekDay: s.nextWeekDay,
          weekendDay: s.weekendDay,
          startDay: s.startDay,
          daysOff: s.daysOff,
        });
      } catch {
        return; // the server will reject it too
      }
      if (next) return completeOccurrence(d, task, next, s.resetSubtasksOnRecur);
    }
    completeTree(d, task);
  },
  task_revert_occurrence() {
    // Only the server keeps completion history.
  },
  task_complete_occurrence(d, a) {
    const task = d.get('tasks', a.id);
    if (task && !task.checked) completeOccurrence(d, task, a.due as Due, a.resetSubtasks ?? false);
  },
  task_duplicate(d, a, tempId) {
    const task = d.get('tasks', a.id);
    if (!task) return;
    copyTaskTree(d, task, tempId, {}, keyRightAfter(taskSiblings(d, task), task));
  },

  // ── Projects ────────────────────────────────────────────────────────────
  project_add(d, a, tempId) {
    const parentId = a.parentId ?? null;
    const project: Project = {
      ...owned(d, tempId),
      name: a.name.trim(),
      color: a.color ?? 'charcoal',
      icon: a.icon ?? null,
      description: a.description ?? '',
      parentId,
      orderKey: a.orderKey ?? keyAfter(lastKey(d.all('projects').filter((p) => p.parentId === parentId))),
      isInbox: false,
      isFavorite: a.isFavorite ?? false,
      isArchived: false,
      isCollapsed: false,
      viewStyle: a.viewStyle ?? 'list',
    };
    d.put('projects', project);
  },
  project_update(d, a) {
    const before = d.get('projects', a.id);
    if (before && a.name && a.name !== before.name) renameFilters(d, 'project', before.name, a.name);
    d.patch('projects', a.id, fields(a) as Partial<Project>);
  },
  project_move(d, a) {
    const orderKey =
      a.orderKey ??
      keyAfter(lastKey(d.all('projects').filter((p) => p.parentId === a.parentId && p.id !== a.id)));
    d.patch('projects', a.id, { parentId: a.parentId, orderKey });
  },
  project_archive(d, a) {
    const p = d.get('projects', a.id);
    if (!p || p.isInbox) return;
    for (const x of [p, ...projectDescendants(d, p.id)]) d.patch('projects', x.id, { isArchived: true });
  },
  project_unarchive(d, a) {
    const p = d.get('projects', a.id);
    if (!p) return;
    for (const x of [p, ...projectDescendants(d, p.id)]) d.patch('projects', x.id, { isArchived: false });
  },
  project_delete(d, a) {
    const p = d.get('projects', a.id);
    if (!p || p.isInbox) return;
    const ids = new Set([p.id, ...projectDescendants(d, p.id).map((x) => x.id)]);
    deleteTasks(
      d,
      d
        .all('tasks')
        .filter((t) => ids.has(t.projectId))
        .map((t) => t.id),
    );
    for (const s of d.all('sections')) if (ids.has(s.projectId)) d.remove('sections', s.id);
    for (const c of d.all('comments')) if (c.projectId && ids.has(c.projectId)) d.remove('comments', c.id);
    for (const id of ids) d.remove('projects', id);
  },
  project_duplicate() {
    // Arrives with the next sync; copying a whole project locally isn't worth the complexity.
  },

  // ── Sections ────────────────────────────────────────────────────────────
  section_add(d, a, tempId) {
    const section: Section = {
      ...owned(d, tempId),
      projectId: a.projectId,
      name: a.name.trim(),
      description: a.description ?? '',
      orderKey: a.orderKey ?? keyAfter(lastKey(d.all('sections').filter((s) => s.projectId === a.projectId))),
      isCollapsed: false,
      isArchived: false,
    };
    d.put('sections', section);
  },
  section_update(d, a) {
    const before = d.get('sections', a.id);
    if (before && a.name && a.name !== before.name) renameFilters(d, 'section', before.name, a.name);
    d.patch('sections', a.id, fields(a) as Partial<Section>);
  },
  section_move(d, a) {
    d.patch('sections', a.id, {
      projectId: a.projectId,
      orderKey: keyAfter(lastKey(d.all('sections').filter((s) => s.projectId === a.projectId))),
    });
    for (const t of d.all('tasks'))
      if (t.sectionId === a.id) d.patch('tasks', t.id, { projectId: a.projectId });
  },
  section_archive(d, a) {
    d.patch('sections', a.id, { isArchived: true });
    for (const t of d.all('tasks')) {
      if (t.sectionId === a.id && !t.checked) d.patch('tasks', t.id, { checked: true, completedAt: d.now });
    }
  },
  section_unarchive(d, a) {
    d.patch('sections', a.id, { isArchived: false });
  },
  section_delete(d, a) {
    deleteTasks(
      d,
      d
        .all('tasks')
        .filter((t) => t.sectionId === a.id)
        .map((t) => t.id),
    );
    d.remove('sections', a.id);
  },
  section_duplicate() {
    // Arrives with the next sync.
  },

  // ── Labels & filters ────────────────────────────────────────────────────
  label_add(d, a, tempId) {
    const label: Label = {
      ...owned(d, tempId),
      name: a.name.trim(),
      color: a.color ?? 'charcoal',
      orderKey: a.orderKey ?? keyAfter(lastKey(d.all('labels'))),
      isFavorite: a.isFavorite ?? false,
    };
    d.put('labels', label);
  },
  label_update(d, a) {
    const label = d.get('labels', a.id);
    if (!label) return;
    if (a.name && a.name !== label.name) {
      renameFilters(d, 'label', label.name, a.name);
      const old = label.name.toLowerCase();
      for (const t of d.all('tasks')) {
        if (t.labels.some((l) => l.toLowerCase() === old)) {
          d.patch('tasks', t.id, { labels: t.labels.map((l) => (l.toLowerCase() === old ? a.name! : l)) });
        }
      }
    }
    d.patch('labels', a.id, fields(a) as Partial<Label>);
  },
  label_delete(d, a) {
    const label = d.get('labels', a.id);
    if (!label) return;
    const name = label.name.toLowerCase();
    for (const t of d.all('tasks')) {
      if (!t.checked && t.labels.some((l) => l.toLowerCase() === name)) {
        d.patch('tasks', t.id, { labels: t.labels.filter((l) => l.toLowerCase() !== name) });
      }
    }
    d.remove('labels', a.id);
  },
  filter_add(d, a, tempId) {
    d.put('filters', {
      ...owned(d, tempId),
      name: a.name.trim(),
      query: a.query.trim(),
      description: a.description ?? '',
      color: a.color ?? 'charcoal',
      orderKey: a.orderKey ?? keyAfter(lastKey(d.all('filters'))),
      isFavorite: a.isFavorite ?? false,
    });
  },
  filter_update(d, a) {
    d.patch('filters', a.id, fields(a));
  },
  filter_delete(d, a) {
    d.remove('filters', a.id);
  },

  // ── Reminders & comments ────────────────────────────────────────────────
  reminder_add(d, a, tempId) {
    d.put('reminders', {
      ...owned(d, tempId),
      taskId: a.taskId,
      type: a.type,
      due: (a.due as Due | undefined) ?? null,
      minuteOffset: a.minuteOffset ?? null,
      isUrgent: a.isUrgent ?? false,
    });
  },
  reminder_update(d, a) {
    d.patch('reminders', a.id, fields(a) as Partial<Row<'reminders'>>);
  },
  reminder_delete(d, a) {
    d.remove('reminders', a.id);
  },
  comment_add(d, a, tempId) {
    d.put('comments', {
      ...owned(d, tempId),
      taskId: a.taskId ?? null,
      projectId: a.projectId ?? null,
      content: a.content ?? '',
      attachment: a.attachment ?? null,
    });
  },
  comment_update(d, a) {
    d.patch('comments', a.id, fields(a));
  },
  comment_delete(d, a) {
    d.remove('comments', a.id);
  },

  // ── Settings & views ────────────────────────────────────────────────────
  settings_update(d, a) {
    d.setSettings(applySettingsPatch(d.s.settings, a as never));
  },
  view_options_set(d, a, tempId) {
    const existing = d.all('viewOptions').find((v) => v.viewKey === a.viewKey);
    d.put('viewOptions', {
      id: existing?.id ?? tempId,
      ownerId: existing?.ownerId ?? '',
      viewKey: a.viewKey,
      options: a.options,
      updatedAt: d.now,
      deletedAt: null,
    });
  },
  view_options_delete(d, a) {
    const existing = d.all('viewOptions').find((v) => v.viewKey === a.viewKey);
    if (existing) d.remove('viewOptions', existing.id);
  },
};

/** Applies one command; returns the new state (the input is not modified). Unknown commands are ignored. */
export function applyCommand(
  state: DataState,
  cmd: { type: string; args: unknown; tempId?: string | undefined; uuid?: string },
  now: string,
): DataState {
  const handler = handlers[cmd.type as CommandType] as
    ((d: Draft, a: unknown, tempId: string) => void) | undefined;
  if (!handler) return state;
  const d = new Draft(state, now);
  try {
    handler(d, cmd.args, cmd.tempId ?? cmd.uuid ?? ulid());
  } catch (e) {
    console.warn(`optimistic ${cmd.type} failed`, e);
    return state;
  }
  return d.changed ? d.s : state;
}
