/** Turning "dropped into group X" into commands. */
import { parseDueDate, type Task } from '@todontist/core';
import type { NewCommand } from '@todontist/client';
import { dueOnDate } from '../actions.js';
import type { DropTarget } from './arrange.js';

/** Commands that make `t` belong to `to` (coming from `from`, e.g. the label column it left). */
export function dropCommands(t: Task, to: DropTarget, from: DropTarget | null): NewCommand[] {
  switch (to.kind) {
    case 'date': {
      const due = to.date ? dueOnDate(t, parseDueDate(to.date)!.local.date) : null;
      return [{ type: 'task_update', args: { id: t.id, due } }];
    }
    case 'deadline':
      return [{ type: 'task_update', args: { id: t.id, deadline: to.date ? { date: to.date } : null } }];
    case 'priority':
      return t.priority === to.priority
        ? []
        : [{ type: 'task_update', args: { id: t.id, priority: to.priority } }];
    case 'label': {
      const drop = from?.kind === 'label' && from.label ? from.label.toLowerCase() : null;
      let labels = t.labels.filter((l) => l.toLowerCase() !== drop);
      if (to.label === null) labels = [];
      else if (!labels.some((l) => l.toLowerCase() === to.label!.toLowerCase())) labels.push(to.label);
      return [{ type: 'task_update', args: { id: t.id, labels } }];
    }
    case 'project':
      return t.projectId === to.projectId
        ? []
        : [{ type: 'task_move', args: { id: t.id, projectId: to.projectId } }];
    case 'section':
      if (t.sectionId === to.sectionId && t.projectId === to.projectId && !t.parentId) return [];
      return [
        {
          type: 'task_move',
          args: to.sectionId ? { id: t.id, sectionId: to.sectionId } : { id: t.id, projectId: to.projectId },
        } as NewCommand,
      ];
  }
}

export const sameTarget = (a: DropTarget | null, b: DropTarget | null) =>
  JSON.stringify(a) === JSON.stringify(b);
