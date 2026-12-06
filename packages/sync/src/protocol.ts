import type { Comment, Filter, Label, Project, Reminder, Section, Task, ViewOptions } from '@todontist/core';
import type { Command } from './commands.js';
import type { Settings } from './settings.js';

export const RESOURCE_TYPES = [
  'projects',
  'sections',
  'tasks',
  'labels',
  'filters',
  'reminders',
  'comments',
  'settings',
  'viewOptions',
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export interface SyncRequest {
  /** "*" (or omitted) for a full sync, otherwise the token from the previous response */
  syncToken?: string;
  /** Default: all. */
  resourceTypes?: ResourceType[];
  /** Up to 100, processed in order. */
  commands?: Command[];
}

export type ErrorTag =
  | 'INVALID_ARGUMENT_VALUE'
  | 'INVALID_COMMAND'
  | 'INVALID_TEMP_ID'
  | 'NOT_FOUND'
  | 'LIMIT_EXCEEDED'
  | 'FORBIDDEN_OPERATION'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR';

export interface CommandError {
  errorTag: ErrorTag;
  error: string;
  httpCode: number;
  errorExtra?: Record<string, unknown>;
}

export interface SyncResponse {
  syncToken: string;
  fullSync: boolean;
  /** Keyed by command uuid. */
  syncStatus: Record<string, 'ok' | CommandError>;
  tempIdMapping: Record<string, string>;
  projects?: Project[];
  sections?: Section[];
  tasks?: Task[];
  labels?: Label[];
  filters?: Filter[];
  reminders?: Reminder[];
  comments?: Comment[];
  settings?: Settings;
  viewOptions?: ViewOptions[];
}

export const MAX_COMMANDS_PER_SYNC = 100;
