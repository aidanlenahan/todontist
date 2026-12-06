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

export interface Reminder extends Owned {
  taskId: Id;
  /** absolute: fires at `due`; relative: fires `minuteOffset` minutes before the task's due time */
  type: 'absolute' | 'relative';
  due: Due | null;
  minuteOffset: number | null;
  isUrgent: boolean;
}

export interface Attachment {
  uploadId: Id;
  fileName: string;
  fileType: string;
  fileSize: number;
  url: string;
}

export interface Comment extends Owned {
  /** Exactly one of taskId / projectId is set. */
  taskId: Id | null;
  projectId: Id | null;
  content: string;
  attachment: Attachment | null;
}

export interface ViewOptions {
  id: Id;
  ownerId: Id;
  /** "today", "upcoming", "inbox", "project:<id>", "label:<name>", "filter:<id>", "search" */
  viewKey: string;
  options: Record<string, unknown>;
  updatedAt: Timestamp;
  deletedAt: Timestamp | null;
}

/** One row per completion; recurring tasks log one per occurrence. */
export interface CompletedOccurrence {
  id: Id;
  ownerId: Id;
  taskId: Id;
  projectId: Id;
  sectionId: Id | null;
  content: string;
  dueDate: string | null;
  completedAt: Timestamp;
}

export type ActivityObjectType = 'task' | 'project' | 'section' | 'comment' | 'label' | 'filter' | 'reminder';
export type ActivityEventType =
  'added' | 'updated' | 'deleted' | 'completed' | 'uncompleted' | 'archived' | 'unarchived' | 'moved';

export interface ActivityEvent {
  id: number;
  objectType: ActivityObjectType;
  objectId: Id;
  eventType: ActivityEventType;
  parentProjectId: Id | null;
  parentTaskId: Id | null;
  extraData: Record<string, unknown> | null;
  eventDate: Timestamp;
}

/** Limits from the reference app (Pro plan); enforced server-side. */
export const LIMITS = {
  /** Deepest allowed sub-task depth (root task = 0, so 4 indent levels). */
  maxSubtaskDepth: 4,
  /** Deepest allowed sub-project depth (root project = 0, so 3 indent levels). */
  maxProjectDepth: 3,
  maxSectionsPerProject: 20,
  maxActiveProjects: 300,
  maxActiveTasksPerProject: 300,
  maxDescriptionLength: 16_384,
  maxDateInputLength: 150,
  maxCommandsPerSync: 100,
} as const;
