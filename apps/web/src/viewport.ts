/**
 * The part of the screen that is really visible. iPhones don't shrink the page when the keyboard
 * opens, they cover it, so anything pinned to the bottom ends up behind the keys. This keeps
 * `--vv-h` (visible height), `--kb-inset` (how much of the bottom is covered) and `html.kb-open` up
 * to date for the stylesheet.
 */

/** Smaller differences are browser bars, not a keyboard. */
const MIN_KEYBOARD = 80;

/** How many px at the bottom of the page the keyboard covers (0 when it's closed). */
export function keyboardInset(v: {
  /** window.innerHeight */
  page: number;
  /** visualViewport.height and offsetTop */
  height: number;
  top: number;
  scale: number;
}): number {
  if (v.scale > 1.01) return 0; // zoomed in: the visible part is small for another reason
  const inset = Math.round(v.page - v.height - v.top);
  return inset >= MIN_KEYBOARD ? inset : 0;
}

/** Edges of the visible area, in the coordinates `position: fixed` uses. */
export function visibleArea(): { top: number; bottom: number; left: number; right: number } {
  const v = window.visualViewport;
  const sat = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0;
  if (!v || v.scale > 1.01) return { top: sat, bottom: innerHeight, left: 0, right: innerWidth };
  return {
    top: Math.max(sat, v.offsetTop),
    bottom: v.offsetTop + v.height,
    left: v.offsetLeft,
    right: v.offsetLeft + v.width,
  };
}

let installed = false;
export function installViewport(): void {
  const v = window.visualViewport;
  if (installed || !v) return;
  installed = true;
  const root = document.documentElement;
  let wasOpen = false;
  const update = () => {
    const inset = keyboardInset({ page: innerHeight, height: v.height, top: v.offsetTop, scale: v.scale });
    root.style.setProperty('--vv-h', `${Math.round(v.height)}px`);
    root.style.setProperty('--kb-inset', `${inset}px`);
    const open = inset > 0;
    root.classList.toggle('kb-open', open);
    if (open && !wasOpen) {
      // Sheets just moved up: keep the field being typed in on screen.
      requestAnimationFrame(() => {
        const el = document.activeElement;
        if (el instanceof HTMLElement && el.closest('dialog, .popover'))
          el.scrollIntoView({ block: 'nearest' });
      });
    }
    // iOS can leave the page scrolled by a few px after the keyboard closes.
    if (!open && wasOpen && (scrollX || scrollY)) scrollTo(0, 0);
    wasOpen = open;
  };
  v.addEventListener('resize', update);
  v.addEventListener('scroll', update);
  update();
}
