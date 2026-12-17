/**
 * Keyboard shortcut registry (inventory §7). Every shortcut has an id, a scope and default keys; the
 * person can remap them (synced in view_options "keymap"). One dispatcher resolves each key press,
 * including two-key chords like "g i", and calls the most specific registered handler: a handler that
 * returns false passes the key on (e.g. "t" schedules the focused task, else jumps to today in Upcoming).
 */
import { useEffect, useRef } from 'react';

export type Scope = 'global' | 'list' | 'project' | 'upcoming' | 'calendar';

export interface ShortcutDef {
  id: string;
  group: 'General' | 'Go to' | 'Open' | 'Tasks' | 'Project' | 'Upcoming & calendar';
  label: string;
  keys: string[];
  scope: Scope;
  /** Also fires while typing in a text field (Ctrl/Alt combos only). */
  typing?: boolean;
}

const d = (
  id: string,
  group: ShortcutDef['group'],
  label: string,
  keys: string[],
  scope: Scope,
  typing = false,
): ShortcutDef => ({ id, group, label, keys, scope, typing });

export const SHORTCUTS: ShortcutDef[] = [
  d('quick-add', 'General', 'Add a task (Quick Add)', ['q'], 'global'),
  d('search', 'General', 'Search', ['/', 'f', 'ctrl+f'], 'global', true),
  d('palette', 'General', 'Command palette', ['ctrl+k'], 'global', true),
  d('sidebar', 'General', 'Show or hide the sidebar', ['m'], 'global'),
  d('help', 'General', 'Keyboard shortcuts', ['?'], 'global'),
  d('undo', 'General', 'Undo the last action', ['ctrl+z'], 'global'),
  d('settings', 'General', 'Settings', ['ctrl+,'], 'global', true),
  d('print', 'General', 'Print this view', ['ctrl+p'], 'global', true),
  d('back', 'General', 'Back', ['ctrl+['], 'global'),
  d('forward', 'General', 'Forward', ['ctrl+]'], 'global'),

  d('go-inbox', 'Go to', 'Inbox', ['ctrl+1', 'g i'], 'global', true),
  d('go-today', 'Go to', 'Today', ['ctrl+2', 'g t'], 'global', true),
  d('go-upcoming', 'Go to', 'Upcoming', ['ctrl+3', 'g u'], 'global', true),
  d('go-filters-labels', 'Go to', 'Filters & Labels', ['ctrl+4', 'g l'], 'global', true),
  d('go-project', 'Go to', 'A project…', ['g p'], 'global'),
  d('go-completed', 'Go to', 'Completed', ['g v'], 'global'),
  d('go-activity', 'Go to', 'Activity', ['g a'], 'global'),
  d('go-home', 'Go to', 'Home view', ['g h'], 'global'),

  d('open-palette', 'Open', 'Command palette', ['o p'], 'global'),
  d('open-settings', 'Open', 'Settings', ['o s'], 'global'),
  d('open-templates', 'Open', 'Templates & import', ['o t'], 'global'),
  d('open-notifications', 'Open', 'Notifications', ['o n'], 'global'),

  d('task-down', 'Tasks', 'Next task', ['j', 'ArrowDown'], 'list'),
  d('task-up', 'Tasks', 'Previous task', ['k', 'ArrowUp'], 'list'),
  d('task-open', 'Tasks', 'Open task', ['Enter'], 'list'),
  d('task-edit', 'Tasks', 'Edit task', ['ctrl+e'], 'list'),
  d('task-complete', 'Tasks', 'Complete', ['e'], 'list'),
  d('task-schedule', 'Tasks', 'Schedule', ['t'], 'list'),
  d('task-unschedule', 'Tasks', 'Remove date', ['shift+t'], 'list'),
  d('task-p1', 'Tasks', 'Priority 1', ['1'], 'list'),
  d('task-p2', 'Tasks', 'Priority 2', ['2'], 'list'),
  d('task-p3', 'Tasks', 'Priority 3', ['3'], 'list'),
  d('task-p4', 'Tasks', 'Priority 4', ['4'], 'list'),
  d('task-priority', 'Tasks', 'Priority…', ['y'], 'list'),
  d('task-labels', 'Tasks', 'Labels…', ['l', '@'], 'list'),
  d('task-comment', 'Tasks', 'Comment', ['c'], 'list'),
  d('task-move', 'Tasks', 'Move to project…', ['v'], 'list'),
  d('task-more', 'Tasks', 'More actions', ['.'], 'list'),
  d('task-select', 'Tasks', 'Select / deselect', ['x'], 'list'),
  d('task-toolbar', 'Tasks', 'Go to the selection toolbar', [','], 'list'),
  d('task-clear-selection', 'Tasks', 'Clear selection', ['Escape'], 'list'),
  d('task-delete', 'Tasks', 'Delete', ['shift+Delete', 'shift+Backspace'], 'list'),
  d('task-copy-link', 'Tasks', 'Copy link', ['ctrl+shift+c'], 'list'),
  d('task-indent', 'Tasks', 'Indent (make sub-task)', ['ctrl+]'], 'list'),
  d('task-outdent', 'Tasks', 'Outdent', ['ctrl+['], 'list'),
  d('task-toggle-subtasks', 'Tasks', 'Show or hide sub-tasks', ['shift+e'], 'list'),
  d('task-add-bottom', 'Tasks', 'Add task at the bottom', ['a'], 'list'),
  d('task-add-top', 'Tasks', 'Add task at the top', ['shift+a'], 'list'),

  d('project-add-section', 'Project', 'Add section', ['s'], 'project'),
  d('project-cycle-layout', 'Project', 'Next layout (list, board, calendar, table)', ['shift+v'], 'project'),
  d('project-sort-date', 'Project', 'Sort by date', ['d'], 'project'),
  d('project-sort-priority', 'Project', 'Sort by priority', ['p'], 'project'),
  d('project-sort-name', 'Project', 'Sort by name', ['n'], 'project'),
  d('project-menu', 'Project', 'Project actions', ['w'], 'project'),
  d('project-collapse-all', 'Project', 'Collapse or expand all sub-tasks', ['ctrl+alt+0'], 'project'),

  d('period-today', 'Upcoming & calendar', 'Jump to today', ['t'], 'upcoming'),
  d('period-prev', 'Upcoming & calendar', 'Previous week or period', ['shift+ArrowLeft'], 'upcoming'),
  d('period-next', 'Upcoming & calendar', 'Next week or period', ['shift+ArrowRight'], 'upcoming'),
];

export type ShortcutId = (typeof SHORTCUTS)[number]['id'];
const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));
export const shortcutDef = (id: string) => BY_ID.get(id);

/** Most specific first: a task-list handler that passes falls through to the view, then global. */
const PRECEDENCE: Scope[] = ['list', 'project', 'calendar', 'upcoming', 'global'];

// ── Key names ──────────────────────────────────────────────────────────────

/** "ctrl+shift+k" style name of a key press. Shift is dropped for symbols ("?" not "shift+?"). */
export function comboOf(
  e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
): string {
  let k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.code === 'BracketLeft') k = '[';
  if (e.code === 'BracketRight') k = ']';
  if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  const symbol = k.length === 1 && !/[\p{L}\p{N}]/u.test(k);
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey && !symbol) parts.push('shift');
  parts.push(k);
  return parts.join('+');
}

export const isModifierOnly = (key: string) =>
  ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead'].includes(key);

const NAMES: Record<string, string> = {
  ctrl: navigator.platform?.startsWith('Mac') ? '⌘' : 'Ctrl',
  alt: navigator.platform?.startsWith('Mac') ? '⌥' : 'Alt',
  shift: '⇧',
  ArrowDown: '↓',
  ArrowUp: '↑',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Enter: 'Enter',
  Delete: 'Del',
  Backspace: 'Backspace',
  ' ': 'Space',
};

/** Display parts for a binding: "g i" → [["G"], ["I"]], "ctrl+shift+c" → [["Ctrl","Shift","C"]]. */
export function displayBinding(binding: string): string[][] {
  return binding
    .split(' ')
    .map((step) => step.split(/\+(?!$)/).map((p) => NAMES[p] ?? (p.length === 1 ? p.toUpperCase() : p)));
}

// ── Effective keymap & conflicts ───────────────────────────────────────────

export type Overrides = Record<string, string[]>;

export function effectiveKeys(overrides: Overrides | undefined): Map<string, string[]> {
  return new Map(SHORTCUTS.map((s) => [s.id, overrides?.[s.id] ?? s.keys]));
}

export interface Conflict {
  binding: string;
  ids: [string, string];
}

/** True when both shortcuts have this binding by default: a deliberate overlap (e.g. Ctrl+[ outdents a
 * focused task, else goes back), resolved by scope at run time. */
const builtIn = (binding: string, a: string, b: string) =>
  !!BY_ID.get(a)?.keys.includes(binding) && !!BY_ID.get(b)?.keys.includes(binding);

/**
 * Bindings that can't both work: the same keys on two shortcuts, or a key that is also the first key of
 * a chord. Overlaps that ship by default are left out. (Scopes aren't compared: views nest, so a
 * duplicate in two scopes still shadows one of them somewhere.)
 */
export function findConflicts(keys: Map<string, string[]>): Conflict[] {
  const list: { id: string; binding: string }[] = [];
  for (const [id, bs] of keys) if (BY_ID.has(id)) for (const binding of bs) list.push({ id, binding });
  const out: Conflict[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      if (a.id === b.id) continue;
      if (a.binding === b.binding) {
        if (!builtIn(a.binding, a.id, b.id)) out.push({ binding: a.binding, ids: [a.id, b.id] });
      } else if (b.binding.startsWith(`${a.binding} `) || a.binding.startsWith(`${b.binding} `)) {
        out.push({ binding: a.binding, ids: [a.id, b.id] });
      }
    }
  }
  return out;
}

// ── Chords ─────────────────────────────────────────────────────────────────

export const CHORD_MS = 1500;

/** Turns key presses into bindings, holding the first key of a chord until the second arrives. */
export class ChordResolver {
  private pending: { key: string; at: number } | null = null;

  /** `prefixes`: first keys of the known chords. */
  feed(
    combo: string,
    now: number,
    prefixes: Set<string>,
  ): { kind: 'pending' } | { kind: 'binding'; binding: string } {
    if (this.pending && now - this.pending.at <= CHORD_MS) {
      const binding = `${this.pending.key} ${combo}`;
      this.pending = null;
      return { kind: 'binding', binding };
    }
    this.pending = null;
    if (prefixes.has(combo)) {
      this.pending = { key: combo, at: now };
      return { kind: 'pending' };
    }
    return { kind: 'binding', binding: combo };
  }

  get waiting(): string | null {
    return this.pending?.key ?? null;
  }

  reset(): void {
    this.pending = null;
  }
}

/** Shortcut ids bound to a binding, most specific scope first. */
export function idsFor(binding: string, keys: Map<string, string[]>, typing: boolean): string[] {
  const ids: string[] = [];
  for (const [id, bs] of keys) {
    if (!bs.includes(binding)) continue;
    const def = BY_ID.get(id);
    if (!def) continue;
    if (typing && !(def.typing && /^(ctrl|alt)\+/.test(binding))) continue;
    ids.push(id);
  }
  const rank = (id: string) => PRECEDENCE.indexOf(BY_ID.get(id)!.scope);
  return ids.sort((a, b) => rank(a) - rank(b));
}

// ── Runtime registry ───────────────────────────────────────────────────────

/** Returns false to pass the key on to a less specific handler. */
export type ShortcutHandler = (e: KeyboardEvent) => boolean | void;

const handlers = new Map<string, ShortcutHandler[]>();
let overridesSource: () => Overrides | undefined = () => undefined;
let cache: { src: Overrides | undefined; keys: Map<string, string[]>; prefixes: Set<string> } | null = null;
const resolver = new ChordResolver();
const chordListeners = new Set<(key: string | null) => void>();

export function setOverridesSource(fn: () => Overrides | undefined): void {
  overridesSource = fn;
  cache = null;
}

function currentKeys() {
  const src = overridesSource();
  if (!cache || cache.src !== src) {
    const keys = effectiveKeys(src);
    const prefixes = new Set<string>();
    for (const bs of keys.values()) for (const b of bs) if (b.includes(' ')) prefixes.add(b.split(' ')[0]!);
    cache = { src, keys, prefixes };
  }
  return cache;
}

export const currentKeymap = () => currentKeys().keys;

/** Keys for a shortcut as the person has them now (for hints in menus). */
export const keysFor = (id: string) => currentKeys().keys.get(id) ?? [];

/** The first key of a shortcut as text ("Ctrl+P", "G I"), for menu hints. */
export function shortcutText(id: string): string | undefined {
  const b = keysFor(id)[0];
  return b
    ? displayBinding(b)
        .map((step) => step.join('+'))
        .join(' ')
    : undefined;
}

export function onChordChange(fn: (key: string | null) => void): () => void {
  chordListeners.add(fn);
  return () => chordListeners.delete(fn);
}

/** Registers handlers for some shortcuts while the component is mounted (latest mount wins). */
export function useShortcuts(map: Partial<Record<string, ShortcutHandler>>, deps: unknown[] = []): void {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const entries = Object.keys(ref.current).map((id) => {
      const fn: ShortcutHandler = (e) => ref.current[id]?.(e);
      const list = handlers.get(id) ?? [];
      list.unshift(fn);
      handlers.set(id, list);
      return [id, fn] as const;
    });
    return () => {
      for (const [id, fn] of entries) {
        const list = handlers.get(id);
        const i = list?.indexOf(fn) ?? -1;
        if (list && i >= 0) list.splice(i, 1);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** The single keydown handler (installed by keyboard.ts). Returns true when the key was used. */
export function dispatchShortcut(e: KeyboardEvent, typing: boolean): boolean {
  if (isModifierOnly(e.key)) return false;
  const { keys, prefixes } = currentKeys();
  const combo = comboOf(e);
  // Chords never start while typing.
  const r = typing
    ? { kind: 'binding' as const, binding: combo }
    : resolver.feed(combo, Date.now(), prefixes);
  if (r.kind === 'pending') {
    chordListeners.forEach((l) => l(resolver.waiting));
    return true;
  }
  chordListeners.forEach((l) => l(null));
  for (const id of idsFor(r.binding, keys, typing)) {
    for (const fn of handlers.get(id) ?? []) {
      if (fn(e) !== false) return true;
    }
  }
  // An unknown chord still swallows its second key, so "g x" doesn't run "x". (Compare with the key
  // itself, not by looking for a space: the Space key's own combo is " ".)
  return !typing && r.binding !== combo;
}
