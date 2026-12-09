/**
 * Sidebar: views, favorites, project tree (drag to reorder and nest, collapse, counts, archived toggle).
 * Projects are also drop targets for tasks (drop = move to that project).
 */
import { useAppBadge } from '../install.js';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { keyAfter, keyBetween, LIMITS, type Project } from '@todontist/core';
import {
  byOrder,
  filterCount,
  projectTree,
  sidebarCounts,
  sortedLabels,
  type ProjectNode,
} from '@todontist/client';
import { run, state } from '../actions.js';
import { useData, useNow } from '../data.js';
import {
  projectDragId,
  projectIdOf,
  registerList,
  useProjection,
  INDENT_PX,
  type DragData,
  type FlatItem,
} from '../dnd.js';
import { colorHex } from '../format.js';
import { backgroundRoute, Link, useRoute, type Route } from '../router.js';
import { Icon, type IconName } from '../ui/icons.js';
import { Menu, useAnchor } from '../ui/popover.js';
import { closeDrawerOnMobile, setSidebar, useUi } from '../ui-state.js';
import { openTemplates } from '../templates/TemplatesDialog.js';
import { addProject, projectMenuItems } from './project-menu.js';
import { ProjectMark } from './ProjectEditor.js';

const LIST_ID = 'sidebar-projects';

function isActive(current: Route, target: Route, home: string): boolean {
  if (current.name === 'home') return target.name === home;
  if (current.name !== target.name) return false;
  if (current.name === 'project' && target.name === 'project') return current.id === target.id;
  if (current.name === 'label' && target.name === 'label') return current.label === target.label;
  if (current.name === 'filter' && target.name === 'filter') return current.id === target.id;
  return true;
}

export function Sidebar() {
  const { state: s } = useData();
  const now = useNow();
  const { sidebarOpen } = useUi();
  const { route, background } = useRoute();
  const current: Route = route.name === 'task' && background ? backgroundRoute(background) : route;
  const counts = sidebarCounts(s, now);
  useAppBadge(counts.today, s.settings.appBadge);
  const tree = projectTree(s);
  const showCounts = s.settings.sidebar.showTaskCounts;
  const hidden = new Set(s.settings.sidebar.hiddenViews);
  const home = s.settings.homeView;
  const [showArchived, setShowArchived] = useState(false);

  const favLabels = sortedLabels(s.labels).filter((l) => l.isFavorite);
  const favFilters = Object.values(s.filters)
    .filter((f) => f.isFavorite)
    .sort(byOrder);

  const nav = (to: Route, icon: IconName, label: string, count?: number, droppable?: string) => (
    <NavItem
      key={label}
      to={to}
      icon={icon}
      label={label}
      count={showCounts ? count : undefined}
      active={isActive(current, to, home)}
      dropProjectId={droppable}
    />
  );

  return (
    <>
      <div
        className={`drawer-backdrop ${sidebarOpen ? 'show' : ''}`}
        onClick={() => setSidebar(false)}
        aria-hidden="true"
      />
      <nav
        className={`sidebar ${sidebarOpen ? 'open' : 'closed'}`}
        aria-label="Main"
        inert={!sidebarOpen ? true : undefined}
      >
        <div className="sidebar-scroll">
          <ul className="nav-list">
            {nav({ name: 'search', q: '' }, 'search', 'Search')}
            {!hidden.has('inbox') &&
              tree.inbox &&
              nav({ name: 'inbox' }, 'inbox', 'Inbox', counts.inbox, tree.inbox.id)}
            {!hidden.has('today') && nav({ name: 'today' }, 'today', 'Today', counts.today)}
            {!hidden.has('upcoming') && nav({ name: 'upcoming', date: null }, 'upcoming', 'Upcoming')}
            {!hidden.has('filters-labels') && nav({ name: 'filters-labels' }, 'filter', 'Filters & Labels')}
            {!hidden.has('completed') && nav({ name: 'completed' }, 'done', 'Completed')}
          </ul>

          {(tree.favorites.length > 0 || favLabels.length > 0 || favFilters.length > 0) && (
            <Group title="Favorites">
              <ul className="nav-list">
                {tree.favorites.map((p) => (
                  <NavItem
                    key={p.id}
                    to={{ name: 'project', id: p.id }}
                    dot={p.icon ? undefined : colorHex(p.color)}
                    emoji={p.icon ?? undefined}
                    label={p.name}
                    count={showCounts ? counts.projects[p.id] : undefined}
                    active={isActive(current, { name: 'project', id: p.id }, home)}
                  />
                ))}
                {favLabels.map((l) => (
                  <NavItem
                    key={l.id}
                    to={{ name: 'label', label: l.name }}
                    icon="label"
                    iconColor={colorHex(l.color)}
                    label={l.name}
                    count={showCounts ? counts.labels[l.name.toLowerCase()] : undefined}
                    active={isActive(current, { name: 'label', label: l.name }, home)}
                  />
                ))}
                {favFilters.map((f) => (
                  <NavItem
                    key={f.id}
                    to={{ name: 'filter', id: f.id }}
                    icon="filter"
                    iconColor={colorHex(f.color)}
                    label={f.name}
                    count={showCounts ? filterCount(s, f.query, now) : undefined}
                    active={isActive(current, { name: 'filter', id: f.id }, home)}
                  />
                ))}
              </ul>
            </Group>
          )}

          <Group
            title="Projects"
            actions={
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Templates"
                  title="Templates and import"
                  onClick={() => openTemplates()}
                >
                  <Icon name="board" size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Add project"
                  title="Add project"
                  onClick={() => void addProject()}
                >
                  <Icon name="plus" size={16} />
                </button>
              </>
            }
          >
            <ProjectTreeList
              roots={tree.roots}
              counts={showCounts ? counts.projects : null}
              isCurrent={(id) => isActive(current, { name: 'project', id }, home)}
            />
            {tree.roots.length === 0 && <p className="sidebar-hint">No projects yet.</p>}
            {tree.archived.length > 0 && (
              <button
                type="button"
                className="link sidebar-archived-toggle"
                onClick={() => setShowArchived((v) => !v)}
              >
                {showArchived ? 'Hide archived' : `Show archived (${tree.archived.length})`}
              </button>
            )}
            {showArchived && (
              <ul className="nav-list archived">
                {tree.archived.map((p) => (
                  <ArchivedProject
                    key={p.id}
                    project={p}
                    active={isActive(current, { name: 'project', id: p.id }, home)}
                  />
                ))}
              </ul>
            )}
          </Group>
        </div>
      </nav>
    </>
  );
}

function Group({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="sidebar-group">
      <div className="sidebar-group-head">
        <button
          type="button"
          className="sidebar-group-title"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {title}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
        </button>
        {actions}
      </div>
      {open && children}
    </section>
  );
}

function NavItem({
  to,
  icon,
  iconColor,
  dot,
  emoji,
  label,
  count,
  active,
  dropProjectId,
}: {
  to: Route;
  icon?: IconName;
  iconColor?: string;
  dot?: string;
  emoji?: string;
  label: string;
  count?: number;
  active: boolean;
  dropProjectId?: string;
}) {
  const drop = useDroppable({
    id: dropProjectId ? projectDragId(dropProjectId) : `nav:${label}`,
    disabled: !dropProjectId,
    data: { kind: 'project', listId: 'sidebar-inbox', label } satisfies DragData,
  });
  return (
    <li ref={drop.setNodeRef} className={drop.isOver ? 'drop-over' : undefined}>
      <Link
        to={to}
        className={`nav-item ${active ? 'active' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={closeDrawerOnMobile}
      >
        {icon && <Icon name={icon} style={iconColor ? { color: iconColor } : undefined} />}
        {dot && <span className="dot" style={{ background: dot }} />}
        {emoji && <span className="project-icon">{emoji}</span>}
        <span className="nav-label">{label}</span>
        {!!count && <span className="nav-count">{count}</span>}
      </Link>
    </li>
  );
}

// ── Project tree ──────────────────────────────────────────────────────────

interface FlatProject extends FlatItem {
  project: Project;
  hasChildren: boolean;
}

function flatten(nodes: ProjectNode[], out: FlatProject[] = [], skip?: string): FlatProject[] {
  for (const n of nodes) {
    out.push({
      id: projectDragId(n.project.id),
      kind: 'item',
      depth: n.depth,
      parentId: n.depth > 0 && n.project.parentId ? projectDragId(n.project.parentId) : null,
      project: n.project,
      hasChildren: n.children.length > 0,
    });
    if (n.project.id === skip) continue;
    if (!n.project.isCollapsed) flatten(n.children, out, skip);
  }
  return out;
}

function ProjectTreeList({
  roots,
  counts,
  isCurrent,
}: {
  roots: ProjectNode[];
  counts: Record<string, number> | null;
  isCurrent: (id: string) => boolean;
}) {
  const proj = useProjection(LIST_ID);
  const activeProjectId = proj ? projectIdOf(proj.activeId) : null;
  const flat = useMemo(() => flatten(roots, [], activeProjectId ?? undefined), [roots, activeProjectId]);

  useEffect(
    () =>
      registerList(LIST_ID, {
        items: (activeId) => flatten(projectTree(state()).roots, [], activeId.replace(/^project:/, '')),
        maxDepth: LIMITS.maxProjectDepth,
        nesting: true,
        subtreeHeight: (dragId) => projectHeight(projectIdOf(dragId)),
        onDrop: (dragId, p) => {
          const id = projectIdOf(dragId);
          const s = state();
          const parentId = p.parentId ? projectIdOf(p.parentId) : null;
          const before = p.beforeId ? s.projects[projectIdOf(p.beforeId)] : null;
          const after = p.afterId ? s.projects[projectIdOf(p.afterId)] : null;
          const cur = s.projects[id];
          if (!cur) return;
          const orderKey =
            before || after ? keyBetween(before?.orderKey ?? null, after?.orderKey ?? null) : keyAfter(null);
          if ((cur.parentId ?? null) === parentId && !before && !after) return;
          if ((cur.parentId ?? null) === parentId) {
            run({ type: 'project_update', args: { id, orderKey } }, { toast: false });
          } else {
            run({ type: 'project_move', args: { id, parentId, orderKey } }, { toast: 'Project moved' });
          }
        },
      }),
    [],
  );

  return (
    <SortableContext items={flat.map((f) => f.id)} strategy={verticalListSortingStrategy}>
      <ul className="nav-list project-tree" role="tree" aria-label="Projects">
        {flat.map((f) => (
          <ProjectRow
            key={f.id}
            item={f}
            depth={proj && proj.activeId === f.id ? proj.projection.depth : f.depth}
            count={counts?.[f.project.id]}
            active={isCurrent(f.project.id)}
          />
        ))}
      </ul>
    </SortableContext>
  );
}

function projectHeight(id: string): number {
  const kids = Object.values(state().projects).filter((p) => p.parentId === id && !p.isArchived);
  return kids.length ? 1 + Math.max(...kids.map((k) => projectHeight(k.id))) : 0;
}

function ProjectRow({
  item,
  depth,
  count,
  active,
}: {
  item: FlatProject;
  depth: number;
  count?: number;
  active: boolean;
}) {
  const p = item.project;
  const menu = useAnchor();
  const sortable = useSortable({
    id: item.id,
    data: { kind: 'project', listId: LIST_ID, label: p.name } satisfies DragData,
  });
  const taskOver = sortable.isOver && sortable.active?.data.current?.kind === 'task';
  return (
    <li
      ref={sortable.setNodeRef}
      {...sortable.attributes}
      {...sortable.listeners}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={item.hasChildren ? !p.isCollapsed : undefined}
      aria-selected={active}
      tabIndex={-1}
      className={`project-row ${sortable.isDragging ? 'dragging' : ''} ${taskOver ? 'drop-over' : ''}`}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
    >
      <div
        className={`nav-item ${active ? 'active' : ''}`}
        style={{ paddingLeft: 8 + depth * INDENT_PX * 0.6 }}
      >
        {item.hasChildren ? (
          <button
            type="button"
            className="tree-toggle"
            aria-label={p.isCollapsed ? `Expand ${p.name}` : `Collapse ${p.name}`}
            onClick={() =>
              run(
                { type: 'project_update', args: { id: p.id, isCollapsed: !p.isCollapsed } },
                { toast: false, undo: false },
              )
            }
          >
            <Icon name={p.isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          </button>
        ) : (
          <span className="tree-toggle-space" />
        )}
        <Link
          to={{ name: 'project', id: p.id }}
          className="nav-link"
          aria-current={active ? 'page' : undefined}
          onClick={closeDrawerOnMobile}
        >
          <ProjectMark project={p} />
          <span className="nav-label">{p.name}</span>
        </Link>
        {!!count && <span className="nav-count">{count}</span>}
        <button
          type="button"
          className="icon-btn row-menu-btn"
          aria-label={`More actions for ${p.name}`}
          onClick={menu.toggle}
        >
          <Icon name="dots" size={16} />
        </button>
      </div>
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          label={`${p.name} actions`}
          items={projectMenuItems(p, { onCurrent: active })}
        />
      )}
    </li>
  );
}

function ArchivedProject({ project, active }: { project: Project; active: boolean }) {
  const menu = useAnchor();
  return (
    <li>
      <div className={`nav-item ${active ? 'active' : ''}`}>
        <Link to={{ name: 'project', id: project.id }} className="nav-link" onClick={closeDrawerOnMobile}>
          <span className="dot" style={{ background: colorHex(project.color) }} />
          <span className="nav-label">{project.name}</span>
        </Link>
        <button
          type="button"
          className="icon-btn row-menu-btn"
          aria-label={`More actions for ${project.name}`}
          onClick={menu.toggle}
        >
          <Icon name="dots" size={16} />
        </button>
      </div>
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          label={`${project.name} actions`}
          items={projectMenuItems(project, { onCurrent: active })}
        />
      )}
    </li>
  );
}
