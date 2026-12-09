import { z } from 'zod';
import { LIMITS } from '@todontist/core';
import { settingsPatchSchema } from './settings.js';

const id = z.string().min(1).max(64);
const orderKey = z.string().min(1).max(256);
const color = z.string().min(1).max(32);
const name = z.string().trim().min(1).max(1024);
const text = z.string().max(LIMITS.maxDescriptionLength);

export const dueSchema = z.object({
  date: z
    .string()
    .regex(
      /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}Z?)?$/,
      'expected YYYY-MM-DD, YYYY-MM-DDTHH:mm:ss or YYYY-MM-DDTHH:mm:ssZ',
    ),
  timezone: z.string().nullable().default(null),
  string: z.string().max(LIMITS.maxDateInputLength).default(''),
  lang: z.string().default('en'),
  isRecurring: z.boolean().default(false),
});

export const deadlineSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export const durationSchema = z.object({
  amount: z.number().int().positive(),
  unit: z.enum(['minute', 'day']),
});

export const attachmentSchema = z.object({
  uploadId: id,
  fileName: z.string().min(1).max(255),
  fileType: z.string().max(255),
  fileSize: z.number().int().nonnegative(),
  url: z.string().max(2048),
});

const priority = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
const labels = z.array(z.string().trim().min(1).max(255)).max(100);
const viewStyle = z.enum(['list', 'board', 'calendar', 'table']);

function exactlyOne<T extends Record<string, unknown>>(keys: (keyof T)[]) {
  return (v: T) => keys.filter((k) => v[k] !== undefined).length === 1;
}

export const commandArgSchemas = {
  // ── Tasks ───────────────────────────────────────────────────────────────
  task_add: z
    .object({
      content: z.string().trim().min(1).max(1024),
      description: text.optional(),
      projectId: id.optional(),
      sectionId: id.nullable().optional(),
      parentId: id.nullable().optional(),
      orderKey: orderKey.optional(),
      dayOrderKey: orderKey.nullable().optional(),
      priority: priority.optional(),
      labels: labels.optional(),
      due: dueSchema.nullable().optional(),
      deadline: deadlineSchema.nullable().optional(),
      duration: durationSchema.nullable().optional(),
      isCollapsed: z.boolean().optional(),
    })
    .strict(),
  task_update: z
    .object({
      id,
      content: z.string().trim().min(1).max(1024).optional(),
      description: text.optional(),
      priority: priority.optional(),
      labels: labels.optional(),
      due: dueSchema.nullable().optional(),
      deadline: deadlineSchema.nullable().optional(),
      duration: durationSchema.nullable().optional(),
      isCollapsed: z.boolean().optional(),
      orderKey: orderKey.optional(),
      dayOrderKey: orderKey.nullable().optional(),
    })
    .strict(),
  /** Exactly one destination. Moves the whole sub-tree. */
  task_move: z
    .object({
      id,
      projectId: id.optional(),
      sectionId: id.optional(),
      parentId: id.optional(),
      orderKey: orderKey.optional(),
    })
    .strict()
    .refine(exactlyOne(['projectId', 'sectionId', 'parentId']), {
      message: 'give exactly one of projectId, sectionId, parentId',
    }),
  task_delete: z.object({ id }).strict(),
  /** Completes the task and its sub-tasks. On a recurring task this ends the recurrence. */
  task_complete: z.object({ id, completedAt: z.string().datetime().optional() }).strict(),
  task_uncomplete: z.object({ id }).strict(),
  /** Undo of completing a recurring task: forget its latest completion (goals, karma, Completed). */
  task_revert_occurrence: z.object({ id }).strict(),
  /** "Check it off": recurring tasks advance to the next occurrence, others complete. */
  task_close: z.object({ id }).strict(),
  /** Complete one occurrence of a recurring task and set its next due explicitly. */
  task_complete_occurrence: z
    .object({
      id,
      due: dueSchema,
      resetSubtasks: z.boolean().default(false),
      completedAt: z.string().datetime().optional(),
    })
    .strict(),
  task_duplicate: z.object({ id }).strict(),

  // ── Projects ────────────────────────────────────────────────────────────
  project_add: z
    .object({
      name,
      color: color.optional(),
      icon: z.string().max(64).nullable().optional(),
      description: text.optional(),
      parentId: id.nullable().optional(),
      orderKey: orderKey.optional(),
      isFavorite: z.boolean().optional(),
      viewStyle: viewStyle.optional(),
    })
    .strict(),
  project_update: z
    .object({
      id,
      name: name.optional(),
      color: color.optional(),
      icon: z.string().max(64).nullable().optional(),
      description: text.optional(),
      isFavorite: z.boolean().optional(),
      isCollapsed: z.boolean().optional(),
      viewStyle: viewStyle.optional(),
      orderKey: orderKey.optional(),
    })
    .strict(),
  project_move: z.object({ id, parentId: id.nullable(), orderKey: orderKey.optional() }).strict(),
  project_archive: z.object({ id }).strict(),
  project_unarchive: z.object({ id }).strict(),
  project_delete: z.object({ id }).strict(),
  project_duplicate: z.object({ id }).strict(),

  // ── Sections ────────────────────────────────────────────────────────────
  section_add: z
    .object({ name, projectId: id, description: text.optional(), orderKey: orderKey.optional() })
    .strict(),
  section_update: z
    .object({
      id,
      name: name.optional(),
      description: text.optional(),
      isCollapsed: z.boolean().optional(),
      orderKey: orderKey.optional(),
    })
    .strict(),
  section_move: z.object({ id, projectId: id }).strict(),
  section_archive: z.object({ id }).strict(),
  section_unarchive: z.object({ id }).strict(),
  section_delete: z.object({ id }).strict(),
  section_duplicate: z.object({ id }).strict(),

  // ── Labels & filters ────────────────────────────────────────────────────
  label_add: z
    .object({
      name: z.string().trim().min(1).max(255),
      color: color.optional(),
      orderKey: orderKey.optional(),
      isFavorite: z.boolean().optional(),
    })
    .strict(),
  /** Renaming updates the label on every task that has it. */
  label_update: z
    .object({
      id,
      name: z.string().trim().min(1).max(255).optional(),
      color: color.optional(),
      orderKey: orderKey.optional(),
      isFavorite: z.boolean().optional(),
    })
    .strict(),
  /** Removes the label from active tasks; completed tasks keep it. */
  label_delete: z.object({ id }).strict(),
  filter_add: z
    .object({
      name,
      query: z.string().trim().min(1).max(1024),
      color: color.optional(),
      description: text.optional(),
      orderKey: orderKey.optional(),
      isFavorite: z.boolean().optional(),
    })
    .strict(),
  filter_update: z
    .object({
      id,
      name: name.optional(),
      query: z.string().trim().min(1).max(1024).optional(),
      color: color.optional(),
      description: text.optional(),
      orderKey: orderKey.optional(),
      isFavorite: z.boolean().optional(),
    })
    .strict(),
  filter_delete: z.object({ id }).strict(),

  // ── Reminders & comments ────────────────────────────────────────────────
  reminder_add: z
    .object({
      taskId: id,
      type: z.enum(['absolute', 'relative']),
      due: dueSchema.optional(),
      minuteOffset: z
        .number()
        .int()
        .min(0)
        .max(60 * 24 * 30)
        .optional(),
      isUrgent: z.boolean().optional(),
    })
    .strict()
    .refine((r) => (r.type === 'absolute' ? !!r.due : r.minuteOffset !== undefined), {
      message: 'absolute reminders need due; relative reminders need minuteOffset',
    }),
  reminder_update: z
    .object({
      id,
      due: dueSchema.optional(),
      minuteOffset: z
        .number()
        .int()
        .min(0)
        .max(60 * 24 * 30)
        .optional(),
      isUrgent: z.boolean().optional(),
    })
    .strict(),
  reminder_delete: z.object({ id }).strict(),
  comment_add: z
    .object({
      taskId: id.optional(),
      projectId: id.optional(),
      content: z.string().max(LIMITS.maxDescriptionLength).default(''),
      attachment: attachmentSchema.nullable().optional(),
    })
    .strict()
    .refine(exactlyOne(['taskId', 'projectId']), { message: 'give exactly one of taskId, projectId' })
    .refine((c) => c.content.trim().length > 0 || !!c.attachment, {
      message: 'a comment needs content or an attachment',
    }),
  comment_update: z
    .object({
      id,
      content: z.string().max(LIMITS.maxDescriptionLength).optional(),
      attachment: attachmentSchema.nullable().optional(),
    })
    .strict(),
  comment_delete: z.object({ id }).strict(),

  // ── Settings & views ────────────────────────────────────────────────────
  settings_update: settingsPatchSchema,
  view_options_set: z
    .object({ viewKey: z.string().min(1).max(300), options: z.record(z.string(), z.unknown()) })
    .strict(),
  view_options_delete: z.object({ viewKey: z.string().min(1).max(300) }).strict(),
} as const;

export type CommandType = keyof typeof commandArgSchemas;
export type CommandArgs<T extends CommandType> = z.input<(typeof commandArgSchemas)[T]>;
export type ParsedArgs<T extends CommandType> = z.output<(typeof commandArgSchemas)[T]>;

export type Command = {
  [K in CommandType]: { type: K; uuid: string; tempId?: string; args: CommandArgs<K> };
}[CommandType];

export const COMMAND_TYPES = Object.keys(commandArgSchemas) as CommandType[];

/** Arg names whose values may be temp ids from earlier commands. */
export const ID_ARG_KEYS = ['id', 'projectId', 'sectionId', 'parentId', 'taskId'] as const;

export const commandEnvelopeSchema = z.object({
  type: z.string(),
  uuid: z.string().min(1).max(128),
  tempId: z.string().min(1).max(128).optional(),
  args: z.record(z.string(), z.unknown()).default({}),
});
