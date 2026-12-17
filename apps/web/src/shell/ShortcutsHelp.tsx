/**
 * Keyboard shortcuts overlay (?): every shortcut by group, searchable, with remapping. Custom keys
 * are synced in view_options under KEYMAP_VIEW_KEY as { [shortcutId]: string[] }.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { run } from '../actions.js';
import { client, useData } from '../data.js';
import {
  comboOf,
  currentKeymap,
  displayBinding,
  findConflicts,
  isModifierOnly,
  keysFor,
  onChordChange,
  SHORTCUTS,
  shortcutDef,
  type Overrides,
  type ShortcutDef,
} from '../keymap.js';
import { fold } from '../search/match.js';
import { Modal } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { openSheet } from '../ui/sheet.js';

export const KEYMAP_VIEW_KEY = 'keymap';

let open = false;
export function openShortcutsHelp(): void {
  if (open) return;
  open = true;
  openSheet((close) => (
    <ShortcutsHelp
      onClose={() => {
        open = false;
        close();
      }}
    />
  ));
}

function storedOverrides(): Overrides {
  const v = Object.values(client.getSnapshot().state.viewOptions).find(
    (o) => o.viewKey === KEYMAP_VIEW_KEY && !o.deletedAt,
  );
  return { ...((v?.options as Overrides | undefined) ?? {}) };
}

function saveOverrides(next: Overrides): void {
  if (!Object.keys(next).length) {
    run({ type: 'view_options_delete', args: { viewKey: KEYMAP_VIEW_KEY } }, { toast: false, undo: false });
    return;
  }
  run(
    { type: 'view_options_set', args: { viewKey: KEYMAP_VIEW_KEY, options: next } },
    { toast: false, undo: false },
  );
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

function setKeys(id: string, keys: string[]): void {
  const def = shortcutDef(id);
  if (!def) return;
  const next = storedOverrides();
  if (sameKeys(keys, def.keys)) delete next[id];
  else next[id] = keys;
  saveOverrides(next);
}

/** Keys rendered as <kbd>s: "g i" shows as G then I. */
export function Binding({ binding }: { binding: string }) {
  return (
    <span className="binding">
      {displayBinding(binding).map((step, i) => (
        <span key={i} className="binding-step">
          {i > 0 && <span className="binding-then">then</span>}
          {step.map((k, j) => (
            <kbd key={j}>{k}</kbd>
          ))}
        </span>
      ))}
    </span>
  );
}

/** The first key of a shortcut, for hints in menus and the palette. */
export function ShortcutHint({ id }: { id: string }) {
  useData(); // re-render when the keymap changes
  const first = keysFor(id)[0];
  return first ? <Binding binding={first} /> : null;
}

/** "G…" badge while the first key of a chord is waiting for the second. */
export function ChordIndicator() {
  const key = useSyncExternalStore(
    (cb) => onChordChange(cb),
    () => pendingChord,
    () => null,
  );
  if (!key) return null;
  return (
    <div className="chord-indicator" role="status">
      <kbd>{displayBinding(key)[0]?.join('+')}</kbd> …
    </div>
  );
}
let pendingChord: string | null = null;
onChordChange((k) => {
  pendingChord = k;
});

export const GROUPS: ShortcutDef['group'][] = [
  'General',
  'Go to',
  'Open',
  'Tasks',
  'Project',
  'Upcoming & calendar',
];

function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  useData();
  const [q, setQ] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const keymap = currentKeymap();
  const overrides = storedOverrides();
  const conflicts = useMemo(() => findConflicts(keymap), [keymap]);
  const conflictFor = (id: string) => conflicts.filter((c) => c.ids.includes(id));

  const query = fold(q.trim());
  const visible = SHORTCUTS.filter((s) => {
    if (!query) return true;
    const keys = (keymap.get(s.id) ?? []).map((b) => displayBinding(b).flat().join(' ')).join(' ');
    return fold(`${s.label} ${s.group} ${keys}`).includes(query);
  });

  return (
    <Modal label="Keyboard shortcuts" onClose={onClose} className="shortcuts">
      <div className="shortcuts-head">
        <h2>Keyboard shortcuts</h2>
        <input
          type="search"
          className="shortcuts-find"
          placeholder="Find a shortcut…"
          aria-label="Find a shortcut"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <p className="shortcuts-note">
        Two-key shortcuts like <Binding binding="g i" /> are pressed one after the other. Click a key to
        change it.
      </p>
      <div className="shortcuts-body">
        {GROUPS.map((group) => {
          const rows = visible.filter((s) => s.group === group);
          if (!rows.length) return null;
          return (
            <section key={group} className="shortcuts-group">
              <h3>{group}</h3>
              <ul>
                {rows.map((s) => {
                  const keys = keymap.get(s.id) ?? [];
                  const custom = !!overrides[s.id];
                  const clash = conflictFor(s.id);
                  return (
                    <li key={s.id} className="shortcut-row">
                      <span className="shortcut-label">
                        {s.label}
                        {clash.length > 0 && (
                          <span
                            className="shortcut-clash"
                            title="These keys are also used by another shortcut"
                          >
                            Also used by{' '}
                            {clash.map((c) => shortcutDef(c.ids.find((x) => x !== s.id)!)?.label).join(', ')}
                          </span>
                        )}
                      </span>
                      <span className="shortcut-keys">
                        {keys.map((b) => (
                          <button
                            key={b}
                            type="button"
                            className="shortcut-key"
                            title="Remove this key"
                            aria-label={`Remove ${displayBinding(b).flat().join(' ')} from ${s.label}`}
                            onClick={() =>
                              setKeys(
                                s.id,
                                keys.filter((k) => k !== b),
                              )
                            }
                          >
                            <Binding binding={b} />
                          </button>
                        ))}
                        {recording === s.id ? (
                          <KeyRecorder
                            onDone={(b) => {
                              setRecording(null);
                              if (b && !keys.includes(b)) setKeys(s.id, [...keys, b]);
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="btn small ghost"
                            aria-label={`Add a key for ${s.label}`}
                            onClick={() => setRecording(s.id)}
                          >
                            +
                          </button>
                        )}
                        {custom && (
                          <button
                            type="button"
                            className="btn small ghost"
                            onClick={() => setKeys(s.id, s.keys)}
                            title="Back to the default keys"
                          >
                            Reset
                          </button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {!visible.length && <p className="empty-note">No shortcut matches “{q}”.</p>}
      </div>
      {Object.keys(overrides).length > 0 && (
        <div className="shortcuts-foot">
          <button type="button" className="btn small" onClick={() => saveOverrides({})}>
            Reset all shortcuts
          </button>
        </div>
      )}
    </Modal>
  );
}

/** Captures the next key press (or two, for a "g x" style chord) as a binding. */
function KeyRecorder({ onDone }: { onDone: (binding: string | null) => void }) {
  const [first, setFirst] = useState<string | null>(null);
  useEffect(() => {
    if (!first) return;
    // A single key if no second key follows soon.
    const t = setTimeout(() => onDone(first), 1200);
    return () => clearTimeout(t);
  }, [first, onDone]);
  return (
    <button
      type="button"
      className="btn small recording"
      autoFocus
      onBlur={() => onDone(first)}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isModifierOnly(e.key)) return;
        if (e.key === 'Escape' && !first) return onDone(null);
        const c = comboOf(e.nativeEvent);
        // Only plain keys can start a chord.
        if (!first && !c.includes('+') && c.length === 1) setFirst(c);
        else onDone(first ? `${first} ${c}` : c);
      }}
    >
      {first ? <>{displayBinding(first)[0]?.join('+')} …</> : 'Press keys…'}
    </button>
  );
}
