/**
 * Modal dialogs on the native <dialog> element (focus trap, Esc, top layer for free).
 * `confirm()` and `prompt()` return promises and render through <DialogHost/>.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

interface ConfirmRequest {
  kind: 'confirm';
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

interface PromptRequest {
  kind: 'prompt';
  title: string;
  label: string;
  initial: string;
  confirmLabel: string;
  allowEmpty: boolean;
  resolve: (value: string | null) => void;
}

type Request = ConfirmRequest | PromptRequest;

let current: Request | null = null;
const listeners = new Set<() => void>();
const set = (r: Request | null) => {
  current = r;
  listeners.forEach((l) => l());
};

export function confirmDialog(opts: {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  cancelCurrent();
  return new Promise((resolve) =>
    set({
      kind: 'confirm',
      title: opts.title,
      body: opts.body,
      confirmLabel: opts.confirmLabel ?? 'OK',
      danger: opts.danger ?? false,
      resolve,
    }),
  );
}

export function promptDialog(opts: {
  title: string;
  label: string;
  initial?: string;
  confirmLabel?: string;
  /** Accept an empty value (clearing a description); otherwise empty submits are ignored. */
  allowEmpty?: boolean;
}): Promise<string | null> {
  cancelCurrent();
  return new Promise((resolve) =>
    set({
      kind: 'prompt',
      title: opts.title,
      label: opts.label,
      initial: opts.initial ?? '',
      confirmLabel: opts.confirmLabel ?? 'Save',
      allowEmpty: opts.allowEmpty ?? false,
      resolve,
    }),
  );
}

function cancelCurrent() {
  if (current?.kind === 'confirm') current.resolve(false);
  else if (current) current.resolve(null);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function DialogHost() {
  const req = useSyncExternalStore(subscribe, () => current);
  if (!req) return null;
  return <DialogView key={req.title + req.kind} req={req} />;
}

function DialogView({ req }: { req: Request }) {
  const [value, setValue] = useState(req.kind === 'prompt' ? req.initial : '');

  const finish = (ok: boolean) => {
    set(null);
    if (req.kind === 'confirm') req.resolve(ok);
    else req.resolve(ok && (value.trim() || req.allowEmpty) ? value.trim() : null);
  };

  return (
    <Modal label={req.title} onClose={() => finish(false)} className="dialog-small">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          finish(true);
        }}
      >
        <h2 className="dialog-title">{req.title}</h2>
        {req.kind === 'confirm' && req.body && <div className="dialog-body">{req.body}</div>}
        {req.kind === 'prompt' && (
          <label className="field">
            <span>{req.label}</span>
            <input
              data-autofocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              maxLength={req.allowEmpty ? 2000 : 120}
            />
          </label>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => finish(false)}>
            Cancel
          </button>
          <button
            type="submit"
            className={`btn ${req.kind === 'confirm' && req.danger ? 'btn-danger' : 'btn-primary'}`}
            data-autofocus={req.kind === 'confirm' && !req.danger ? true : undefined}
            disabled={req.kind === 'prompt' && !value.trim() && !req.allowEmpty}
          >
            {req.confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── The open modals, topmost last ─────────────────────────────────────────

let stack: HTMLDialogElement[] = [];
const stackListeners = new Set<() => void>();
const setStack = (next: HTMLDialogElement[]) => {
  stack = next;
  stackListeners.forEach((l) => l());
};

/** The modal on top, or null. Only things inside it can be seen above it or tapped. */
export const useTopModal = () =>
  useSyncExternalStore(
    (l) => {
      stackListeners.add(l);
      return () => stackListeners.delete(l);
    },
    () => stack.at(-1) ?? null,
  );

/** Whether a point is outside a box: a press on the dialog's own padding is not on its backdrop. */
export const isOutside = (
  r: { left: number; right: number; top: number; bottom: number },
  x: number,
  y: number,
): boolean => x < r.left || x > r.right || y < r.top || y > r.bottom;

/** Focuses the field marked data-autofocus, with the caret at its end. */
function focusFirst(d: HTMLDialogElement): void {
  const el = d.querySelector<HTMLElement>('[data-autofocus]');
  if (!el) return;
  el.focus();
  if (el instanceof HTMLTextAreaElement) el.setSelectionRange(el.value.length, el.value.length);
}

/** A <dialog> shown modally; a click on the backdrop or Esc calls onClose. */
export function Modal({
  label,
  onClose,
  className,
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const inner = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = inner.current;
    if (!d) return;
    if (!d.open) d.showModal();
    setStack([...stack.filter((x) => x !== d), d]);
    // Children mount before the dialog opens, so their own focus() calls come too early.
    focusFirst(d);
    return () => {
      setStack(stack.filter((x) => x !== d));
      d.close();
    };
  }, []);
  return (
    <dialog
      ref={inner}
      className={`modal ${className ?? ''}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (isOutside(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
