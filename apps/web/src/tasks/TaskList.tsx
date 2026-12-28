/**
 * Task lists. Groups (sections, days…) of task trees, rendered flat (depth = indentation) so dnd-kit
 * can sort them: drag up/down to reorder, across a section header to change section, sideways to
 * nest or un-nest, onto a sidebar project to move. Inline add, inline edit, focus, multi-select,
 * hover actions and the context menu live here too.
 */
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  compareKeys,
  isUncompletable,
  keyAfter,
  keyBefore,
  keyBetween,
  keysAfter,
  LIMITS,
  type Id,
  type Section,
  type Task,
} from '@todontist/core';
import type { NewCommand } from '@todontist/client';
import {
  completeTasks,
  copyText,
  moveTasks,
  run,
  state,
  subtreeHeight,
  toggleCollapsed,
} from '../actions.js';
import { client, useDataSelector, useNow } from '../data.js';
import { useSwipe } from './swipe.js';
import {
  INDENT_PX,
  isTouchContextMenu,
  registerList,
  useDrag,
  useProjection,
  type DragData,
  type FlatItem,
  type Projection,
} from '../dnd.js';
import { plainText } from '../markdown.js';
import { absoluteUrl, openTask } from '../router.js';
import {
  focusTask,
  getSelection,
  rangeSelect,
  setEditing,
  targetIds,
  toggleSelect,
  useTaskSelection,
} from '../selection.js';
import { confirmDialog, promptDialog } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { Menu, useAnchor, type MenuEntry } from '../ui/popover.js';
import { showToast } from '../ui/toast.js';
import type { QuickAddDefaults } from '../ui-state.js';
import type { DropTarget } from '../views/arrange.js';
import { dropCommands, sameTarget } from '../views/drop.js';
import { sectionLimitReached } from '../shell/ProjectEditor.js';
import { addCommands } from './add.js';
import { taskCounts } from './counts.js';
import { addFileTasks, addLines } from './QuickAddModal.js';
import { TaskEditor, type EditorSubmit } from './TaskEditor.js';
import {
  keyNextTo,
  menuTargets,
  openTaskPopover,
  requestInlineAdd,
  useInlineAddRequest,
} from './TaskMenu.js';
import { ProjectCrumb, TaskCheckbox, TaskChips, TaskContent, type RowOptions } from './TaskRow.js';

export interface ListNode {
  task: Task;
  children: ListNode[];
  /** A future occurrence of a recurring task (its date) rather than the task itself. */
  occurrence?: string;
}

export interface TaskGroup {
  key: string;
  title?: ReactNode;
  section?: Section | null;
  tasks: ListNode[];
  /** Where "Add task" in this group puts the new task. */
  addDefaults?: QuickAddDefaults;
  /** What a task dropped into this group from another group gets (a date, a priority…). */
  drop?: DropTarget | null;
}

/**
 * project: manual order, sections and sub-tasks (projects, Inbox, sub-task lists)
 * day: flat manual day order (Today)
 * static: no reordering (labels, filters, search, Upcoming for now); drag still moves to projects
 */
export type ListMode = 'project' | 'day' | 'static';

type HeaderRow = { type: 'header'; id: string; group: TaskGroup; groupId: string | null };
type TaskRowData = {
  type: 'task';
  id: string;
  task: Task;
  depth: number;
  parentId: Id | null;
  hasKids: boolean;
  occurrence?: string;
  group: TaskGroup;
};
type Row = HeaderRow | TaskRowData;

interface AddAt {
  groupKey: string;
  /** Insert after this task (and its sub-tasks) / before it / as its last child. */
  afterId?: Id;
  beforeId?: Id;
  parentId?: Id;
  top?: boolean;
}

const headerId = (listId: string, key: string) => `hdr:${listId}:${key}`;
const realId = (rowId: string) => rowId.split('@')[0]!;

function flatten(listId: string, groups: TaskGroup[], skipChildrenOf: string | null): Row[] {
  const rows: Row[] = [];
  groups.forEach((g, gi) => {
    if (g.section || g.title || gi > 0)
      rows.push({ type: 'header', id: headerId(listId, g.key), group: g, groupId: g.section?.id ?? g.key });
    if (g.section?.isCollapsed) return;
    const walk = (nodes: ListNode[], depth: number, parentId: Id | null) => {
      for (const n of nodes) {
        const id = n.occurrence ? `${n.task.id}@${n.occurrence}` : n.task.id;
        rows.push({
          type: 'task',
          id,
          task: n.task,
          depth,
          parentId,
          hasKids: n.children.length > 0,
          occurrence: n.occurrence,
          group: g,
        });
        if (n.task.isCollapsed || id === skipChildrenOf) continue;
        walk(n.children, depth + 1, n.task.id);
      }
    };
    walk(g.tasks, 0, null);
  });
  return rows;
}

const toFlat = (rows: Row[]): FlatItem[] =>
  rows.map((r) =>
    r.type === 'header'
      ? { id: r.id, kind: 'header', depth: 0, parentId: null, group: r.groupId }
      : { id: r.id, kind: 'item', depth: r.depth, parentId: r.parentId },
  );

function depthOfTask(id: Id): number {
  let d = 0;
  let t = state().tasks[id];
  while (t) {
    d++;
    t = t.parentId ? state().tasks[t.parentId] : undefined;
  }
  return d;
}

export function TaskList({
  listId,
  groups,
  options = {},
  mode = 'static',
  rootParentId,
  emptyGroupsHidden = false,
}: {
  listId: string;
  groups: TaskGroup[];
  options?: RowOptions;
  mode?: ListMode;
  /** Sub-task lists: top-level rows are children of this task. */
  rootParentId?: Id;
  emptyGroupsHidden?: boolean;
}) {
  const visibleGroups = useMemo(
    () => (emptyGroupsHidden ? groups.filter((g) => g.tasks.length) : groups),
    [groups, emptyGroupsHidden],
  );
  const proj = useProjection(listId);
  const drag = useDrag();
  const activeRow = drag.data?.listId === listId ? drag.activeId : null;
  const rows = useMemo(() => flatten(listId, visibleGroups, activeRow), [listId, visibleGroups, activeRow]);
  const [adding, setAdding] = useState<AddAt | null>(null);
  // Bumped each time "Add task" is opened (not when Enter keeps it open), so the editor mounts afresh:
  // empty and focused, also when it moves from one section to another.
  const [addSeq, setAddSeq] = useState(0);
  const openAdd = useCallback((at: AddAt) => {
    setAdding(at);
    setAddSeq((n) => n + 1);
  }, []);

  // The drop handler reads the latest groups through a ref.
  const latest = useRef({ groups: visibleGroups, mode, rootParentId });
  latest.current = { groups: visibleGroups, mode, rootParentId };
  useEffect(
    () =>
      registerList(listId, {
        items: (activeId) => toFlat(flatten(listId, latest.current.groups, activeId)),
        maxDepth: rootParentId
          ? Math.max(0, LIMITS.maxSubtaskDepth - depthOfTask(rootParentId))
          : LIMITS.maxSubtaskDepth,
        nesting: mode === 'project',
        subtreeHeight: (id) => subtreeHeight(realId(id)),
        onDrop: (id, p) => onDrop(id, p, latest.current),
        onDropOnProject: (id, projectId) => moveTasks(menuTargets(realId(id)), { projectId }),
      }),
    [listId, mode, rootParentId],
  );

  // "Add task above/below", "Add sub-task", A / Shift+A.
  const req = useInlineAddRequest();
  useEffect(() => {
    if (!req) return;
    if (req.afterId || req.beforeId || req.parentId) {
      const anchorId = req.afterId ?? req.beforeId ?? req.parentId!;
      const row = rows.find((r) => r.type === 'task' && r.id === anchorId);
      if (!row) return;
      openAdd({
        groupKey: row.group.key,
        afterId: req.afterId,
        beforeId: req.beforeId,
        parentId: req.parentId,
      });
    } else {
      const addable = visibleGroups.find((g) => g.addDefaults);
      const first = document.querySelector<HTMLElement>('#main [data-can-add]');
      if (first?.dataset.listId !== listId || !addable) return;
      openAdd({ groupKey: addable.key, top: !!req.top });
    }
    requestInlineAdd(null);
  }, [req, rows, visibleGroups, listId, openAdd]);

  const canAdd = visibleGroups.some((g) => g.addDefaults);
  const pos = adding ? editorPosition(rows, visibleGroups, adding) : null;

  const editor = (g: TaskGroup, depth: number) => (
    <li key={`inline-add:${addSeq}`} className="inline-add" style={{ paddingLeft: depth * INDENT_PX }}>
      <InlineAdd group={g} at={adding!} onDone={setAdding} />
    </li>
  );
  const addButton = (g: TaskGroup) => (
    <li key={`add:${g.key}`} className="add-row">
      <button type="button" className="add-task-btn" onClick={() => openAdd({ groupKey: g.key })}>
        <Icon name="plus" size={16} />
        Add task
      </button>
    </li>
  );
  const groupEnd = (g: TaskGroup): ReactNode => {
    if (g.section?.isCollapsed) return null;
    if (pos && pos.index === -1 && pos.group.key === g.key) return editor(g, pos.depth);
    if (g.addDefaults && !(adding && adding.groupKey === g.key)) return addButton(g);
    return null;
  };

  // Long lists (big projects, searches with thousands of hits) draw in chunks as you scroll:
  // drawing every row at once froze the page for seconds.
  const [limit, setLimit] = useState(ROW_CHUNK);
  useEffect(() => setLimit(ROW_CHUNK), [listId]);
  useEffect(() => {
    const all = () => setLimit(Infinity);
    window.addEventListener('beforeprint', all);
    return () => window.removeEventListener('beforeprint', all);
  }, []);
  const shown = Math.max(limit, pos ? pos.index + 1 : 0);
  const more = rows.length - shown;

  const out: ReactNode[] = [];
  // A leading group without a header and without rows (e.g. a project with tasks only in sections).
  const lead = visibleGroups[0];
  if (lead && !rows.some((r) => r.group === lead)) out.push(groupEnd(lead));
  const sectionLines = mode === 'project' && !rootParentId && !drag.activeId;
  const projectId = visibleGroups[0]?.addDefaults?.projectId;
  const sectionLine = (before: Section | null, after: Section | null) =>
    sectionLines && projectId ? (
      <AddSectionLine
        key={`addsec:${before?.id ?? 'start'}`}
        projectId={projectId}
        before={before}
        after={after}
      />
    ) : null;
  rows.forEach((r, i) => {
    if (i >= shown) return;
    if (pos && pos.index === i) out.push(editor(pos.group, pos.depth));
    if (r.type === 'header' && r.group.section) {
      const gi = visibleGroups.indexOf(r.group);
      out.push(sectionLine(visibleGroups[gi - 1]?.section ?? null, r.group.section));
    }
    if (r.type === 'header') out.push(<GroupHeader key={r.id} row={r} listId={listId} rows={rows} />);
    else {
      const depth = proj && proj.activeId === r.id ? proj.projection.depth : r.depth;
      out.push(<TaskRowItem key={r.id} row={r} depth={depth} listId={listId} options={options} />);
    }
    const next = rows[i + 1];
    if (!next || next.group !== r.group) out.push(groupEnd(r.group));
  });

  const lastSection = visibleGroups.at(-1)?.section;
  if (more > 0)
    out.push(<ShowMore key="show-more" count={more} onMore={() => setLimit(shown + ROW_CHUNK)} />);
  else if (lastSection) out.push(sectionLine(lastSection, null));

  return (
    <div className="task-list" data-list-id={listId} data-can-add={canAdd ? '' : undefined}>
      <SortableContext
        id={listId}
        items={(more > 0 ? rows.slice(0, shown) : rows).map((r) => r.id)}
        strategy={
          mode === 'static' && !visibleGroups.some((g) => g.drop) ? () => null : verticalListSortingStrategy
        }
      >
        <ul className="tasks" role="tree" aria-label="Tasks" aria-multiselectable="true">
          {out}
        </ul>
      </SortableContext>
    </div>
  );
}

function editorPosition(
  rows: Row[],
  groups: TaskGroup[],
  at: AddAt,
): { index: number; group: TaskGroup; depth: number } | null {
  const anchor = at.afterId ?? at.beforeId ?? at.parentId;
  if (anchor) {
    const real = client.resolveId(anchor);
    const i = rows.findIndex((r) => r.type === 'task' && r.task.id === real && !r.occurrence);
    const r = rows[i];
    if (!r || r.type !== 'task') {
      const g = groups.find((x) => x.key === at.groupKey);
      return g ? { index: -1, group: g, depth: 0 } : null;
    }
    if (at.beforeId) return { index: i, group: r.group, depth: r.depth };
    // After the anchor's sub-tree; a new sub-task goes one level deeper.
    let j = i + 1;
    while (j < rows.length) {
      const x = rows[j]!;
      if (x.type !== 'task' || x.depth <= r.depth) break;
      j++;
    }
    const depth = at.parentId ? r.depth + 1 : r.depth;
    const inGroup = j < rows.length && rows[j]!.group === r.group;
    return { index: inGroup ? j : -1, group: r.group, depth };
  }
  const group = groups.find((g) => g.key === at.groupKey);
  if (!group) return null;
  if (at.top) {
    const first = rows.findIndex((r) => r.group === group && r.type === 'task');
    if (first >= 0) return { index: first, group, depth: 0 };
  }
  return { index: -1, group, depth: 0 };
}

// ── Drop ──────────────────────────────────────────────────────────────────

function onDrop(
  rowId: string,
  p: Projection,
  ctx: { groups: TaskGroup[]; mode: ListMode; rootParentId?: Id },
) {
  const id = realId(rowId);
  const s = state();
  const t = s.tasks[id];
  if (!t) return;

  // Rows before the first header belong to the first group; header group ids are section ids or keys.
  const toGroup =
    p.group === null ? ctx.groups[0] : ctx.groups.find((g) => (g.section?.id ?? g.key) === p.group);
  const fromGroup = ctx.groups.find((g) => g.tasks.some((n) => n.task.id === id && !n.occurrence));
  const cmds: NewCommand[] = [];
  const crossGroup = !!toGroup && !!fromGroup && toGroup !== fromGroup && ctx.mode !== 'project';
  if (crossGroup) {
    if (!toGroup.drop || sameTarget(toGroup.drop, fromGroup.drop ?? null)) return;
    cmds.push(...dropCommands(t, toGroup.drop, fromGroup.drop ?? null));
  }

  if (ctx.mode === 'static') {
    if (cmds.length) run(cmds, { toast: 'Task updated' });
    return;
  }

  if (ctx.mode === 'day') {
    // New order of the target group; every task in it gets a day order key so the order sticks.
    const ids = (toGroup ?? ctx.groups[0]!).tasks
      .filter((n) => !n.occurrence)
      .map((n) => n.task.id)
      .filter((x) => x !== id);
    const at = p.beforeId
      ? ids.indexOf(realId(p.beforeId)) + 1
      : p.afterId
        ? ids.indexOf(realId(p.afterId))
        : ids.length;
    ids.splice(Math.max(0, at), 0, id);
    const keys = keysAfter(null, ids.length);
    cmds.push(
      ...ids.map((x, i) => ({ type: 'task_update', args: { id: x, dayOrderKey: keys[i]! } }) as NewCommand),
    );
    run(cmds, { toast: crossGroup ? 'Rescheduled' : false });
    return;
  }

  const before = p.beforeId ? s.tasks[realId(p.beforeId)] : null;
  const after = p.afterId ? s.tasks[realId(p.afterId)] : null;
  const orderKey = keyBetween(before?.orderKey ?? null, after?.orderKey ?? null);
  const parentId = p.parentId ?? ctx.rootParentId ?? null;
  const sectionId = parentId ? (s.tasks[parentId]?.sectionId ?? null) : (toGroup?.section?.id ?? null);
  const samePlace = t.parentId === parentId && (parentId !== null || t.sectionId === sectionId);
  if (samePlace) {
    if (t.orderKey !== orderKey) run({ type: 'task_update', args: { id, orderKey } }, { toast: false });
    return;
  }
  const dest = parentId ? { parentId } : sectionId ? { sectionId } : { projectId: t.projectId };
  run({ type: 'task_move', args: { id, ...dest, orderKey } } as NewCommand, { toast: 'Task moved' });
}

// ── Group header ──────────────────────────────────────────────────────────

const ROW_CHUNK = 200;

/** Draws the next chunk when it scrolls near the viewport (or on click, for keyboard users). */
function ShowMore({ count, onMore }: { count: number; onMore: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && latest.current(), {
      rootMargin: '1200px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [count]);
  return (
    <li ref={ref} className="show-more" role="none">
      <button type="button" className="btn" onClick={onMore}>
        Show {count.toLocaleString()} more
      </button>
    </li>
  );
}

function GroupHeader({ row, listId, rows }: { row: HeaderRow; listId: string; rows: Row[] }) {
  const g = row.group;
  const section = g.section;
  const sortable = useSortable({
    id: row.id,
    disabled: { draggable: true, droppable: false },
    data: {
      kind: 'task',
      listId,
      label: section?.name ?? (typeof g.title === 'string' ? g.title : 'this group'),
    } satisfies DragData,
  });
  const menu = useAnchor();
  const move = useAnchor();
  const btn = useRef<HTMLButtonElement>(null);
  const count = rows.filter((r) => r.type === 'task' && r.group === g).length;
  const collapsed = section?.isCollapsed ?? false;
  return (
    <li
      ref={sortable.setNodeRef}
      className="group-head-row"
      data-group-key={g.key}
      id={section ? `section-${section.id}` : undefined}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      <header className="group-head">
        {section ? (
          <>
            <button
              type="button"
              className="group-toggle"
              aria-expanded={!collapsed}
              onClick={() =>
                run(
                  { type: 'section_update', args: { id: section.id, isCollapsed: !collapsed } },
                  { toast: false, undo: false },
                )
              }
            >
              <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={16} />
              <h2>{section.name}</h2>
              <span className="group-count">{collapsed ? '' : count || ''}</span>
            </button>
            <button
              ref={btn}
              type="button"
              className="icon-btn group-menu-btn"
              aria-label={`${section.name} actions`}
              onClick={menu.toggle}
            >
              <Icon name="dots" size={16} />
            </button>
            {menu.anchor && (
              <Menu
                anchor={menu.anchor}
                onClose={menu.close}
                label="Section actions"
                items={sectionMenu(section, () => btn.current && move.open(btn.current))}
              />
            )}
            {move.anchor && (
              <Menu
                anchor={move.anchor}
                onClose={move.close}
                label="Move section to"
                items={moveSectionItems(section)}
              />
            )}
          </>
        ) : (
          <h2>{g.title}</h2>
        )}
      </header>
      {section?.description && !collapsed && <p className="section-desc">{section.description}</p>}
    </li>
  );
}

export function sectionMenu(section: Section, openMove: () => void): MenuEntry[] {
  return [
    {
      label: 'Rename',
      icon: 'edit',
      onSelect: async () => {
        const name = await promptDialog({ title: 'Rename section', label: 'Name', initial: section.name });
        if (name && name !== section.name) run({ type: 'section_update', args: { id: section.id, name } });
      },
    },
    {
      label: section.description ? 'Edit description' : 'Add description',
      icon: 'description',
      onSelect: async () => {
        const description = await promptDialog({
          title: 'Section description',
          label: 'Description',
          initial: section.description,
          allowEmpty: true,
        });
        if (description !== null && description !== section.description)
          run({ type: 'section_update', args: { id: section.id, description } });
      },
    },
    { label: 'Move to…', icon: 'move', onSelect: () => requestAnimationFrame(openMove) },
    {
      label: 'Duplicate',
      icon: 'copy',
      onSelect: () => run({ type: 'section_duplicate', args: { id: section.id } }),
    },
    {
      label: 'Copy link',
      icon: 'link',
      onSelect: () =>
        void copyText(
          `${absoluteUrl({ name: 'project', id: section.projectId })}#section-${section.id}`,
          'Link copied',
        ),
    },
    {
      label: 'Archive',
      icon: 'archive',
      onSelect: () => run({ type: 'section_archive', args: { id: section.id } }),
    },
    {
      label: 'Delete',
      icon: 'trash',
      danger: true,
      onSelect: async () => {
        const ok = await confirmDialog({
          title: 'Delete section?',
          body: (
            <>
              <strong>{section.name}</strong> will be deleted with all its tasks.
            </>
          ),
          confirmLabel: 'Delete',
          danger: true,
        });
        if (ok) run({ type: 'section_delete', args: { id: section.id } });
      },
    },
  ];
}

export function moveSectionItems(section: Section): MenuEntry[] {
  const projects = Object.values(state().projects)
    .filter((p) => !p.isArchived && p.id !== section.projectId)
    .sort((a, b) => Number(b.isInbox) - Number(a.isInbox) || compareKeys(a.orderKey, b.orderKey));
  if (!projects.length) return [{ label: 'No other projects', disabled: true, onSelect: () => {} }];
  return projects.map((p) => ({
    label: p.isInbox ? 'Inbox' : p.name,
    icon: p.isInbox ? 'inbox' : 'project',
    onSelect: () =>
      run(
        { type: 'section_move', args: { id: section.id, projectId: p.id } },
        { toast: `Moved to ${p.name}` },
      ),
  }));
}

/** The hover line between sections: "Add section" right there. */
function AddSectionLine({
  projectId,
  before,
  after,
}: {
  projectId: Id;
  before: Section | null;
  after: Section | null;
}) {
  return (
    <li className="add-section-line" role="presentation">
      <button
        type="button"
        onClick={async () => {
          const name = await promptDialog({
            title: 'Add section',
            label: 'Section name',
            confirmLabel: 'Add',
          });
          if (!name || sectionLimitReached(projectId)) return;
          const orderKey = keyBetween(before?.orderKey ?? null, after?.orderKey ?? null);
          run({ type: 'section_add', args: { projectId, name, orderKey } }, { toast: false });
        }}
      >
        <span>Add section</span>
      </button>
    </li>
  );
}

// ── Inline add ────────────────────────────────────────────────────────────

function InlineAdd({
  group,
  at,
  onDone,
}: {
  group: TaskGroup;
  at: AddAt;
  onDone: (next: AddAt | null) => void;
}) {
  const placeFor = (): { defaults: QuickAddDefaults; orderKey?: string } => {
    const base = group.addDefaults ?? {};
    const anchor = at.afterId ?? at.beforeId;
    if (anchor) {
      const k = keyNextTo(client.resolveId(anchor), at.afterId ? 'after' : 'before');
      if (k)
        return {
          defaults: {
            ...base,
            projectId: k.place.projectId,
            sectionId: k.place.sectionId,
            ...(k.place.parentId ? { parentId: k.place.parentId } : {}),
          },
          orderKey: k.orderKey,
        };
    }
    if (at.parentId) {
      const pid = client.resolveId(at.parentId);
      const kids = Object.values(state().tasks)
        .filter((t) => t.parentId === pid && !t.checked)
        .map((t) => t.orderKey)
        .sort();
      return { defaults: { ...base, parentId: pid }, orderKey: keyAfter(kids.at(-1)) };
    }
    if (at.top)
      return { defaults: base, orderKey: keyBefore(group.tasks.map((n) => n.task.orderKey).sort()[0]) };
    return { defaults: base };
  };

  const submit = ({ parsed, description }: EditorSubmit) => {
    const { defaults, orderKey } = placeFor();
    const r = addCommands(parsed, state(), { defaults, orderKey, description });
    if (!r) return;
    run(r.commands, { toast: false });
    // Keep adding right below the new task.
    onDone({ groupKey: group.key, afterId: r.taskId });
  };

  return (
    <TaskEditor
      defaults={placeFor().defaults}
      keepOpen
      onSubmit={submit}
      onCancel={() => onDone(null)}
      onPasteLines={(lines) => {
        addLines(lines, placeFor().defaults);
        onDone(null);
      }}
      onPasteFiles={(files) => {
        void addFileTasks(files, placeFor().defaults);
        onDone(null);
      }}
    />
  );
}

// ── Row ───────────────────────────────────────────────────────────────────

/** Rows only draw again when something they show changed (the list builds new `row` objects each time). */
const TaskRowItem = memo(TaskRowView, (a, b) => {
  const x = a.row;
  const y = b.row;
  return (
    x.task === y.task &&
    x.id === y.id &&
    x.hasKids === y.hasKids &&
    x.occurrence === y.occurrence &&
    a.depth === b.depth &&
    a.listId === b.listId &&
    a.options.showProject === b.options.showProject &&
    a.options.hideDate === b.options.hideDate
  );
});

function TaskRowView({
  row,
  depth,
  listId,
  options,
}: {
  row: TaskRowData;
  depth: number;
  listId: string;
  options: RowOptions;
}) {
  const t = row.task;
  const settings = useDataSelector((d) => d.state.settings);
  const comments = useDataSelector((d) => taskCounts(d.state).comments.get(t.id) ?? 0);
  const subtasks = useDataSelector((d) => taskCounts(d.state).children.get(t.id)?.join('/') ?? null);
  const now = useNow();
  const sel = useTaskSelection(t.id);
  const [completing, setCompleting] = useState(false);
  const sortable = useSortable({
    id: row.id,
    disabled: !!row.occurrence,
    data: { kind: 'task', listId, label: plainText(t.content) } satisfies DragData,
  });
  const isOcc = !!row.occurrence;
  const rowRef = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ complete: () => void }>({ complete: () => {} });
  useSwipe(
    rowRef,
    {
      onRight: () => swipe.current.complete(),
      onLeft: (el) => {
        focusTask(t.id);
        openTaskPopover('schedule', el, [t.id]);
      },
    },
    !isOcc && !t.checked && !sel.editing,
  );
  const focused = !isOcc && sel.focused;
  const selected = !isOcc && sel.selected;

  if (sel.editing && !isOcc) {
    return (
      <li className="inline-edit" style={{ paddingLeft: depth * INDENT_PX }}>
        <TaskEditor
          initialText={t.content}
          initialDescription={t.description}
          submitLabel="Save"
          onCancel={() => {
            setEditing(null);
            requestAnimationFrame(() => focusTask(t.id, { domFocus: true }));
          }}
          onSubmit={(r) => {
            saveEdit(t, r);
            setEditing(null);
            requestAnimationFrame(() => focusTask(t.id, { domFocus: true }));
          }}
        />
      </li>
    );
  }

  const onClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button')) return;
    if (isOcc) return openTask(t.id);
    if (e.metaKey || e.ctrlKey) return toggleSelect(t.id);
    if (e.shiftKey) return rangeSelect(t.id);
    if (getSelection().selected.size) return toggleSelect(t.id);
    focusTask(t.id);
    openTask(t.id);
  };

  const complete = (forever: boolean) => {
    if (isUncompletable(t.content)) return;
    const ids = targetIds(t.id);
    if (ids.length === 1 && !t.due?.isRecurring && !forever && !t.checked) {
      setCompleting(true);
      setTimeout(() => completeTasks([t.id]), 320);
    } else completeTasks(ids, { forever });
  };
  swipe.current.complete = () => {
    if (isUncompletable(t.content)) return;
    setCompleting(true);
    setTimeout(() => completeTasks([t.id]), 320);
  };

  const classes = [
    'task-row',
    focused && 'focused',
    selected && 'selected',
    sortable.isDragging && 'dragging',
    completing && 'completing',
    isOcc && 'occurrence',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li
      ref={sortable.setNodeRef}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={row.hasKids ? !t.isCollapsed : undefined}
      aria-selected={selected}
      className="task-li"
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      <div
        {...sortable.attributes}
        {...sortable.listeners}
        ref={rowRef}
        role="presentation"
        tabIndex={-1}
        className={classes}
        data-task-id={isOcc ? undefined : t.id}
        style={{ paddingLeft: depth * INDENT_PX }}
        onClick={onClick}
        onContextMenu={(e) => {
          if (isOcc) return;
          e.preventDefault();
          if (isTouchContextMenu(e)) return; // holding selects or drags
          focusTask(t.id);
          openTaskPopover('menu', { x: e.clientX, y: e.clientY }, menuTargets(t.id));
        }}
      >
        {row.hasKids ? (
          <button
            type="button"
            className="tree-toggle"
            aria-label={t.isCollapsed ? 'Show sub-tasks' : 'Hide sub-tasks'}
            onClick={() => toggleCollapsed(t.id)}
          >
            <Icon name={t.isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          </button>
        ) : (
          <span className="tree-toggle-space" />
        )}
        <TaskCheckbox task={t} onComplete={complete} />
        <div
          className="task-main"
          tabIndex={isOcc ? -1 : 0}
          aria-label={plainText(t.content)}
          onFocus={() => !isOcc && getSelection().focused !== t.id && focusTask(t.id)}
        >
          <TaskContent task={t} />
          {t.description && <p className="task-desc">{plainText(t.description.split('\n')[0]!)}</p>}
          <div className="task-meta">
            <TaskChips
              task={t}
              settings={settings}
              now={now}
              opts={isOcc ? { ...options, hideDate: true } : options}
              counts={{ comments, subtasks }}
            />
            {options.showProject && <ProjectCrumb task={t} />}
          </div>
        </div>
        {isOcc ? (
          <div className="row-actions row-actions-space" aria-hidden="true" />
        ) : (
          <RowActions task={t} />
        )}
      </div>
    </li>
  );
}

function RowActions({ task }: { task: Task }) {
  return (
    <div className="row-actions">
      <button
        type="button"
        className="icon-btn"
        aria-label="Edit"
        title="Edit (Ctrl+E)"
        onClick={() => setEditing(task.id)}
      >
        <Icon name="edit" size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Set date"
        title="Date (T)"
        onClick={(e) => openTaskPopover('schedule', e.currentTarget, menuTargets(task.id))}
      >
        <Icon name="calendar" size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Comments"
        title="Comments"
        onClick={() => openTask(task.id)}
      >
        <Icon name="comment" size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="More actions"
        title="More (.)"
        onClick={(e) => openTaskPopover('menu', e.currentTarget, menuTargets(task.id))}
      >
        <Icon name="dots" size={16} />
      </button>
    </div>
  );
}

/** Applies an edit: new name plus whatever Quick Add syntax was typed into it. */
export function saveEdit(t: Task, { parsed, description }: EditorSubmit): void {
  if (!parsed.content.trim()) return;
  const args: Record<string, unknown> = { id: t.id };
  const content =
    parsed.uncompletable && !parsed.content.startsWith('* ') ? `* ${parsed.content}` : parsed.content;
  if (content !== t.content) args.content = content;
  if (description !== t.description) args.description = description;
  if (parsed.due) args.due = parsed.due;
  else if (parsed.dueCleared) args.due = null;
  if (parsed.priority && parsed.priority !== t.priority) args.priority = parsed.priority;
  if (parsed.labels.length) {
    const have = new Set(t.labels.map((l) => l.toLowerCase()));
    const add = parsed.labels.filter((l) => !have.has(l.toLowerCase()));
    if (add.length) args.labels = [...t.labels, ...add];
  }
  if (parsed.deadline) args.deadline = { date: parsed.deadline };
  if (parsed.duration) args.duration = parsed.duration;
  const cmds: NewCommand[] = [];
  if (Object.keys(args).length > 1) cmds.push({ type: 'task_update', args } as NewCommand);
  if (parsed.section?.id && parsed.section.id !== t.sectionId)
    cmds.push({ type: 'task_move', args: { id: t.id, sectionId: parsed.section.id } });
  else if (parsed.project?.id && parsed.project.id !== t.projectId)
    cmds.push({ type: 'task_move', args: { id: t.id, projectId: parsed.project.id } });
  for (const rem of parsed.reminders) {
    cmds.push({
      type: 'reminder_add',
      args:
        rem.type === 'relative'
          ? { taskId: t.id, type: 'relative', minuteOffset: rem.minuteOffset }
          : { taskId: t.id, type: 'absolute', due: rem.due },
    });
  }
  if (parsed.project && !parsed.project.id)
    showToast({ message: `No project called “${parsed.project.name}”`, tone: 'error' });
  if (cmds.length) run(cmds, { toast: 'Task updated' });
}
