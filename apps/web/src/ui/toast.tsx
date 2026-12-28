/** Toasts: short status messages, optionally with one action (Undo). Announced politely. */
import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTopModal } from './dialog.js';

export interface Toast {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
  /** The action (client undo id) its Undo button reverts. */
  undoId?: string;
  /** ms; 0 = stays until dismissed */
  timeout: number;
  tone?: 'info' | 'error';
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showToast(t: Omit<Toast, 'id' | 'timeout'> & { timeout?: number }): number {
  const toast: Toast = { timeout: t.action ? 8000 : 4000, ...t, id: nextId++ };
  // Keep at most three; a new undo toast replaces older undo toasts.
  const undo = (x: Toast) => x.action?.label === 'Undo';
  toasts = [...toasts.filter((x) => !(undo(toast) && undo(x))).slice(-2), toast];
  emit();
  return toast.id;
}

/** Runs the newest toast's Undo, if one is showing (Ctrl+Z). Returns false when there is none. */
export function runUndoToast(): boolean {
  const t = [...toasts].reverse().find((x) => x.action?.label === 'Undo');
  if (!t) return false;
  t.action!.run();
  dismissToast(t.id);
  return true;
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/** Hides the toast of an action that was undone another way (Ctrl+Z). */
export function dismissUndoToast(undoId: string): void {
  const t = toasts.find((x) => x.undoId === undoId);
  if (t) dismissToast(t.id);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts);
  // An open <dialog> covers and blocks everything outside it, so the toasts move into the top one.
  const modal = useTopModal();
  const box = (
    <div className="toaster" role="status" aria-live="polite">
      {list.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
  return modal ? createPortal(box, modal) : box;
}

function ToastItem({ toast }: { toast: Toast }) {
  useEffect(() => {
    if (!toast.timeout) return;
    const id = setTimeout(() => dismissToast(toast.id), toast.timeout);
    return () => clearTimeout(id);
  }, [toast]);
  return (
    <div className={`toast ${toast.tone === 'error' ? 'toast-error' : ''}`}>
      <span>{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            toast.action!.run();
            dismissToast(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>
        ×
      </button>
    </div>
  );
}
