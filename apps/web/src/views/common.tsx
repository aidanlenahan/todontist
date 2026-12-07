import { useEffect, type ReactNode } from 'react';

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
  return (
    <header className="view-head">
      <div className="view-title">
        {icon}
        <h1 id="view-title">{title}</h1>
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
