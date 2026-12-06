import { ulid, type Comment, type Project, type Reminder, type Task } from '@todontist/core';
import { applySettingsPatch, settingsSchema } from '@todontist/sync';
import { SyncError } from '../errors.js';
import type { Handlers } from './types.js';

type Commands =
  | 'reminder_add'
  | 'reminder_update'
  | 'reminder_delete'
  | 'comment_add'
  | 'comment_update'
  | 'comment_delete'
  | 'settings_update'
  | 'view_options_set'
  | 'view_options_delete';

const hasTime = (t: Task) => !!t.due?.date.includes('T');

export const miscHandlers: Handlers<Commands> = {
  reminder_add(ctx, a) {
    const task = ctx.store.require<Task>('tasks', a.taskId);
    if (a.type === 'relative' && !hasTime(task)) {
      throw SyncError.invalid('A "before task" reminder needs the task to have a due time');
    }
    const r = ctx.store.insert<Reminder>('reminders', {
      id: ulid(),
      taskId: task.id,
      type: a.type,
      due: a.type === 'absolute' ? a.due : null,
      minuteOffset: a.type === 'relative' ? a.minuteOffset : null,
      isUrgent: a.isUrgent ?? false,
    });
    return { id: r.id };
  },

  reminder_update(ctx, a) {
    const { id, ...patch } = a;
    const r = ctx.store.require<Reminder>('reminders', id);
    if (r.type === 'absolute' && patch.minuteOffset !== undefined) {
      throw SyncError.invalid('minuteOffset applies to relative reminders only');
    }
    if (r.type === 'relative' && patch.due !== undefined) {
      throw SyncError.invalid('due applies to absolute reminders only');
    }
    ctx.store.update('reminders', id, patch);
  },

  reminder_delete(ctx, a) {
    ctx.store.require<Reminder>('reminders', a.id);
    ctx.store.softDelete('reminders', a.id);
  },

  comment_add(ctx, a) {
    const task = a.taskId ? ctx.store.require<Task>('tasks', a.taskId) : undefined;
    const project = a.projectId ? ctx.store.require<Project>('projects', a.projectId) : undefined;
    if (a.attachment) {
      const upload = ctx.store
        .stmt('SELECT id FROM uploads WHERE id = ? AND owner_id = ?')
        .get(a.attachment.uploadId, ctx.store.ownerId);
      if (!upload) throw SyncError.invalid('Unknown upload', { uploadId: a.attachment.uploadId });
    }
    const c = ctx.store.insert<Comment>('comments', {
      id: ulid(),
      taskId: task?.id ?? null,
      projectId: project?.id ?? null,
      content: a.content,
      attachment: a.attachment ?? null,
    });
    ctx.log({
      objectType: 'comment',
      objectId: c.id,
      eventType: 'added',
      parentProjectId: task?.projectId ?? project?.id ?? null,
      parentTaskId: task?.id ?? null,
      extraData: { content: c.content },
    });
    return { id: c.id };
  },

  comment_update(ctx, a) {
    const { id, ...patch } = a;
    const before = ctx.store.require<Comment>('comments', id);
    const after = ctx.store.update<Comment>('comments', id, patch);
    if (!after.content.trim() && !after.attachment)
      throw SyncError.invalid('A comment needs content or an attachment');
    if (patch.content !== undefined && patch.content !== before.content) {
      ctx.log({
        objectType: 'comment',
        objectId: id,
        eventType: 'updated',
        parentTaskId: before.taskId,
        parentProjectId: before.projectId,
        extraData: { content: after.content, lastContent: before.content },
      });
    }
  },

  comment_delete(ctx, a) {
    const c = ctx.store.require<Comment>('comments', a.id);
    ctx.store.softDelete('comments', c.id);
    ctx.log({
      objectType: 'comment',
      objectId: c.id,
      eventType: 'deleted',
      parentTaskId: c.taskId,
      parentProjectId: c.projectId,
    });
  },

  settings_update(ctx, patch) {
    const { store } = ctx;
    const row = store.stmt('SELECT data FROM settings WHERE owner_id = ?').get(store.ownerId) as
      { data: string } | undefined;
    const current = settingsSchema.parse(row ? JSON.parse(row.data) : {});
    const next = applySettingsPatch(current, patch);
    store
      .stmt(
        `INSERT INTO settings (owner_id, data, updated_at, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, seq = excluded.seq`,
      )
      .run(store.ownerId, JSON.stringify(next), store.now, store.stamp());
  },

  view_options_set(ctx, a) {
    const { store } = ctx;
    const existing = store
      .stmt('SELECT id FROM view_options WHERE owner_id = ? AND view_key = ?')
      .get(store.ownerId, a.viewKey) as { id: string } | undefined;
    if (existing) {
      store.update('view_options', existing.id, { options: a.options, deletedAt: null });
      return { id: existing.id };
    }
    return {
      id: store.insert<{ id: string }>('view_options', { id: ulid(), viewKey: a.viewKey, options: a.options })
        .id,
    };
  },

  view_options_delete(ctx, a) {
    const existing = ctx.store.where<{ id: string }>('view_options', 'view_key = ?', a.viewKey)[0];
    if (existing) ctx.store.softDelete('view_options', existing.id);
  },
};
