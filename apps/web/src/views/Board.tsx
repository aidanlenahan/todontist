/**
 * Board layout: one column per group (sections, days, priorities…), cards for top-level tasks.
 * Cards drag between columns (the column's drop target applies: section, date, priority, label…)
 * and, where the order is manual, within a column. Section columns can be dragged, collapsed and
 * added.
 */
import { useDroppable } from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  isUncompletable,
  keyBetween,
  keysAfter,
  type Id,
  type Project,
  type Section,
  type Task,
} from '@todontist/core';
import type { NewCommand } from '@todontist/client';
import { completeTasks, moveTasks, run, state } from '../actions.js';
import { useData, useNow } from '../data.js';
import { isTouchContextMenu, registerList, useDrag, type DragData, type Projection } from '../dnd.js';
import { colorHex } from '../format.js';
import { plainText } from '../markdown.js';
import { openTask } from '../router.js';
import { focusTask, getSelection, rangeSelect, targetIds, toggleSelect, useSelection } from '../selection.js';
import { sectionLimitReached } from '../shell/ProjectEditor.js';
import { promptDialog } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { Menu, useAnchor } from '../ui/popover.js';
import type { QuickAddDefaults } from '../ui-state.js';
import { addCommands } from '../tasks/add.js';
import { taskCounts } from '../tasks/counts.js';
import { moveSectionItems, sectionMenu } from '../tasks/TaskList.js';
import { menuTargets, openTaskPopover } from '../tasks/TaskMenu.js';
import { TaskEditor, type EditorSubmit } from '../tasks/TaskEditor.js';
import { ProjectCrumb, TaskCheckbox, TaskChips, TaskContent, type RowOptions } from '../tasks/TaskRow.js';
import { boardProjection, cardId, cardsOf, colDropId, parseCard, type Bucket } from './arrange.js';
import { CompletedRow } from './Layout.js';
import { dropCommands, sameTarget } from './drop.js';

/** project: manual order (orderKey); day: day order (Today, Upcoming); none: sorted, no reordering. */
export type BoardReorder = 'project' | 'day' | 'none';

export function Board({
  boardId,
  columns,
  reorder,
  rowOptions,
  project,
  sections,
  addDefaults,
  completed,
}: {
  boardId: string;
  columns: Bucket[];
  reorder: BoardReorder;
  rowOptions: RowOptions;
  project?: Project;
  sections?: Section[];
  addDefaults?: QuickAddDefaults;
  completed: Task[];
}) {
  const latest = useRef({ columns, reorder });
  latest.current = { columns, reorder };
  const drag = useDrag();
  const [collapsedLocal, setCollapsedLocal] = useState<Set<string>>(new Set());

  useEffect(
    () =>
      registerList(boardId, {
        items: () => [],
        maxDepth: 0,
        nesting: false,
        project: (a, o) => boardProjection(latest.current.columns, boardId, a, o),
        onDrop: (id, p) => onBoardDrop(id, p, latest.current.columns, latest.current.reorder),
        onDropOnProject: (id, projectId) => moveTasks(menuTargets(parseCard(id).task), { projectId }),
      }),
    [boardId],
  );

  // Section columns reorder by dragging their header.
  const colListId = `${boardId}:cols`;
  const sectionIds = sections?.map((s) => `colsort:${s.id}`) ?? [];
  useEffect(() => {
    if (!sections) return;
    return registerList(colListId, {
      items: () => sectionIds.map((id) => ({ id, kind: 'item' as const, depth: 0, parentId: null })),
      maxDepth: 0,
      nesting: false,
      onDrop: (id, p) => {
        const sid = id.replace(/^colsort:/, '');
        const all = state();
        const before = p.beforeId ? all.sections[p.beforeId.replace(/^colsort:/, '')] : null;
        const after = p.afterId ? all.sections[p.afterId.replace(/^colsort:/, '')] : null;
        const orderKey = keyBetween(before?.orderKey ?? null, after?.orderKey ?? null);
        run({ type: 'section_update', args: { id: sid, orderKey } }, { toast: false });
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colListId, sectionIds.join(',')]);

  // Insertion marker while a card is dragged over this board.
  let marker: { col: string; before: Id | null } | null = null;
  if (drag.activeId && drag.overId && drag.data?.listId === boardId) {
    const p = boardProjection(columns, boardId, drag.activeId, drag.overId);
    if (p?.group) marker = { col: p.group, before: p.afterId };
  }

  const toggleLocal = (key: string) =>
    setCollapsedLocal((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  return (
    <div
      className={`board ${drag.data?.listId === boardId || drag.data?.listId === colListId ? 'dragging' : ''}`}
      data-board-id={boardId}
    >
      <SortableContext id={colListId} items={sectionIds} strategy={horizontalListSortingStrategy}>
        {columns.map((c) => {
          const section = sections?.find((s) => s.id === c.key) ?? null;
          const collapsed = section ? section.isCollapsed : collapsedLocal.has(c.key);
          return (
            <Column
              key={c.key}
              boardId={boardId}
              column={c}
              section={section}
              collapsed={collapsed}
              onToggle={() =>
                section
                  ? run(
                      { type: 'section_update', args: { id: section.id, isCollapsed: !collapsed } },
                      { toast: false, undo: false },
                    )
                  : toggleLocal(c.key)
              }
              marker={marker?.col === c.key ? marker.before : undefined}
              dragging={!!drag.activeId && drag.data?.listId === boardId}
              rowOptions={rowOptions}
              addDefaults={addDefaults}
              sortableColumn={!!section}
            />
          );
        })}
      </SortableContext>
      {project && sections && (
        <div className="board-col board-add-col">
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const name = await promptDialog({
                title: 'Add section',
                label: 'Section name',
                confirmLabel: 'Add',
              });
              if (!name || sectionLimitReached(project.id)) return;
              const last = sections.at(-1);
              run(
                {
                  type: 'section_add',
                  args: { projectId: project.id, name, orderKey: keyBetween(last?.orderKey ?? null, null) },
                },
                { toast: false },
              );
            }}
          >
            <Icon name="plus" size={16} /> Add section
          </button>
        </div>
      )}
      {completed.length > 0 && (
        <section className="board-col completed-col" aria-label="Completed">
          <header className="board-col-head">
            <h2>Completed</h2>
            <span className="group-count">{completed.length}</span>
          </header>
          <ul className="board-cards tasks">
            {completed.map((t) => (
              <CompletedRow key={t.id} task={t} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function onBoardDrop(rowId: string, p: Projection, columns: Bucket[], reorder: BoardReorder) {
  const { col: fromKey, task: id } = parseCard(rowId);
  const t = state().tasks[id];
  if (!t) return;
  const from = columns.find((c) => c.key === fromKey);
  const to = columns.find((c) => c.key === p.group);
  if (!from || !to) return;
  const cmds: NewCommand[] = [];
  const moved = from !== to;
  if (moved) {
    if (!to.drop || sameTarget(to.drop, from.drop)) return;
    cmds.push(...dropCommands(t, to.drop, from.drop));
  }
  if (reorder === 'project') {
    const s = state();
    const before = p.beforeId ? s.tasks[p.beforeId] : null;
    const after = p.afterId ? s.tasks[p.afterId] : null;
    const orderKey = keyBetween(before?.orderKey ?? null, after?.orderKey ?? null);
    const move = cmds.find((c) => c.type === 'task_move');
    if (move) (move.args as { orderKey?: string }).orderKey = orderKey;
    else if (orderKey !== t.orderKey) cmds.push({ type: 'task_update', args: { id, orderKey } });
  } else if (reorder === 'day') {
    const ids = cardsOf(to)
      .map((x) => x.id)
      .filter((x) => x !== id);
    const at = p.afterId ? ids.indexOf(p.afterId) : ids.length;
    ids.splice(at < 0 ? ids.length : at, 0, id);
    const keys = keysAfter(null, ids.length);
    ids.forEach((x, i) => cmds.push({ type: 'task_update', args: { id: x, dayOrderKey: keys[i]! } }));
  }
  if (cmds.length) run(cmds, { toast: moved ? 'Task updated' : false });
}

// ── Column ────────────────────────────────────────────────────────────────

function Column({
  boardId,
  column: c,
  section,
  collapsed,
  onToggle,
  marker,
  dragging,
  rowOptions,
  addDefaults,
  sortableColumn,
}: {
  boardId: string;
  column: Bucket;
  section: Section | null;
  collapsed: boolean;
  onToggle: () => void;
  /** undefined: no marker; null: at the end; id: before that card. */
  marker: Id | null | undefined;
  dragging: boolean;
  rowOptions: RowOptions;
  addDefaults?: QuickAddDefaults;
  sortableColumn: boolean;
}) {
  const cards = cardsOf(c);
  const drop = useDroppable({
    id: colDropId(boardId, c.key),
    data: { kind: 'task', listId: boardId, label: c.title, board: true } satisfies DragData,
  });
  const sortable = useSortable({
    id: section ? `colsort:${section.id}` : `colfixed:${c.key}`,
    disabled: !sortableColumn,
    data: { kind: 'column', listId: `${boardId}:cols`, label: c.title } satisfies DragData,
  });
  const [adding, setAdding] = useState(false);
  const menu = useAnchor();
  const move = useAnchor();
  const btn = useRef<HTMLButtonElement>(null);
  const canAdd = !!(c.add || addDefaults) && c.drop !== null;
  const refuses = dragging && c.drop === null;

  return (
    <section
      ref={sortable.setNodeRef}
      className={`board-col ${collapsed ? 'collapsed' : ''} ${drop.isOver && !refuses ? 'over' : ''} ${refuses ? 'no-drop' : ''}`}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      aria-label={c.title}
      data-group-key={c.key}
      id={section ? `section-${section.id}` : undefined}
    >
      <header
        className="board-col-head"
        {...(sortableColumn ? sortable.attributes : {})}
        {...(sortableColumn ? sortable.listeners : {})}
      >
        <button
          type="button"
          className="icon-btn col-toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand ${c.title}` : `Collapse ${c.title}`}
          onClick={onToggle}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={16} />
        </button>
        {c.color && <span className="dot" style={{ background: colorHex(c.color) }} />}
        <h2>{c.title}</h2>
        <span className="group-count">{cards.length || ''}</span>
        {section && (
          <>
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
        )}
      </header>
      {!collapsed && (
        <div ref={drop.setNodeRef} className="board-col-body">
          <SortableContext
            id={`${boardId}:${c.key}`}
            items={cards.map((t) => cardId(c.key, t.id))}
            strategy={() => null}
          >
            <ul className="board-cards" role="list">
              {cards.map((t) => (
                <Card
                  key={t.id}
                  boardId={boardId}
                  colKey={c.key}
                  task={t}
                  rowOptions={rowOptions}
                  markerBefore={marker === t.id}
                />
              ))}
              {marker === null && <li className="board-marker" aria-hidden="true" />}
            </ul>
          </SortableContext>
          {adding ? (
            <ColumnAdd column={c} base={addDefaults} onDone={() => setAdding(false)} />
          ) : (
            canAdd && (
              <button type="button" className="add-task-btn" onClick={() => setAdding(true)}>
                <Icon name="plus" size={16} />
                Add task
              </button>
            )
          )}
        </div>
      )}
    </section>
  );
}

function ColumnAdd({
  column,
  base,
  onDone,
}: {
  column: Bucket;
  base?: QuickAddDefaults;
  onDone: () => void;
}) {
  const defaults = { ...base, ...column.add };
  const submit = ({ parsed, description }: EditorSubmit) => {
    const r = addCommands(parsed, state(), { defaults, description });
    if (r) run(r.commands, { toast: false });
  };
  return (
    <div className="board-add">
      <TaskEditor defaults={defaults} keepOpen onSubmit={submit} onCancel={onDone} />
    </div>
  );
}

// ── Card ──────────────────────────────────────────────────────────────────

function Card({
  boardId,
  colKey,
  task: t,
  rowOptions,
  markerBefore,
}: {
  boardId: string;
  colKey: string;
  task: Task;
  rowOptions: RowOptions;
  markerBefore: boolean;
}) {
  const { state: s } = useData();
  const now = useNow();
  const sel = useSelection();
  const sortable = useSortable({
    id: cardId(colKey, t.id),
    data: { kind: 'task', listId: boardId, label: plainText(t.content), board: true } satisfies DragData,
  });
  const counts = taskCounts(s);
  const focused = sel.focused === t.id;
  const selected = sel.selected.has(t.id);

  const onClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('a, button')) return;
    if (e.metaKey || e.ctrlKey) return toggleSelect(t.id);
    if (e.shiftKey) return rangeSelect(t.id);
    if (getSelection().selected.size) return toggleSelect(t.id);
    focusTask(t.id);
    openTask(t.id);
  };
  const complete = (forever: boolean) => {
    if (isUncompletable(t.content)) return;
    completeTasks(targetIds(t.id), { forever });
  };

  return (
    <>
      {markerBefore && <li className="board-marker" aria-hidden="true" />}
      <li ref={sortable.setNodeRef} className="board-card-li">
        <div
          {...sortable.attributes}
          {...sortable.listeners}
          role="presentation"
          tabIndex={-1}
          className={`board-card task-row ${focused ? 'focused' : ''} ${selected ? 'selected' : ''} ${sortable.isDragging ? 'dragging' : ''}`}
          data-task-id={t.id}
          onClick={onClick}
          onContextMenu={(e) => {
            e.preventDefault();
            if (isTouchContextMenu(e)) return; // holding selects or drags
            focusTask(t.id);
            openTaskPopover('menu', { x: e.clientX, y: e.clientY }, menuTargets(t.id));
          }}
        >
          <TaskCheckbox task={t} onComplete={complete} />
          <div
            className="task-main"
            tabIndex={0}
            aria-label={plainText(t.content)}
            onFocus={() => getSelection().focused !== t.id && focusTask(t.id)}
          >
            <TaskContent task={t} />
            {t.description && <p className="task-desc">{plainText(t.description.split('\n')[0]!)}</p>}
            <div className="task-meta">
              <TaskChips
                task={t}
                settings={s.settings}
                now={now}
                opts={rowOptions}
                counts={{
                  comments: counts.comments.get(t.id) ?? 0,
                  subtasks: counts.children.get(t.id) ?? null,
                }}
              />
              {rowOptions.showProject && <ProjectCrumb task={t} />}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn card-more"
            aria-label="More actions"
            onClick={(e) => openTaskPopover('menu', e.currentTarget, menuTargets(t.id))}
          >
            <Icon name="dots" size={16} />
          </button>
        </div>
      </li>
    </>
  );
}
