/**
 * A small typed router on top of the History API. Paths live under /app; `/` and `/app` resolve to
 * the home view from settings. The task route renders as a modal over the view it was opened from,
 * which travels in `history.state.background`.
 */
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { createElement } from 'react';

export type ViewRoute =
  | { name: 'home' }
  | { name: 'inbox' }
  | { name: 'today' }
  | { name: 'upcoming'; date: string | null }
  | { name: 'project'; id: string }
  | { name: 'label'; label: string }
  | { name: 'filter'; id: string }
  | { name: 'filters-labels' }
  | { name: 'completed' }
  | { name: 'activity' }
  | { name: 'search'; q: string }
  | { name: 'profile' }
  | { name: 'stats' }
  | { name: 'karma' }
  | { name: 'not-found' };

export type Route = ViewRoute | { name: 'task'; id: string };

export function parseRoute(pathname: string, search = ''): Route {
  const params = new URLSearchParams(search);
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === 'app')) return { name: 'home' };
  if (parts[0] !== 'app') return { name: 'not-found' };
  const [, view, arg] = parts;
  switch (view) {
    case 'inbox':
      return { name: 'inbox' };
    case 'today':
      return { name: 'today' };
    case 'upcoming':
      return { name: 'upcoming', date: params.get('date') };
    case 'project':
      return arg ? { name: 'project', id: arg } : { name: 'not-found' };
    case 'task':
      return arg ? { name: 'task', id: arg } : { name: 'not-found' };
    case 'label':
      return arg ? { name: 'label', label: arg } : { name: 'not-found' };
    case 'filter':
      return arg ? { name: 'filter', id: arg } : { name: 'not-found' };
    case 'filters-labels':
      return { name: 'filters-labels' };
    case 'completed':
      return { name: 'completed' };
    case 'activity':
      return { name: 'activity' };
    case 'search':
      return { name: 'search', q: params.get('q') ?? '' };
    case 'profile':
      if (!arg) return { name: 'profile' };
      if (arg === 'stats') return { name: 'stats' };
      if (arg === 'karma') return { name: 'karma' };
      return { name: 'not-found' };
    default:
      return { name: 'not-found' };
  }
}

export function routePath(r: Route): string {
  const e = encodeURIComponent;
  switch (r.name) {
    case 'home':
      return '/app';
    case 'upcoming':
      return r.date ? `/app/upcoming?date=${e(r.date)}` : '/app/upcoming';
    case 'project':
      return `/app/project/${e(r.id)}`;
    case 'task':
      return `/app/task/${e(r.id)}`;
    case 'label':
      return `/app/label/${e(r.label)}`;
    case 'filter':
      return `/app/filter/${e(r.id)}`;
    case 'search':
      return r.q ? `/app/search?q=${e(r.q)}` : '/app/search';
    case 'stats':
      return '/app/profile/stats';
    case 'karma':
      return '/app/profile/karma';
    case 'not-found':
      return '/app';
    default:
      return `/app/${r.name}`;
  }
}

interface HistoryState {
  /** Path of the view a task modal was opened over. */
  background?: string;
}

const listeners = new Set<() => void>();
/** True once the app has pushed at least one entry in this tab (so `back` stays inside the app). */
let sessionOpened = false;
const emit = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') window.addEventListener('popstate', emit);

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

const locationKey = () => location.pathname + location.search + '#' + JSON.stringify(history.state ?? null);

export function navigate(to: string | Route, opts: { replace?: boolean; state?: HistoryState } = {}): void {
  const path = typeof to === 'string' ? to : routePath(to);
  if (opts.replace) history.replaceState(opts.state ?? null, '', path);
  else {
    history.pushState(opts.state ?? null, '', path);
    sessionOpened = true;
  }
  emit();
  if (!opts.state?.background) document.getElementById('main')?.scrollTo?.({ top: 0 });
}

/** Opens a task as a modal over the current view. */
export function openTask(id: string): void {
  const current = currentRoute();
  const background = current.route.name === 'task' ? current.background : location.pathname + location.search;
  navigate(
    { name: 'task', id },
    { state: { background: background ?? '/app' }, replace: current.route.name === 'task' },
  );
}

/** Closes a task modal: back to the view under it (or the home view on a deep link). */
export function closeTask(fallback = '/app'): void {
  const state = history.state as HistoryState | null;
  if (state?.background && history.length > 1 && sessionOpened) history.back();
  else navigate(state?.background ?? fallback, { replace: true });
}

export interface CurrentRoute {
  route: Route;
  /** For a task modal, the view under it. */
  background: string | null;
}

let cacheKey = '';
let cache: CurrentRoute = { route: { name: 'home' }, background: null };

function currentRoute(): CurrentRoute {
  const key = locationKey();
  if (key !== cacheKey) {
    cacheKey = key;
    const state = history.state as HistoryState | null;
    cache = {
      route: parseRoute(location.pathname, location.search),
      background: state?.background ?? null,
    };
  }
  return cache;
}

export function useRoute(): CurrentRoute {
  return useSyncExternalStore(subscribe, currentRoute, currentRoute);
}

export function useViewRoute(): ViewRoute | { name: 'task'; id: string } {
  return useRoute().route;
}

/** Splits a background path into its route (used under task modals). */
export function backgroundRoute(bg: string): Route {
  const u = new URL(bg, location.origin);
  return parseRoute(u.pathname, u.search);
}

export const sameRoute = (a: Route, b: Route) => routePath(a) === routePath(b);

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string | Route };

/** An anchor that navigates in-app on plain clicks and behaves normally with modifiers. */
export function Link({ to, onClick, ...rest }: LinkProps) {
  const href = typeof to === 'string' ? to : routePath(to);
  return createElement('a', {
    ...rest,
    href,
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (typeof to !== 'string' && to.name === 'task') openTask(to.id);
      else navigate(href);
    },
  });
}

/** Full URL of a route, for "copy link". */
export const absoluteUrl = (r: Route) => location.origin + routePath(r);

/** After a temp id becomes real, keep any URL or modal background that mentions it pointing at it. */
export function remapUrlId(tempId: string, realId: string): void {
  const state = history.state as HistoryState | null;
  const path = location.pathname + location.search;
  if (!path.includes(tempId) && !state?.background?.includes(tempId)) return;
  history.replaceState(
    state?.background ? { ...state, background: state.background.replace(tempId, realId) } : state,
    '',
    path.replace(tempId, realId),
  );
  emit();
}
