/**
 * Bigger modal forms (project editor, label/filter editors, templates) opened from anywhere:
 * `openSheet((close) => <Editor onClose={close} />)`, rendered by <SheetHost/>.
 */
import { useSyncExternalStore, type ReactNode } from 'react';

type Render = (close: () => void) => ReactNode;

let current: { render: Render; key: number } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const set = (v: typeof current) => {
  current = v;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const openSheet = (render: Render) => set({ render, key: ++seq });
export const closeSheet = () => set(null);

export function SheetHost() {
  const s = useSyncExternalStore(subscribe, () => current);
  if (!s) return null;
  return <SheetFrame key={s.key}>{s.render(closeSheet)}</SheetFrame>;
}

function SheetFrame({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
