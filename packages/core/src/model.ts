/**
 * Domain model shared by server and client.
 * See docs/feature-inventory.md §1 for the behavior these mirror.
 * Every owned row carries ownerId so sharing can be added later without a migration.
 */

export type Id = string;
/** ISO-8601 timestamp in UTC, e.g. 2026-12-06T18:00:00.000Z */
export type Timestamp = string;

/** 1 = highest (shown as p1), 4 = none (p4). UI label is `p${priority}`. */
export type Priority = 1 | 2 | 3 | 4;

export interface Due {
  /** "YYYY-MM-DD" (all-day), "YYYY-MM-DDTHH:mm:ss" (floating) or "...Z" (fixed timezone) */
  date: string;
  /** IANA zone for fixed-timezone dates, otherwise null */
  timezone: string | null;
  /** Human-readable text; for recurring dates this is the source of truth for the rule. */
  string: string;
  lang: string;
  isRecurring: boolean;
}

export interface Deadline {
  /** "YYYY-MM-DD" */
  date: string;
}

export interface Duration {
  amount: number;
  unit: 'minute' | 'day';
}

interface Owned {
  id: Id;
  ownerId: Id;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

export interface Project extends Owned {
  name: string;
  color: string;
  icon: string | null;
  description: string;
  parentId: Id | null;
  orderKey: string;
  isInbox: boolean;
  isFavorite: boolean;
  isArchived: boolean;
  isCollapsed: boolean;
  viewStyle: 'list' | 'board' | 'calendar' | 'table';
}

export interface Section extends Owned {
  projectId: Id;
  name: string;
  description: string;
  orderKey: string;
  isCollapsed: boolean;
  isArchived: boolean;
}

export interface Task extends Owned {
  content: string;
  description: string;
  projectId: Id;
  sectionId: Id | null;
  parentId: Id | null;
  orderKey: string;
  dayOrderKey: string | null;
  priority: Priority;
  labels: string[];
  due: Due | null;
  deadline: Deadline | null;
  duration: Duration | null;
  isCollapsed: boolean;
  checked: boolean;
  completedAt: Timestamp | null;
}

export interface Label extends Owned {
  name: string;
  color: string;
  orderKey: string;
  isFavorite: boolean;
}

export interface Filter extends Owned {
  name: string;
  query: string;
  description: string;
  color: string;
  orderKey: string;
  isFavorite: boolean;
}

/** Limits from the reference app (Pro plan); enforced server-side. */
export const LIMITS = {
  maxSubtaskDepth: 4,
  maxProjectDepth: 3,
  maxSectionsPerProject: 20,
  maxActiveProjects: 300,
  maxActiveTasksPerProject: 300,
  maxDescriptionLength: 16_384,
  maxDateInputLength: 150,
  maxCommandsPerSync: 100,
} as const;
