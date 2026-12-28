/**
 * The grab bar on top of a bottom sheet (phones): drag it down to close the sheet, or tap it.
 * Moves the surrounding <dialog> or sheet popover with the finger; past 100 px (or a quick flick) it closes.
 */
import { useRef } from 'react';

export function SheetHandle({ onClose }: { onClose: () => void }) {
  const start = useRef<{ y: number; t: number } | null>(null);
  const dialog = (el: HTMLElement) => el.closest<HTMLElement>('.popover-sheet, dialog');
  return (
    <button
      type="button"
      className="sheet-handle"
      aria-label="Close"
      onClick={onClose}
      onTouchStart={(e) => {
        start.current = { y: e.touches[0]!.clientY, t: Date.now() };
      }}
      onTouchMove={(e) => {
        if (!start.current) return;
        const dy = Math.max(0, e.touches[0]!.clientY - start.current.y);
        const d = dialog(e.currentTarget);
        if (d) {
          d.style.transition = 'none';
          d.style.transform = `translateY(${dy}px)`;
        }
      }}
      onTouchEnd={(e) => {
        const s = start.current;
        start.current = null;
        const d = dialog(e.currentTarget);
        if (!s || !d) return;
        const dy = e.changedTouches[0]!.clientY - s.y;
        const fast = dy > 40 && dy / Math.max(1, Date.now() - s.t) > 0.6;
        d.style.transition = '';
        if (dy > 100 || fast) {
          e.preventDefault();
          onClose();
        } else d.style.transform = '';
      }}
    >
      <span />
    </button>
  );
}
