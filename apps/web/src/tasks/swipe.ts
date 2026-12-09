/**
 * Swipe a task row sideways on touch screens: right to complete, left to schedule. Only engages when
 * the finger moves mostly sideways (vertical scrolling is untouched), and before the touch-drag hold
 * (250 ms) kicks in. The row follows the finger through the CSS variable --swipe-x, and data-swipe
 * says which action a release would run (shown by the coloured strip behind the row).
 */
import { useEffect, useRef, type RefObject } from 'react';

export const SWIPE_TRIGGER = 80;
const ENGAGE = 12;

export type SwipeDir = 'right' | 'left';

/** What a release at this offset does. */
export const swipeAction = (dx: number): SwipeDir | null =>
  dx >= SWIPE_TRIGGER ? 'right' : dx <= -SWIPE_TRIGGER ? 'left' : null;

/** Rubber-band past the trigger point, so the row never flies off. */
export const swipeOffset = (dx: number): number => {
  const a = Math.abs(dx);
  const out = a <= SWIPE_TRIGGER ? a : SWIPE_TRIGGER + (a - SWIPE_TRIGGER) * 0.35;
  return Math.sign(dx) * Math.min(out, 160);
};

export function useSwipe(
  ref: RefObject<HTMLElement | null>,
  handlers: { onRight?: () => void; onLeft?: (el: HTMLElement) => void },
  enabled = true,
): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let startX = 0;
    let startY = 0;
    let mode: 'idle' | 'pending' | 'swipe' | 'scroll' = 'idle';
    let dx = 0;

    const reset = () => {
      mode = 'idle';
      el.style.removeProperty('--swipe-x');
      el.removeAttribute('data-swipe');
      el.classList.remove('swiping');
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || (e.target as HTMLElement).closest('button, a, input, textarea')) return;
      startX = e.touches[0]!.clientX;
      startY = e.touches[0]!.clientY;
      dx = 0;
      mode = 'pending';
    };
    const onMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'scroll') return;
      const t = e.touches[0]!;
      const mx = t.clientX - startX;
      const my = t.clientY - startY;
      if (mode === 'pending') {
        if (Math.abs(my) > ENGAGE && Math.abs(my) > Math.abs(mx)) return void (mode = 'scroll');
        if (Math.abs(mx) < ENGAGE || Math.abs(mx) < Math.abs(my) * 1.5) return;
        mode = 'swipe';
        el.classList.add('swiping');
      }
      e.preventDefault();
      dx = mx;
      el.style.setProperty('--swipe-x', `${swipeOffset(dx)}px`);
      const action = swipeAction(dx);
      const dir = dx > 0 ? 'right' : 'left';
      el.setAttribute('data-swipe', action ? `${dir} armed` : dir);
    };
    const onEnd = () => {
      const was = mode;
      const action = swipeAction(dx);
      reset();
      if (was !== 'swipe' || !action) return;
      navigator.vibrate?.(10);
      if (action === 'right') latest.current.onRight?.();
      else latest.current.onLeft?.(el);
    };
    // A swipe must not also be read as a tap.
    const onClick = (e: MouseEvent) => {
      if (Math.abs(dx) >= ENGAGE) {
        e.stopPropagation();
        e.preventDefault();
        dx = 0;
      }
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', reset);
    el.addEventListener('click', onClick, true);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', reset);
      el.removeEventListener('click', onClick, true);
    };
  }, [ref, enabled]);
}
