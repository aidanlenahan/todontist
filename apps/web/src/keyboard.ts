/**
 * Global keyboard shortcuts. Single keys only fire outside text fields. (A remappable registry with
 * scopes and a help overlay is Phase 11; this covers the shell and task lists.)
 */
import { useEffect } from 'react';

export type KeyHandler = (e: KeyboardEvent) => boolean | void;

const handlers: KeyHandler[] = [];

/** Registers a handler (most recent first). Returning true marks the key as handled. */
export function useKeys(handler: KeyHandler, deps: unknown[] = []): void {
  useEffect(() => {
    handlers.unshift(handler);
    return () => {
      const i = handlers.indexOf(handler);
      if (i >= 0) handlers.splice(i, 1);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
}

/** "ctrl+shift+k" style description of a key event (ctrl = Ctrl or ⌘). */
export function combo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.code === 'BracketLeft') k = '[';
  if (e.code === 'BracketRight') k = ']';
  if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  parts.push(k);
  return parts.join('+');
}

let installed = false;
export function installKeyboard(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    // Keys inside an open dialog belong to it (except the task modal, which opts in).
    const dlg = document.querySelector('dialog[open]:not([data-keys])');
    if (dlg) return;
    // Popovers (scheduler, menus) handle their own keys; Enter/Space on a button or link activates it.
    const t = e.target instanceof Element ? e.target : null;
    if (t?.closest('.popover')) return;
    if ((e.key === 'Enter' || e.key === ' ') && t?.closest('button, a[href], [role="button"]')) return;
    for (const h of [...handlers]) {
      if (h(e)) {
        e.preventDefault();
        return;
      }
    }
  });
}
