import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';
import { registerServiceWorker } from './pwa.js';
import { handleEntryPoint } from './share.js';
import { applyCachedTextSize } from './text-size.js';
import { applyCachedTheme } from './theme.js';
import { installViewport } from './viewport.js';
import { installErrorReporting } from './errors.js';
import { ErrorBoundary } from './ui/ErrorBoundary.js';

installErrorReporting();
applyCachedTheme();
applyCachedTextSize();
installViewport();
// Home-screen shortcut or share sheet: open Quick Add (before the router reads the URL).
handleEntryPoint();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// iOS ignores user-scalable=no for pinches; stop its gesture events too.
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// The service worker only exists in production builds (vite-plugin-pwa, injectManifest).
if (import.meta.env.PROD) registerServiceWorker();
