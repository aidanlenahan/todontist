import { log } from '../log.js';
import {
  commandArgSchemas,
  commandEnvelopeSchema,
  ID_ARG_KEYS,
  MAX_COMMANDS_PER_SYNC,
  RESOURCE_TYPES,
  settingsSchema,
  type CommandError,
  type CommandType,
  type ResourceType,
  type SyncResponse,
} from '@todontist/sync';
import { currentSeq, syncEpoch, type DB } from '../db/database.js';
import { rowToObject, Store, type Table } from '../db/store.js';
import { createContext, type NextOccurrence } from './context.js';
import { nextOccurrenceFromSettings } from './recurrence.js';
import { SyncError } from './errors.js';
import { labelFilterHandlers } from './handlers/labels-filters.js';
import { miscHandlers } from './handlers/misc.js';
import { projectHandlers } from './handlers/projects.js';
import { sectionHandlers } from './handlers/sections.js';
import { taskHandlers } from './handlers/tasks.js';
import type { Handler, Handlers } from './handlers/types.js';

const HANDLERS: Handlers<CommandType> = {
  ...taskHandlers,
  ...projectHandlers,
  ...sectionHandlers,
  ...labelFilterHandlers,
  ...miscHandlers,
};

/** Thrown for problems with the request as a whole (HTTP 400). */
export class SyncRequestError extends Error {}

export interface SyncEngineOptions {
  nextOccurrence?: NextOccurrence;
  clock?: () => Date;
  onChange?: (seq: number) => void;
}

const RESOURCE_TABLES: Record<Exclude<ResourceType, 'settings'>, Table> = {
  projects: 'projects',
  sections: 'sections',
  tasks: 'tasks',
  labels: 'labels',
  filters: 'filters',
  reminders: 'reminders',
  comments: 'comments',
  viewOptions: 'view_options',
};

/** Which rows a full sync sends: active data only (completed tasks come from /tasks/completed). */
const FULL_SYNC_WHERE: Partial<Record<Table, string>> = {
  tasks:
    'checked = 0 AND project_id IN (SELECT id FROM projects WHERE is_archived = 0 AND deleted_at IS NULL)',
  reminders: `task_id IN (SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id
              WHERE t.checked = 0 AND t.deleted_at IS NULL AND p.is_archived = 0)`,
  comments: `project_id IS NOT NULL OR task_id IN (SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id
              WHERE t.checked = 0 AND t.deleted_at IS NULL AND p.is_archived = 0)`,
};

export class SyncEngine {
  constructor(
    private readonly db: DB,
    readonly ownerId: string,
    private readonly opts: SyncEngineOptions = {},
  ) {
    this.nextOccurrence = opts.nextOccurrence ?? nextOccurrenceFromSettings;
  }

  private readonly nextOccurrence: NextOccurrence;

  private now(): string {
    return (this.opts.clock?.() ?? new Date()).toISOString();
  }

  /** `atomic`: if one command is refused, none of them is kept (each still reports its own status). */
  sync(body: unknown, opts: { atomic?: boolean } = {}): SyncResponse {
    if (typeof body !== 'object' || body === null) throw new SyncRequestError('Body must be a JSON object');
    const req = body as Record<string, unknown>;
    const commands = req.commands ?? [];
    if (!Array.isArray(commands)) throw new SyncRequestError('commands must be an array');
    if (commands.length > MAX_COMMANDS_PER_SYNC) {
      throw new SyncRequestError(`At most ${MAX_COMMANDS_PER_SYNC} commands per request`);
    }
    const resourceTypes = parseResourceTypes(req.resourceTypes);
    const syncToken = typeof req.syncToken === 'string' ? req.syncToken : '*';

    const syncStatus: SyncResponse['syncStatus'] = {};
    const tempIdMapping: Record<string, string> = {};
    const seqBefore = currentSeq(this.db);

    const runAll = () => {
      for (const raw of commands) {
        const env = commandEnvelopeSchema.safeParse(raw);
        if (!env.success) throw new SyncRequestError('Every command needs a type and a uuid');
        const { uuid } = env.data;
        syncStatus[uuid] = this.runCommand(env.data, tempIdMapping);
      }
      return Object.values(syncStatus).every((s) => s === 'ok');
    };
    if (!opts.atomic) runAll();
    else {
      this.db.exec('BEGIN IMMEDIATE');
      let ok = false;
      try {
        ok = runAll();
      } finally {
        this.db.exec(ok ? 'COMMIT' : 'ROLLBACK');
      }
    }

    const seqAfter = currentSeq(this.db);
    if (seqAfter !== seqBefore) this.opts.onChange?.(seqAfter);

    return { ...this.read(syncToken, resourceTypes), syncStatus, tempIdMapping };
  }

  private runCommand(
    cmd: { type: string; uuid: string; tempId?: string | undefined; args: Record<string, unknown> },
    tempIdMapping: Record<string, string>,
  ): 'ok' | CommandError {
    try {
      if (this.db.prepare('SELECT 1 FROM processed_commands WHERE uuid = ?').get(cmd.uuid)) {
        if (cmd.tempId) {
          const mapped = this.lookupTempId(cmd.tempId);
          if (mapped) tempIdMapping[cmd.tempId] = mapped;
        }
        return 'ok';
      }

      const schema = commandArgSchemas[cmd.type as CommandType];
      const handler = HANDLERS[cmd.type as CommandType] as Handler<CommandType> | undefined;
      if (!schema || !handler) throw new SyncError('INVALID_COMMAND', `Unknown command "${cmd.type}"`);

      const args = this.resolveTempIds(cmd.args, tempIdMapping);
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        throw SyncError.invalid(issue.message, { argument: issue.path.join('.') || undefined });
      }

      const now = this.now();
      this.db.transaction(() => {
        const store = new Store(this.db, this.ownerId, now);
        const result = handler(createContext(store, this.nextOccurrence), parsed.data as never);
        if (cmd.tempId && result?.id) {
          this.db
            .prepare('INSERT OR REPLACE INTO temp_ids (temp_id, real_id, created_at) VALUES (?, ?, ?)')
            .run(cmd.tempId, result.id, now);
          tempIdMapping[cmd.tempId] = result.id;
        }
        this.db.prepare('INSERT INTO processed_commands (uuid, created_at) VALUES (?, ?)').run(cmd.uuid, now);
      })();
      return 'ok';
    } catch (e) {
      if (e instanceof SyncError) return e.toJSON();
      log.error({ err: e, command: cmd.type }, 'sync command failed');
      return { errorTag: 'INTERNAL_ERROR', error: 'Internal error', httpCode: 500 };
    }
  }

  private lookupTempId(tempId: string): string | undefined {
    const row = this.db.prepare('SELECT real_id FROM temp_ids WHERE temp_id = ?').get(tempId) as
      { real_id: string } | undefined;
    return row?.real_id;
  }

  /** Replaces temp ids (from this request or earlier ones) in id-valued args. */
  private resolveTempIds(
    args: Record<string, unknown>,
    mapping: Record<string, string>,
  ): Record<string, unknown> {
    const out = { ...args };
    for (const key of ID_ARG_KEYS) {
      const v = out[key];
      if (typeof v !== 'string') continue;
      out[key] = mapping[v] ?? this.lookupTempId(v) ?? v;
    }
    return out;
  }

  read(syncToken: string, resourceTypes: ResourceType[]): Omit<SyncResponse, 'syncStatus' | 'tempIdMapping'> {
    const seq = currentSeq(this.db);
    const epoch = syncEpoch(this.db);
    const parsed = syncToken === '*' ? null : parseToken(syncToken, epoch);
    // A token from the future (or from before a restore or wipe) can't be trusted: start over.
    const since = parsed !== null && parsed <= seq ? parsed : null;
    const full = since === null;
    const out: Omit<SyncResponse, 'syncStatus' | 'tempIdMapping'> = {
      syncToken: epoch ? `${epoch}.${seq}` : String(seq),
      fullSync: full,
    };
    const result = out as Record<string, unknown>;

    for (const type of resourceTypes) {
      if (type === 'settings') {
        const row = this.db.prepare('SELECT data, seq FROM settings WHERE owner_id = ?').get(this.ownerId) as
          { data: string; seq: number } | undefined;
        if (row && (full || row.seq > since!)) out.settings = settingsSchema.parse(JSON.parse(row.data));
        continue;
      }
      const table = RESOURCE_TABLES[type];
      const rows = full
        ? this.db
            .prepare(
              `SELECT * FROM ${table} WHERE owner_id = ? AND deleted_at IS NULL AND (${FULL_SYNC_WHERE[table] ?? '1 = 1'})`,
            )
            .all(this.ownerId)
        : this.db.prepare(`SELECT * FROM ${table} WHERE owner_id = ? AND seq > ?`).all(this.ownerId, since);
      result[type] = (rows as Record<string, unknown>[]).map((r) => rowToObject(table, r));
    }
    return out;
  }
}

/** "<seq>" before any restore, "<epoch>.<seq>" after; a token from another epoch is worthless. */
function parseToken(token: string, epoch: string): number | null {
  const dot = token.lastIndexOf('.');
  if ((dot < 0 ? '' : token.slice(0, dot)) !== epoch) return null;
  const n = Number(token.slice(dot + 1));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parseResourceTypes(value: unknown): ResourceType[] {
  if (value === undefined) return [...RESOURCE_TYPES];
  if (!Array.isArray(value)) throw new SyncRequestError('resourceTypes must be an array');
  if (value.includes('all')) return [...RESOURCE_TYPES];
  const bad = value.filter((v) => !RESOURCE_TYPES.includes(v as ResourceType));
  if (bad.length) throw new SyncRequestError(`Unknown resource types: ${bad.join(', ')}`);
  return value as ResourceType[];
}

/** Forget idempotency records and temp ids older than `days` (default 14). */
export function pruneSyncBookkeeping(db: DB, now = new Date(), days = 14): void {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  db.prepare('DELETE FROM processed_commands WHERE created_at < ?').run(cutoff);
  db.prepare('DELETE FROM temp_ids WHERE created_at < ?').run(cutoff);
}
