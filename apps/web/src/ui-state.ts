/** Small UI state shared across the shell: sidebar open/closed, Quick Add modal. */
import { useSyncExternalStore } from 'react';

interface UiState {
  /** Desktop: sidebar shown. Mobile: drawer open. */
  sidebarOpen: boolean;
  quickAdd: { open: boolean; defaults?: QuickAddDefaults };
}

export interface QuickAddDefaults {
  projectId?: string;
  sectionId?: string | null;
  parentId?: string;
  /** Date for the new task when the text names none (YYYY-MM-DD), e.g. in Today or Upcoming. */
  dueDate?: string;
  /** Label to add (label views). */
  label?: string;
  /** With dueDate: a time of day "HH:mm" (calendar slots). */
  dueTime?: string;
  /** Duration in minutes when the text names none (calendar slots). */
  duration?: number;
  /** Starting text and description (shared from another app). */
  text?: string;
  description?: string;
}

const MOBILE = '(max-width: 767px)';
export const isMobile = () => typeof matchMedia !== 'undefined' && matchMedia(MOBILE).matches;
/** Re-renders when the window crosses the phone width. */
export const useMobile = () =>
  useSyncExternalStore(
    (l) => {
      const mq = matchMedia(MOBILE);
      mq.addEventListener('change', l);
      return () => mq.removeEventListener('change', l);
    },
    isMobile,
    () => false,
  );
/** Fields in pickers only take the focus by themselves when that doesn't open a keyboard over them. */
export const focusPickers = () =>
  typeof matchMedia === 'undefined' || !matchMedia('(pointer: coarse)').matches;

function initialSidebar(): boolean {
  if (isMobile()) return false;
  try {
    return localStorage.getItem('todontist.sidebar') !== 'closed';
  } catch {
    return true;
  }
}

let ui: UiState = { sidebarOpen: initialSidebar(), quickAdd: { open: false } };
const listeners = new Set<() => void>();
const set = (p: Partial<UiState>) => {
  ui = { ...ui, ...p };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useUi = () => useSyncExternalStore(subscribe, () => ui);

export function setSidebar(open: boolean): void {
  set({ sidebarOpen: open });
  if (!isMobile()) {
    try {
      localStorage.setItem('todontist.sidebar', open ? 'open' : 'closed');
    } catch {
      // ignore
    }
  }
}
export const toggleSidebar = () => setSidebar(!ui.sidebarOpen);
/** On phones the drawer closes after navigating. */
export const closeDrawerOnMobile = () => {
  if (isMobile() && ui.sidebarOpen) set({ sidebarOpen: false });
};

export const openQuickAdd = (defaults?: QuickAddDefaults) => set({ quickAdd: { open: true, defaults } });
export const closeQuickAdd = () => set({ quickAdd: { open: false } });
