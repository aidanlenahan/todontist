import { Component, type ReactNode } from 'react';
import { reportError } from '../errors.js';

/** A crash in rendering shows a reload screen instead of a blank page, and gets reported. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    const e = error instanceof Error ? error : new Error(String(error));
    if (info.componentStack) e.stack = `${e.stack ?? ''}\nComponents:${info.componentStack}`;
    reportError(e, 'Render');
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="crash">
        <h1>Something went wrong</h1>
        <p>
          Todontist hit an error and couldn’t show this screen. Your tasks are safe; reloading usually fixes
          it.
        </p>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
