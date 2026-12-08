/** Global keydown listener: hands each key press to the shortcut registry (keymap.ts). */
import { dispatchShortcut } from './keymap.js';

export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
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
    if (dispatchShortcut(e, isTyping(e))) e.preventDefault();
  });
}
