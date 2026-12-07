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
              autoFocus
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
            autoFocus={req.kind === 'confirm'}
            disabled={req.kind === 'prompt' && !value.trim() && !req.allowEmpty}
          >
            {req.confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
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
    if (d && !d.open) d.showModal();
    return () => d?.close();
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
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
