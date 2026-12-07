/** Task lists: groups (sections, days…) of task trees. */
import type { ReactNode } from 'react';
import type { Section } from '@todontist/core';
import type { TaskNode } from '@todontist/client';
import { run, toggleCollapsed } from '../actions.js';
import { useData, useNow } from '../data.js';
import { openTask } from '../router.js';
import { Icon } from '../ui/icons.js';
import { openQuickAdd, type QuickAddDefaults } from '../ui-state.js';
import { taskCounts } from './counts.js';
import { ProjectCrumb, TaskCheckbox, TaskChips, TaskContent, type RowOptions } from './TaskRow.js';

export interface TaskGroup {
  key: string;
  title?: ReactNode;
  section?: Section | null;
  tasks: TaskNode[];
  /** Where "Add task" in this group puts the new task. */
  addDefaults?: QuickAddDefaults;
}

export function TaskList({
  listId,
  groups,
  options = {},
  emptyGroupsHidden = false,
}: {
  listId: string;
  groups: TaskGroup[];
  options?: RowOptions;
  emptyGroupsHidden?: boolean;
}) {
  return (
    <div className="task-list" data-list-id={listId}>
      {groups.map((g) =>
        emptyGroupsHidden && !g.tasks.length ? null : <Group key={g.key} group={g} options={options} />,
      )}
    </div>
  );
}

function Group({ group, options }: { group: TaskGroup; options: RowOptions }) {
  const { state } = useData();
  const section = group.section;
  const collapsed = section?.isCollapsed ?? false;
  return (
    <section
      className="task-group"
      aria-label={typeof group.title === 'string' ? group.title : section?.name}
    >
      {(group.title || section) && (
        <header className="group-head">
          {section ? (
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
              <span className="group-count">{countAll(group.tasks)}</span>
            </button>
          ) : (
            <h2>{group.title}</h2>
          )}
        </header>
      )}
      {!collapsed && (
        <>
          <ul
            className="tasks"
            role="tree"
            aria-label={section?.name ?? (typeof group.title === 'string' ? group.title : 'Tasks')}
          >
            {group.tasks.map((n) => (
              <Node key={n.task.id} node={n} depth={0} options={options} state={state} />
            ))}
          </ul>
          {group.addDefaults && (
            <button type="button" className="add-task-btn" onClick={() => openQuickAdd(group.addDefaults)}>
              <Icon name="plus" size={16} />
              Add task
            </button>
          )}
        </>
      )}
    </section>
  );
}

const countAll = (nodes: TaskNode[]): number => nodes.reduce((n, x) => n + 1 + countAll(x.children), 0);

function Node({
  node,
  depth,
  options,
  state,
}: {
  node: TaskNode;
  depth: number;
  options: RowOptions;
  state: ReturnType<typeof useData>['state'];
}) {
  const now = useNow();
  const t = node.task;
  const counts = taskCounts(state);
  const sub = counts.children.get(t.id) ?? null;
  const hasKids = node.children.length > 0;
  return (
    <li role="treeitem" aria-level={depth + 1} aria-expanded={hasKids ? !t.isCollapsed : undefined}>
      <div className="task-row" data-task-id={t.id} style={{ paddingLeft: depth * 28 }}>
        {hasKids ? (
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
        <TaskCheckbox task={t} />
        <div
          className="task-main"
          tabIndex={0}
          role="button"
          onClick={() => openTask(t.id)}
          onKeyDown={(e) => e.key === 'Enter' && openTask(t.id)}
        >
          <TaskContent task={t} />
          {t.description && <p className="task-desc">{t.description.split('\n')[0]}</p>}
          <div className="task-meta">
            <TaskChips
              task={t}
              settings={state.settings}
              now={now}
              opts={options}
              counts={{ comments: counts.comments.get(t.id) ?? 0, subtasks: sub }}
            />
            {options.showProject && <ProjectCrumb task={t} />}
          </div>
        </div>
      </div>
      {hasKids && !t.isCollapsed && (
        <ul role="group">
          {node.children.map((c) => (
            <Node key={c.task.id} node={c} depth={depth + 1} options={options} state={state} />
          ))}
        </ul>
      )}
    </li>
  );
}
