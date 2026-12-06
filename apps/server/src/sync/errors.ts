import type { CommandError, ErrorTag } from '@todontist/sync';

const NAMES: Record<string, string> = {
  projects: 'Project',
  sections: 'Section',
  tasks: 'Task',
  labels: 'Label',
  filters: 'Filter',
  reminders: 'Reminder',
  comments: 'Comment',
  view_options: 'View options',
};

export class SyncError extends Error {
  constructor(
    readonly tag: ErrorTag,
    message: string,
    readonly httpCode = 400,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SyncError';
  }

  static notFound(table: string, id: string) {
    return new SyncError('NOT_FOUND', `${NAMES[table] ?? table} not found`, 404, { id });
  }

  static invalid(message: string, extra?: Record<string, unknown>) {
    return new SyncError('INVALID_ARGUMENT_VALUE', message, 400, extra);
  }

  static limit(message: string, maxCount: number) {
    return new SyncError('LIMIT_EXCEEDED', message, 403, { maxCount });
  }

  static forbidden(message: string) {
    return new SyncError('FORBIDDEN_OPERATION', message, 403);
  }

  toJSON(): CommandError {
    return {
      errorTag: this.tag,
      error: this.message,
      httpCode: this.httpCode,
      ...(this.extra ? { errorExtra: this.extra } : {}),
    };
  }
}
