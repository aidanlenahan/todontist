/** Text size, kept on this device (a phone and a desktop rarely want the same one). */
import { useSyncExternalStore } from 'react';

export const TEXT_SIZES = [
  { id: 'small', label: 'Small' },
  { id: 'default', label: 'Default' },
  { id: 'large', label: 'Large' },
  { id: 'xlarge', label: 'Largest' },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]['id'];

const KEY = 'todontist.textSize';

export const parseTextSize = (v: string | null): TextSize =>
  TEXT_SIZES.find((t) => t.id === v)?.id ?? 'default';

let size: TextSize = 'default';
const listeners = new Set<() => void>();

function apply(next: TextSize): void {
  size = next;
  document.documentElement.dataset.text = next;
  listeners.forEach((l) => l());
}

/** Before the first paint (main.tsx). */
export function applyCachedTextSize(): void {
  try {
    apply(parseTextSize(localStorage.getItem(KEY)));
  } catch {
    apply('default');
  }
}

export function setTextSize(next: TextSize): void {
  apply(next);
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // private mode: only until the app closes
  }
}

export const useTextSize = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => size,
  );
