/** Shortcut keys as they appear around the app (menus, the palette, the chord badge). */
import { useSyncExternalStore } from 'react';
import { useData } from '../data.js';
import { displayBinding, keysFor, onChordChange } from '../keymap.js';

/** view_options key the remapped shortcuts are synced under. */
export const KEYMAP_VIEW_KEY = 'keymap';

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
