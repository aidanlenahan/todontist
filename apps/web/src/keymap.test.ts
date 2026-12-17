import { describe, expect, it } from 'vitest';
import {
  ChordResolver,
  CHORD_MS,
  comboOf,
  dispatchShortcut,
  displayBinding,
  effectiveKeys,
  findConflicts,
  idsFor,
  SHORTCUTS,
} from './keymap.js';

const key = (key: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}, code = '') => ({
  key,
  code,
  ctrlKey: !!mods.ctrl,
  metaKey: false,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
});

describe('comboOf', () => {
  it('names letters, modifiers and symbols', () => {
    expect(comboOf(key('Q', { shift: true }))).toBe('shift+q');
    expect(comboOf(key('k', { ctrl: true }))).toBe('ctrl+k');
    // Shift is part of a symbol, not a modifier.
    expect(comboOf(key('?', { shift: true }))).toBe('?');
    expect(comboOf(key('@', { shift: true }))).toBe('@');
    expect(comboOf(key('Delete', { shift: true }))).toBe('shift+Delete');
  });
  it('uses the physical key for brackets and digits', () => {
    expect(comboOf(key('ü', { ctrl: true }, 'BracketLeft'))).toBe('ctrl+[');
    expect(comboOf(key('º', { ctrl: true, alt: true }, 'Digit0'))).toBe('ctrl+alt+0');
  });
});

describe('dispatchShortcut', () => {
  const press = (k: string) => dispatchShortcut(key(k) as KeyboardEvent, false);
  it('never swallows Space, typing or not', () => {
    expect(dispatchShortcut(key(' ') as KeyboardEvent, true)).toBe(false);
    expect(press(' ')).toBe(false);
  });
  it('still swallows the second key of an unknown chord', () => {
    expect(press('g')).toBe(true); // waiting for the second key
    expect(press('x')).toBe(true); // "g x" is not a shortcut, but "x" must not run on its own
  });
});

describe('ChordResolver', () => {
  const prefixes = new Set(['g', 'o']);
  it('waits for the second key of a chord', () => {
    const r = new ChordResolver();
    expect(r.feed('g', 0, prefixes)).toEqual({ kind: 'pending' });
    expect(r.waiting).toBe('g');
    expect(r.feed('i', 300, prefixes)).toEqual({ kind: 'binding', binding: 'g i' });
    expect(r.waiting).toBeNull();
  });
  it('passes other keys straight through', () => {
    const r = new ChordResolver();
    expect(r.feed('e', 0, prefixes)).toEqual({ kind: 'binding', binding: 'e' });
  });
  it('drops a chord that took too long', () => {
    const r = new ChordResolver();
    r.feed('g', 0, prefixes);
    expect(r.feed('i', CHORD_MS + 1, prefixes)).toEqual({ kind: 'binding', binding: 'i' });
  });
});

describe('keymap', () => {
  it('has unique ids and no conflicts by default', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    expect(findConflicts(effectiveKeys(undefined))).toEqual([]);
  });
  it('flags the same key twice in a scope, and a key that starts a chord', () => {
    const same = findConflicts(effectiveKeys({ 'task-complete': ['e', 'y'] }));
    expect(same).toEqual([{ binding: 'y', ids: ['task-complete', 'task-priority'] }]);
    const prefix = findConflicts(effectiveKeys({ sidebar: ['g'] }));
    expect(prefix.map((c) => c.ids[0])).toContain('sidebar');
  });
  it('flags a remapped key that another scope already uses', () => {
    const c = findConflicts(effectiveKeys({ 'quick-add': ['q', 'n'] }));
    expect(c).toEqual([{ binding: 'n', ids: ['quick-add', 'project-sort-name'] }]);
  });
  it('lets a list key shadow a global one', () => {
    // Ctrl+[ outdents a focused task, else goes back.
    expect(idsFor('ctrl+[', effectiveKeys(undefined), false)).toEqual(['task-outdent', 'back']);
  });
  it('only lets Ctrl/Alt shortcuts that opt in fire while typing', () => {
    const keys = effectiveKeys(undefined);
    expect(idsFor('ctrl+k', keys, true)).toEqual(['palette']);
    expect(idsFor('/', keys, true)).toEqual([]);
    expect(idsFor('ctrl+e', keys, true)).toEqual([]);
  });
  it('applies overrides', () => {
    const keys = effectiveKeys({ 'quick-add': ['n', 'g n'] });
    expect(idsFor('q', keys, false)).toEqual([]);
    expect(idsFor('g n', keys, false)).toEqual(['quick-add']);
  });
  it('displays chords as steps', () => {
    expect(displayBinding('g i')).toEqual([['G'], ['I']]);
    expect(displayBinding('ctrl+shift+c')[0]).toHaveLength(3);
    expect(displayBinding('ctrl++')).toEqual([[expect.any(String), '+']]);
  });
});
