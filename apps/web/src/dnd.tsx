/**
 * Drag and drop for trees (tasks with sub-tasks and sections, projects with sub-projects).
 * One DndContext wraps the app so a task can be dropped on a sidebar project. Lists register a
 * handler; while dragging, they read the projection (where the item would land, at which depth)
 * from the drag store to render the preview. Horizontal drag changes the depth.
 */
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardSensorOptions,
  type PointerSensorOptions,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import {
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { Id } from '@todontist/core';
import { toggleSelect } from './selection.js';

export const INDENT_PX = 28;

export interface FlatItem {
  id: string;
  /** Rows that only mark a group boundary (section headers, day headers); never nested under. */
  kind: 'item' | 'header';
  depth: number;
  parentId: Id | null;
  /** For headers: the group they start (section id, date…); null = the first, unnamed group. */
  group?: string | null;
}

export interface Projection {
  depth: number;
  parentId: Id | null;
  /** The group (header) the item lands in, or null for the leading group. */
  group: string | null;
  /** Sibling ids right before/after the new position (same parent and group). */
  beforeId: Id | null;
  afterId: Id | null;
}

export interface DragData {
  kind: 'task' | 'project' | 'column';
  listId: string;
  label: string;
  /** Board cards and columns: 2-D, so the pointer decides the target. */
  board?: boolean;
}

export interface ListHandler {
  /** The list as rendered while `activeId` is dragged (its descendants left out). */
  items: (activeId: string) => FlatItem[];
  maxDepth: number;
  /** Height of the dragged item's sub-tree, so it stays within maxDepth. */
  subtreeHeight?: (id: Id) => number;
  /** Lists without nesting ignore horizontal movement. */
  nesting: boolean;
  onDrop: (id: Id, projection: Projection) => void;
  /** Drop on something outside the list (a sidebar project). */
  onDropOnProject?: (id: Id, projectId: Id) => void;
  /** Own projection (boards); replaces the tree projection. */
  project?: (activeId: string, overId: string) => Projection | null;
}

function projectFor(h: ListHandler, activeId: string, overId: string, offsetX: number): Projection | null {
  if (h.project) return h.project(activeId, overId);
  return getProjection(h.items(activeId), activeId, overId, offsetX, {
    maxDepth: h.maxDepth,
    nesting: h.nesting,
    subtreeHeight: h.subtreeHeight?.(activeId),
  });
}

const lists = new Map<string, ListHandler>();

export function registerList(listId: string, h: ListHandler): () => void {
  lists.set(listId, h);
  return () => {
    if (lists.get(listId) === h) lists.delete(listId);
  };
}

// ── Drag store ────────────────────────────────────────────────────────────

interface DragState {
  activeId: string | null;
  data: DragData | null;
  overId: string | null;
  offsetX: number;
}

let drag: DragState = { activeId: null, data: null, overId: null, offsetX: 0 };
const listeners = new Set<() => void>();
const setDrag = (p: Partial<DragState>) => {
  drag = { ...drag, ...p };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useDrag = () => useSyncExternalStore(subscribe, () => drag);

// ── Projection ────────────────────────────────────────────────────────────

/**
 * Where `activeId` lands when dropped on `overId` with a horizontal offset. `items` must not contain
 * the active item's descendants (they travel with it).
 */
export function getProjection(
  items: FlatItem[],
  activeId: string,
  overId: string,
  offsetX: number,
  opts: { maxDepth: number; nesting: boolean; subtreeHeight?: number },
): Projection | null {
  const activeIndex = items.findIndex((i) => i.id === activeId);
  const overIndex = items.findIndex((i) => i.id === overId);
  if (activeIndex < 0 || overIndex < 0) return null;
  const active = items[activeIndex]!;
  const moved = arrayMove(items, activeIndex, overIndex);
  const prev = moved[overIndex - 1];
  const next = moved[overIndex + 1];

  let depth = 0;
  if (opts.nesting) {
    const projected = active.depth + Math.round(offsetX / INDENT_PX);
    const cap = opts.maxDepth - (opts.subtreeHeight ?? 0);
    const maxDepth = !prev || prev.kind === 'header' ? 0 : Math.min(prev.depth + 1, Math.max(cap, 0));
    const minDepth = next && next.kind === 'item' ? next.depth : 0;
    depth = Math.max(Math.min(projected, maxDepth), Math.min(minDepth, maxDepth));
  }

  let parentId: Id | null = null;
  if (depth > 0 && prev && prev.kind === 'item') {
    if (depth === prev.depth) parentId = prev.parentId;
    else if (depth > prev.depth) parentId = prev.id;
    else
      parentId =
        moved
          .slice(0, overIndex)
          .reverse()
          .find((i) => i.kind === 'item' && i.depth === depth)?.parentId ?? null;
  }

  let group: string | null = null;
  for (let i = overIndex - 1; i >= 0; i--) {
    const it = moved[i]!;
    if (it.kind === 'header') {
      group = it.group ?? null;
      break;
    }
  }

  const sameLevel = (i: FlatItem) => i.kind === 'item' && i.depth === depth && i.parentId === parentId;
  let beforeId: Id | null = null;
  for (let i = overIndex - 1; i >= 0; i--) {
    const it = moved[i]!;
    if (it.kind === 'header' || it.depth < depth) break;
    if (sameLevel(it)) {
      beforeId = it.id;
      break;
    }
  }
  let afterId: Id | null = null;
  for (let i = overIndex + 1; i < moved.length; i++) {
    const it = moved[i]!;
    if (it.kind === 'header' || it.depth < depth) break;
    if (sameLevel(it)) {
      afterId = it.id;
      break;
    }
  }
  return { depth, parentId, group, beforeId, afterId };
}

/** The projection for the current drag over list `listId`, if any. */
export function useProjection(listId: string): { activeId: string; projection: Projection } | null {
  const d = useDrag();
  if (!d.activeId || !d.overId || d.data?.listId !== listId) return null;
  const h = lists.get(listId);
  if (!h) return null;
  const p = projectFor(h, d.activeId, d.overId, d.offsetX);
  return p ? { activeId: d.activeId, projection: p } : null;
}

// ── Sensors & context ─────────────────────────────────────────────────────

/** Mouse and pen only: on touch screens the TouchSensor (press and hold) drags, so swipes and
 * scrolling never start a drag by accident. */
class MouseSensor extends PointerSensor {
  static override activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: e }: ReactPointerEvent, { onActivation }: PointerSensorOptions) => {
        if (e.pointerType === 'touch' || !e.isPrimary || e.button !== 0) return false;
        onActivation?.({ event: e });
        return true;
      },
    },
  ];
}

/** Keyboard dragging starts with Shift+Space (plain Space keeps its usual meaning). */
class ShiftSpaceSensor extends KeyboardSensor {
  static override activators = [
    {
      eventName: 'onKeyDown' as const,
      handler: (event: ReactKeyboardEvent, { onActivation }: KeyboardSensorOptions) => {
        const e = event.nativeEvent;
        if (e.code !== 'Space' || !e.shiftKey) return false;
        if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return false;
        event.preventDefault();
        onActivation?.({ event: e });
        return true;
      },
    },
  ];
}

const collision: CollisionDetection = (args) => {
  const data = args.active.data.current as DragData | undefined;
  const of = (pred: (d: DragData | undefined) => boolean) =>
    args.droppableContainers.filter((c) => pred(c.data.current as DragData | undefined));
  if (data?.kind === 'task' && data.board) {
    const projects = of((d) => d?.kind === 'project');
    const hitProject = pointerWithin({ ...args, droppableContainers: projects });
    if (hitProject.length) return hitProject;
    const mine = of((d) => d?.kind === 'task' && d.listId === data.listId);
    const hits = pointerWithin({ ...args, droppableContainers: mine });
    if (hits.length) {
      // A card under the pointer beats the column it's in.
      const cards = hits.filter((h) => !String(h.id).startsWith('col:'));
      return cards.length ? cards : hits;
    }
    return closestCenter({ ...args, droppableContainers: mine });
  }
  if (data?.kind === 'task') {
    const projects = of((d) => d?.kind === 'project');
    const hit = pointerWithin({ ...args, droppableContainers: projects });
    if (hit.length) return hit;
    return closestCenter({
      ...args,
      droppableContainers: of((d) => d?.kind === 'task' && d.listId === data.listId),
    });
  }
  return closestCenter({
    ...args,
    droppableContainers: of((d) => d?.kind === data?.kind && d?.listId === data?.listId),
  });
};

const labelOf = (c: { data: { current?: unknown } } | null) =>
  (c?.data.current as DragData | undefined)?.label ?? 'item';

const announcements: Announcements = {
  onDragStart: ({ active }) =>
    `Picked up ${labelOf(active)}. Use the arrow keys to move, Space to drop, Escape to cancel.`,
  onDragOver: ({ active, over }) =>
    over
      ? `${labelOf(active)} is over ${labelOf(over)}.`
      : `${labelOf(active)} is no longer over a drop target.`,
  onDragEnd: ({ active, over }) =>
    over ? `Dropped ${labelOf(active)} at ${labelOf(over)}.` : `Dropped ${labelOf(active)}.`,
  onDragCancel: ({ active }) => `Cancelled. ${labelOf(active)} is back where it was.`,
};

/**
 * How long a finger must rest before it picks something up. Shorter holds are easily reached by
 * accident: people often rest a finger on the list for a moment before sliding it to scroll.
 */
const TOUCH_HOLD_MS = 500;

/** A long press on a touch screen, which browsers also report as a right-click. */
export const isTouchContextMenu = (e: { nativeEvent: Event }) =>
  (e.nativeEvent as PointerEvent).pointerType === 'touch';

export function DndRoot({ children }: { children: ReactNode }) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: TOUCH_HOLD_MS, tolerance: 6 } }),
    useSensor(ShiftSpaceSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: [], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  const reset = () => setDrag({ activeId: null, data: null, overId: null, offsetX: 0 });

  const onStart = (e: DragStartEvent) =>
    setDrag({
      activeId: String(e.active.id),
      data: (e.active.data.current as DragData) ?? null,
      overId: String(e.active.id),
      offsetX: 0,
    });
  const onMove = (e: DragMoveEvent) => {
    if (Math.round(e.delta.x / INDENT_PX) !== Math.round(drag.offsetX / INDENT_PX))
      setDrag({ offsetX: e.delta.x });
  };
  const onOver = (e: DragOverEvent) => setDrag({ overId: e.over ? String(e.over.id) : null });
  const onEnd = (e: DragEndEvent) => {
    const data = e.active.data.current as DragData | undefined;
    const over = e.over;
    const offsetX = e.delta.x;
    reset();
    // Press and hold on a touch screen without moving: select the task instead (multi-select).
    if (
      data?.kind === 'task' &&
      typeof TouchEvent !== 'undefined' &&
      e.activatorEvent instanceof TouchEvent &&
      Math.hypot(e.delta.x, e.delta.y) < 8
    ) {
      navigator.vibrate?.(15);
      toggleSelect(String(e.active.id));
      return;
    }
    if (!data || !over) return;
    const h = lists.get(data.listId);
    if (!h) return;
    const overData = over.data.current as DragData | undefined;
    const id = String(e.active.id);
    if (data.kind === 'task' && overData?.kind === 'project') {
      h.onDropOnProject?.(id, projectIdOf(over.id));
      return;
    }
    const p = projectFor(h, id, String(over.id), offsetX);
    if (p) h.onDrop(id, p);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onStart}
      onDragMove={onMove}
      onDragOver={onOver}
      onDragEnd={onEnd}
      onDragCancel={reset}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'Press Shift and Space to pick up. Use the arrow keys to move, Space to drop, Escape to cancel.',
        },
      }}
    >
      {children}
      <DragGhost />
    </DndContext>
  );
}

function DragGhost() {
  const d = useDrag();
  return (
    <DragOverlay dropAnimation={null}>
      {d.data ? <div className={`drag-ghost drag-ghost-${d.data.kind}`}>{d.data.label}</div> : null}
    </DragOverlay>
  );
}

/** Sidebar project rows use ids "project:<id>" (task rows use the task id). */
export const projectDragId = (id: Id) => `project:${id}`;
export const projectIdOf = (dragId: UniqueIdentifier) => String(dragId).replace(/^project:/, '');
