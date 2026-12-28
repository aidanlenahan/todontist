import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobile } from '../ui-state.js';

/** Where the top bar shows the view's title on phones. */
export const TITLE_SLOT = 'topbar-title';

export function ViewHeader({
  title,
  subtitle,
  actions,
  icon,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  const mobile = useMobile();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(mobile ? document.getElementById(TITLE_SLOT) : null), [mobile]);
  const heading = (
    <>
      {icon}
      <h1 id="view-title">{title}</h1>
    </>
  );
  if (slot && !subtitle && !actions) return createPortal(heading, slot);
  return (
    <header className="view-head">
      {slot && createPortal(heading, slot)}
      <div className="view-title">
        {!slot && heading}
        {subtitle && <span className="view-sub">{subtitle}</span>}
      </div>
      {actions && <div className="view-actions">{actions}</div>}
    </header>
  );
}

/** Sets the document title while a view is shown. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} · Todontist` : 'Todontist';
  }, [title]);
}

export function Loading() {
  return <p className="muted loading">Loading your tasks…</p>;
}
