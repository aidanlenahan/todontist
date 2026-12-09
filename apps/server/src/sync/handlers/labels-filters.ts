import { keyAfter, ulid, type Filter, type Label, type Task } from '@todontist/core';
import type { Store } from '../../db/store.js';
import { SyncError } from '../errors.js';
import { renameInFilters } from './common.js';
import type { Handlers } from './types.js';

type Commands =
  'label_add' | 'label_update' | 'label_delete' | 'filter_add' | 'filter_update' | 'filter_delete';

function assertUniqueLabel(store: Store, name: string, exceptId?: string): void {
  const clash = store.where<Label>('labels', 'name = ? COLLATE NOCASE', name).find((l) => l.id !== exceptId);
  if (clash) throw SyncError.invalid(`A label named "${clash.name}" already exists`);
}

/** Tasks (any state) carrying the label, matched case-insensitively. */
function tasksWithLabel(store: Store, name: string, activeOnly: boolean): Task[] {
  const lower = name.toLowerCase();
  return store
    .where<Task>(
      'tasks',
      `labels LIKE ? ESCAPE '\\'${activeOnly ? ' AND checked = 0' : ''}`,
      likePattern(name),
    )
    .filter((t) => t.labels.some((l) => l.toLowerCase() === lower));
}

/** LIKE pattern matching the name as it appears inside the stored JSON array (case-insensitive for ASCII). */
function likePattern(name: string): string {
  const asJson = JSON.stringify(name).slice(1, -1);
  return `%${asJson.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export const labelFilterHandlers: Handlers<Commands> = {
  label_add(ctx, a) {
    assertUniqueLabel(ctx.store, a.name);
    const label = ctx.store.insert<Label>('labels', {
      id: ulid(),
      name: a.name,
      color: a.color ?? 'charcoal',
      orderKey: a.orderKey ?? keyAfter(ctx.store.lastKey('labels', '1 = 1')),
      isFavorite: a.isFavorite ?? false,
    });
    ctx.log({ objectType: 'label', objectId: label.id, eventType: 'added', extraData: { name: label.name } });
    return { id: label.id };
  },

  label_update(ctx, a) {
    const { id, ...patch } = a;
    const before = ctx.store.require<Label>('labels', id);
    if (patch.name !== undefined && patch.name !== before.name) {
      assertUniqueLabel(ctx.store, patch.name, id);
      renameInFilters(ctx.store, 'label', before.name, patch.name);
      const oldLower = before.name.toLowerCase();
      for (const t of tasksWithLabel(ctx.store, before.name, false)) {
        ctx.store.update('tasks', t.id, {
          labels: t.labels.map((l) => (l.toLowerCase() === oldLower ? patch.name! : l)),
        });
      }
      ctx.log({
        objectType: 'label',
        objectId: id,
        eventType: 'updated',
        extraData: { name: patch.name, lastName: before.name },
      });
    }
    ctx.store.update('labels', id, patch);
  },

  label_delete(ctx, a) {
    const label = ctx.store.require<Label>('labels', a.id);
    const lower = label.name.toLowerCase();
    for (const t of tasksWithLabel(ctx.store, label.name, true)) {
      ctx.store.update('tasks', t.id, { labels: t.labels.filter((l) => l.toLowerCase() !== lower) });
    }
    ctx.store.softDelete('labels', label.id);
    ctx.log({
      objectType: 'label',
      objectId: label.id,
      eventType: 'deleted',
      extraData: { name: label.name },
    });
  },

  filter_add(ctx, a) {
    const filter = ctx.store.insert<Filter>('filters', {
      id: ulid(),
      name: a.name,
      query: a.query,
      description: a.description ?? '',
      color: a.color ?? 'charcoal',
      orderKey: a.orderKey ?? keyAfter(ctx.store.lastKey('filters', '1 = 1')),
      isFavorite: a.isFavorite ?? false,
    });
    ctx.log({
      objectType: 'filter',
      objectId: filter.id,
      eventType: 'added',
      extraData: { name: filter.name },
    });
    return { id: filter.id };
  },

  filter_update(ctx, a) {
    const { id, ...patch } = a;
    ctx.store.require<Filter>('filters', id);
    ctx.store.update('filters', id, patch);
  },

  filter_delete(ctx, a) {
    const filter = ctx.store.require<Filter>('filters', a.id);
    ctx.store.softDelete('filters', filter.id);
    ctx.log({
      objectType: 'filter',
      objectId: filter.id,
      eventType: 'deleted',
      extraData: { name: filter.name },
    });
  },
};
