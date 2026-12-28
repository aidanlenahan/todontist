/**
 * Popovers and menus rendered in a portal, positioned next to an anchor element or a point
 * (context menus). On phones they are sheets at the bottom of the screen. Outside click and Esc close them; menus get arrow-key navigation.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobile } from '../ui-state.js';
import { visibleArea } from '../viewport.js';
import { Icon, type IconName } from './icons.js';
import { SheetHandle } from './sheet-handle.js';

export type Anchor = HTMLElement | { x: number; y: number };

function anchorRect(a: Anchor): DOMRect {
  if (a instanceof HTMLElement) return a.getBoundingClientRect();
  return new DOMRect(a.x, a.y, 0, 0);
}

export function Popover({
  anchor,
  onClose,
  children,
  className,
  placement = 'bottom-start',
  label,
  role = 'dialog',
}: {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  placement?: 'bottom-start' | 'bottom-end' | 'right-start';
  label?: string;
  role?: 'dialog' | 'menu' | 'listbox';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const sheet = useMobile();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || sheet) return;
    const place = () => {
      const r = anchorRect(anchor);
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let left =
        placement === 'bottom-end' ? r.right - w : placement === 'right-start' ? r.right + 4 : r.left;
      let top = placement === 'right-start' ? r.top : r.bottom + 4;
      const area = visibleArea();
      if (left + w > area.right - 8) left = area.right - w - 8;
      if (left < area.left + 8) left = area.left + 8;
      if (top + h > area.bottom - 8) {
        const above = (anchor instanceof HTMLElement ? r.top : top) - h - 4;
        // Neither below nor above fits: pin to the bottom edge (content scrolls).
        top = above >= area.top + 8 ? above : Math.max(area.top + 8, area.bottom - h - 8);
      }
      setPos((p) => (p && p.top === top && p.left === left ? p : { top, left }));
    };
    place();
    // Panels inside (scheduler time/repeat views) change the size: keep it on screen.
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [anchor, placement, sheet]);

  // A sheet covers what opened it, so it takes the focus even when no field in it does.
  useEffect(() => {
    const el = ref.current;
    if (sheet && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [sheet]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      // The backdrop closes on click: closing on press would let the click land on what's under it.
      if (ref.current?.contains(t) || backdrop.current?.contains(t)) return;
      if (anchor instanceof HTMLElement && anchor.contains(t)) return;
      onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        // preventDefault too, or a surrounding <dialog> (Quick Add, task detail) closes as well.
        e.preventDefault();
        e.stopPropagation();
        onClose();
        if (anchor instanceof HTMLElement) anchor.focus();
      }
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor, onClose]);

  // Inside an open <dialog> the portal must live in the dialog to stay in the top layer.
  const host = (anchor instanceof HTMLElement && anchor.closest('dialog')) || document.body;
  if (sheet)
    return createPortal(
      <>
        <div
          ref={backdrop}
          className="popover-backdrop"
          aria-hidden="true"
          onClick={(e) => {
            e.stopPropagation(); // through the portal it would reach the row that opened the sheet
            onClose();
          }}
        />
        <div
          ref={ref}
          tabIndex={-1}
          className={`popover popover-sheet ${className ?? ''}`}
          role={role}
          aria-label={label}
        >
          <SheetHandle onClose={onClose} />
          {children}
        </div>
      </>,
      host,
    );
  return createPortal(
    <div
      ref={ref}
      className={`popover ${className ?? ''}`}
      role={role}
      aria-label={label}
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}
    >
      {children}
    </div>,
    host,
  );
}

export interface MenuItem {
  label: string;
  icon?: IconName;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | 'separator' | { heading: string } | { custom: ReactNode };

export function Menu({
  anchor,
  items,
  onClose,
  label,
  placement,
}: {
  anchor: Anchor;
  items: MenuEntry[];
  onClose: () => void;
  label: string;
  placement?: 'bottom-start' | 'bottom-end' | 'right-start';
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    const items = [
      ...(listRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([disabled]), [role="menuitemcheckbox"]',
      ) ?? []),
    ];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
    else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
    else if (e.key === 'Home') items[0]?.focus();
    else if (e.key === 'End') items.at(-1)?.focus();
    else if (e.key === 'Tab') onClose();
    else return;
    e.preventDefault();
  };

  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      role="menu"
      label={label}
      placement={placement}
      className="menu"
    >
      <div ref={listRef} onKeyDown={onKeyDown}>
        {items.map((it, i) => {
          if (it === 'separator') return <hr key={i} className="menu-sep" />;
          if ('heading' in it)
            return (
              <div key={i} className="menu-heading" role="presentation">
                {it.heading}
              </div>
            );
          if ('custom' in it) return <div key={i}>{it.custom}</div>;
          return (
            <button
              key={i}
              type="button"
              role={it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={it.checked}
              className={`menu-item ${it.danger ? 'danger' : ''}`}
              disabled={it.disabled}
              tabIndex={-1}
              onClick={() => {
                onClose();
                it.onSelect();
              }}
            >
              {it.icon ? <Icon name={it.icon} size={16} /> : <span className="menu-icon-space" />}
              <span className="menu-label">{it.label}</span>
              {it.checked && <Icon name="check" size={16} />}
              {it.hint && <kbd className="menu-hint">{it.hint}</kbd>}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}

/** State helper: `const m = useAnchor(); <button onClick={m.toggle}>; {m.anchor && <Menu anchor={m.anchor} …/>}` */
export function useAnchor() {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  return {
    anchor,
    open: (a: Anchor) => setAnchor(a),
    close: () => setAnchor(null),
    toggle: (e: { currentTarget: HTMLElement }) => {
      const el = e.currentTarget;
      setAnchor((cur) => (cur ? null : el));
    },
  };
}
