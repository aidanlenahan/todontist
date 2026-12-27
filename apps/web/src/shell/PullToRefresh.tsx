/**
 * Pull down at the top of the list (touch screens) to sync now: the installed app has no browser
 * reload gesture. Renders the small indicator that grows as you pull.
 */
import { useEffect, useRef, useState } from 'react';
import { client } from '../data.js';
import { Icon } from '../ui/icons.js';

const TRIGGER = 64;

export function PullToRefresh({ scroller }: { scroller: () => HTMLElement | null }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const state = useRef({ startY: 0, active: false, dy: 0 });

  useEffect(() => {
    const el = scroller();
    if (!el || !matchMedia('(pointer: coarse)').matches) return;
    const s = state.current;
    const onStart = (e: TouchEvent) => {
      s.active =
        el.scrollTop <= 0 &&
        e.touches.length === 1 &&
        !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"], .task-row.swiping');
      s.startY = e.touches[0]!.clientY;
      s.dy = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (!s.active) return;
      // Already handled: the finger is dragging or swiping a task.
      if (e.defaultPrevented) {
        s.active = false;
        s.dy = 0;
        setPull(0);
        return;
      }
      const dy = e.touches[0]!.clientY - s.startY;
      if (dy <= 0 || el.scrollTop > 0) {
        if (s.dy) setPull(0);
        s.dy = 0;
        return;
      }
      e.preventDefault();
      s.dy = Math.min(dy * 0.5, TRIGGER + 24);
      setPull(s.dy);
    };
    const onEnd = () => {
      if (!s.active) return;
      s.active = false;
      const go = s.dy >= TRIGGER;
      s.dy = 0;
      setPull(0);
      if (!go) return;
      navigator.vibrate?.(10);
      setBusy(true);
      void client
        .syncNow()
        .catch(() => {})
        .finally(() => setBusy(false));
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [scroller]);

  const h = busy ? 36 : pull;
  if (!h) return null;
  return (
    <div
      className={`pull-indicator ${pull >= TRIGGER ? 'armed' : ''}`}
      style={{ height: h }}
      aria-live="polite"
    >
      <Icon name="sync" size={15} />
      {busy ? 'Syncing…' : pull >= TRIGGER ? 'Release to sync' : 'Pull to sync'}
    </div>
  );
}
