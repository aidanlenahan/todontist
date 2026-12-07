/**
 * Per-view display options (layout, grouping, sorting, completed toggle, calendar settings), stored
 * server-side in `view_options` under the view key ("today", "project:<id>"…) so they follow the
 * user across devices. Unknown or invalid stored values fall back to the view's defaults.
 */
export type Layout = 'list' | 'board' | 'calendar' | 'table';
export type GroupBy = 'default' | 'none' | 'date' | 'deadline' | 'priority' | 'label' | 'project';
export type SortBy = 'manual' | 'date' | 'deadline' | 'priority' | 'name' | 'added';
export type CalRange = 'month' | 'week' | '3day';
export type CalColor = 'project' | 'priority' | 'label' | 'none';

export interface ViewOpts {
  layout: Layout;
  groupBy: GroupBy;
  sortBy: SortBy;
  sortDir: 'asc' | 'desc';
  showCompleted: boolean;
  calRange: CalRange;
  calColor: CalColor;
  /** Calendar: show future occurrences of recurring tasks. */
  occurrences: boolean;
  /** Calendar: show the Plan sidebar (overdue + unscheduled). */
  planOpen: boolean;
}

export type ViewKind = 'today' | 'upcoming' | 'project' | 'label' | 'filter';

export const DEFAULTS: ViewOpts = {
  layout: 'list',
  groupBy: 'default',
  sortBy: 'manual',
  sortDir: 'asc',
  showCompleted: false,
  calRange: 'week',
  calColor: 'project',
  occurrences: true,
  planOpen: true,
};

/** What each view offers in its Display menu. */
export const CHOICES: Record<ViewKind, { layouts: Layout[]; groups: GroupBy[]; sorts: SortBy[] }> = {
  today: {
    layouts: ['list', 'board', 'calendar', 'table'],
    groups: ['default', 'none', 'priority', 'label', 'project'],
    sorts: ['manual', 'date', 'deadline', 'priority', 'name', 'added'],
  },
  upcoming: {
    layouts: ['list', 'board', 'calendar', 'table'],
    groups: ['default'],
    sorts: ['manual', 'deadline', 'priority', 'name', 'added'],
  },
  project: {
    layouts: ['list', 'board', 'calendar', 'table'],
    groups: ['default', 'none', 'date', 'deadline', 'priority', 'label'],
    sorts: ['manual', 'date', 'deadline', 'priority', 'name', 'added'],
  },
  label: {
    layouts: ['list', 'board', 'calendar', 'table'],
    groups: ['default', 'date', 'deadline', 'priority', 'label', 'project'],
    sorts: ['manual', 'date', 'deadline', 'priority', 'name', 'added'],
  },
  filter: {
    layouts: ['list', 'board', 'calendar', 'table'],
    groups: ['default', 'date', 'deadline', 'priority', 'label', 'project'],
    sorts: ['manual', 'date', 'deadline', 'priority', 'name', 'added'],
  },
};

export const LAYOUT_LABEL: Record<Layout, string> = {
  list: 'List',
  board: 'Board',
  calendar: 'Calendar',
  table: 'Table',
};

export function groupLabel(kind: ViewKind, g: GroupBy): string {
  if (g === 'default')
    return {
      today: 'Overdue & today',
      upcoming: 'Day',
      project: 'Sections',
      label: 'None',
      filter: 'Filter groups',
    }[kind];
  return {
    none: 'None',
    date: 'Date',
    deadline: 'Deadline',
    priority: 'Priority',
    label: 'Label',
    project: 'Project',
  }[g];
}

export const SORT_LABEL: Record<SortBy, string> = {
  manual: 'Manual',
  date: 'Date',
  deadline: 'Deadline',
  priority: 'Priority',
  name: 'Name',
  added: 'Date added',
};

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

/** Stored options merged over the defaults, with anything this view doesn't offer dropped. */
export function normalizeOptions(raw: Record<string, unknown> | undefined, kind: ViewKind): ViewOpts {
  const r = raw ?? {};
  const c = CHOICES[kind];
  return {
    layout: pick(r.layout, c.layouts, DEFAULTS.layout),
    groupBy: pick(r.groupBy, c.groups, DEFAULTS.groupBy),
    sortBy: pick(r.sortBy, c.sorts, DEFAULTS.sortBy),
    sortDir: pick(r.sortDir, ['asc', 'desc'] as const, DEFAULTS.sortDir),
    showCompleted: typeof r.showCompleted === 'boolean' ? r.showCompleted : DEFAULTS.showCompleted,
    calRange: pick(r.calRange, ['month', 'week', '3day'] as const, DEFAULTS.calRange),
    calColor: pick(r.calColor, ['project', 'priority', 'label', 'none'] as const, DEFAULTS.calColor),
    occurrences: typeof r.occurrences === 'boolean' ? r.occurrences : DEFAULTS.occurrences,
    planOpen: typeof r.planOpen === 'boolean' ? r.planOpen : DEFAULTS.planOpen,
  };
}

/** True when anything differs from the defaults (shows a dot on the Display button). */
export const isCustomized = (o: ViewOpts) =>
  (Object.keys(DEFAULTS) as (keyof ViewOpts)[]).some(
    (k) => o[k] !== DEFAULTS[k] && !['calRange', 'calColor', 'occurrences', 'planOpen'].includes(k),
  );
