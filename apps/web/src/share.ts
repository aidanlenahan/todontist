/**
 * Entry points from outside the app: the manifest's shortcuts (/app/add) and the share target
 * (/app/share?title=&text=&url=, from a phone's share sheet). Both open Quick Add over the home view.
 */
import { openQuickAdd } from './ui-state.js';

const URL_RE = /https?:\/\/\S+/;

/** Turns shared title/text/url into a task name and description. Links go in the description, so
 * Quick Add doesn't read their # or @ as a project or label. */
export function sharedTask(p: URLSearchParams): { text: string; description: string } {
  const title = p.get('title')?.trim() ?? '';
  let text = p.get('text')?.trim() ?? '';
  let url = p.get('url')?.trim() ?? '';
  // Many apps put the link inside the text.
  if (!url) {
    const m = URL_RE.exec(text);
    if (m) {
      url = m[0];
      text = text
        .replace(m[0], '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    }
  }
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const name = title || lines.shift() || url || '';
  const desc = [lines.join('\n'), url && url !== name ? url : ''].filter(Boolean).join('\n\n');
  return { text: name.slice(0, 500), description: desc };
}

/** Handles /app/add and /app/share on load. Returns true when it did (the URL is replaced). */
export function handleEntryPoint(): boolean {
  const { pathname, search } = window.location;
  const path = pathname.replace(/\/+$/, '');
  if (path !== '/app/add' && path !== '/app/share') return false;
  history.replaceState(null, '', '/app');
  if (path === '/app/add') openQuickAdd();
  else openQuickAdd(sharedTask(new URLSearchParams(search)));
  return true;
}
