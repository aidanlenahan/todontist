/** Per-task comment counts and sub-task progress, memoized on the tables they read. */
import type { Id } from '@todontist/core';
import type { DataState } from '@todontist/client';

let lastTasks: DataState['tasks'] | null = null;
let lastComments: DataState['comments'] | null = null;
let cache: { comments: Map<Id, number>; children: Map<Id, [number, number]> } = {
  comments: new Map(),
  children: new Map(),
};

export function taskCounts(s: DataState) {
  if (s.tasks !== lastTasks || s.comments !== lastComments) {
    lastTasks = s.tasks;
    lastComments = s.comments;
    const comments = new Map<Id, number>();
    for (const c of Object.values(s.comments)) {
      if (c.taskId) comments.set(c.taskId, (comments.get(c.taskId) ?? 0) + 1);
    }
    const children = new Map<Id, [number, number]>();
    for (const t of Object.values(s.tasks)) {
      if (!t.parentId) continue;
      const cur = children.get(t.parentId) ?? [0, 0];
      children.set(t.parentId, [cur[0] + (t.checked ? 1 : 0), cur[1] + 1]);
    }
    cache = { comments, children };
  }
  return cache;
}
