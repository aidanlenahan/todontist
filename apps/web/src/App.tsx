/** The app shell: sidebar, top bar, the routed view, task modal, Quick Add, toasts and dialogs. */
import { lazy, Suspense, useEffect } from 'react';
import { client, signInAgain, startClient, useData } from './data.js';
import { DndRoot } from './dnd.js';
import { openPalette, openSettings, openShortcutsHelp, openTemplates } from './dialogs.js';
import { installKeyboard } from './keyboard.js';
import { setOverridesSource, useShortcuts, type Overrides } from './keymap.js';
import { ChordIndicator, KEYMAP_VIEW_KEY } from './shell/Shortcut.js';
import { CelebrationHost } from './productivity/Panel.js';
import { PullToRefresh } from './shell/PullToRefresh.js';
import { backgroundRoute, Link, navigate, useRoute, type Route } from './router.js';
import { Sidebar } from './shell/Sidebar.js';
import { TopBar } from './shell/TopBar.js';
import { useTaskKeys } from './tasks/keys.js';
import { QuickAddModal } from './tasks/QuickAddModal.js';
import { SelectionBar } from './tasks/SelectionBar.js';
import { TaskPopoverHost } from './tasks/TaskMenu.js';
import { TaskModal } from './tasks/TaskModal.js';
import { useThemeSetting } from './theme.js';
import { DialogHost } from './ui/dialog.js';
import { SheetHost } from './ui/sheet.js';
import { Icon } from './ui/icons.js';
import { runUndoToast, Toaster } from './ui/toast.js';
import {
  closeDrawerOnMobile,
  isMobile,
  openQuickAdd,
  setSidebar,
  toggleSidebar,
  useMobile,
  useUi,
} from './ui-state.js';
import {
  ActivityView,
  CompletedView,
  FilterView,
  LabelView,
  NotFound,
  ProjectView,
  SearchView,
  TodayView,
  UpcomingView,
} from './views/views.js';

const FiltersLabelsView = lazy(() =>
  import('./views/FiltersLabels.js').then((m) => ({ default: m.FiltersLabelsView })),
);
const ProfileView = lazy(() => import('./profile/ProfilePages.js').then((m) => ({ default: m.ProfileView })));
const StatsView = lazy(() => import('./profile/ProfilePages.js').then((m) => ({ default: m.StatsView })));
const KarmaView = lazy(() => import('./profile/ProfilePages.js').then((m) => ({ default: m.KarmaView })));

export function App() {
  useEffect(() => {
    startClient();
    installKeyboard();
    // Drop the re-auth marker from the URL after Access sent us back.
    if (location.search.includes('reauth=')) history.replaceState(null, '', location.pathname);
  }, []);
  const snap = useData();
  const { route, background } = useRoute();
  const { sidebarOpen } = useUi();
  const drawer = useMobile() && sidebarOpen;
  useThemeSetting(snap.state.settings.theme);
  useAutoTimezone();
  useShellKeys();
  useTaskKeys();

  // The view under a task modal: where it was opened from, or the task's project on a deep link.
  const task = route.name === 'task' ? snap.state.tasks[route.id] : null;
  const viewRoute: Route =
    route.name === 'task'
      ? background
        ? backgroundRoute(background)
        : task
          ? { name: 'project', id: task.projectId }
          : { name: 'home' }
      : route;

  useEffect(closeDrawerOnMobile, [viewRoute.name]);

  // The phone's drawer: focus moves in, Esc closes it, and closing gives the focus back.
  useEffect(() => {
    if (!drawer) return;
    const from = document.activeElement;
    document.querySelector<HTMLElement>('.sidebar .nav-list a')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open], .popover')) return;
      e.preventDefault();
      setSidebar(false);
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (from instanceof HTMLElement && isMobile()) from.focus({ preventScroll: true });
    };
  }, [drawer]);

  return (
    <DndRoot>
      <div className={`app ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <Sidebar />
        <div className="main-col" inert={drawer || undefined}>
          <TopBar searching={viewRoute.name === 'search'} />
          <Banners />
          <main id="main" tabIndex={-1} aria-labelledby="view-title">
            <PullToRefresh scroller={mainEl} />
            <div className="view">
              <Suspense fallback={null}>
                <View route={viewRoute} />
              </Suspense>
            </div>
          </main>
        </div>
        <MobileNav
          current={viewRoute.name === 'home' ? homeRoute(snap.state.settings.homeView) : viewRoute}
          drawer={drawer}
        />
        <SelectionBar />
        {route.name === 'task' && <TaskModal id={route.id} />}
        <TaskPopoverHost />
        <QuickAddModal />
        <Toaster />
        <ChordIndicator />
        <CelebrationHost />
        <SheetHost />
        <DialogHost />
      </div>
    </DndRoot>
  );
}

const mainEl = () => document.getElementById('main');

function View({ route }: { route: Route }) {
  const { state } = useData();
  const r: Route = route.name === 'home' ? homeRoute(state.settings.homeView) : route;
  switch (r.name) {
    case 'inbox': {
      const inbox = Object.values(state.projects).find((p) => p.isInbox);
      return <ProjectView id={inbox?.id ?? null} inbox />;
    }
    case 'today':
      return <TodayView />;
    case 'upcoming':
      return <UpcomingView date={r.date} />;
    case 'project': {
      const p = state.projects[r.id];
      return <ProjectView key={r.id} id={r.id} inbox={p?.isInbox} />;
    }
    case 'label':
      return <LabelView key={r.label} label={r.label} />;
    case 'filter':
      return <FilterView key={r.id} id={r.id} />;
    case 'filters-labels':
      return <FiltersLabelsView />;
    case 'completed':
      return <CompletedView />;
    case 'activity':
      return <ActivityView />;
    case 'search':
      return <SearchView q={r.q} />;
    case 'profile':
      return <ProfileView />;
    case 'stats':
      return <StatsView />;
    case 'karma':
      return <KarmaView />;
    default:
      return <NotFound />;
  }
}

function homeRoute(home: string): Route {
  if (home.startsWith('project:')) return { name: 'project', id: home.slice(8) };
  if (home.startsWith('filter:')) return { name: 'filter', id: home.slice(7) };
  if (home.startsWith('label:')) return { name: 'label', label: home.slice(6) };
  if (home === 'inbox') return { name: 'inbox' };
  if (home === 'upcoming') return { name: 'upcoming', date: null };
  return { name: 'today' };
}

function Banners() {
  const snap = useData();
  const waiting = snap.pendingCount;
  return (
    <>
      {(snap.status === 'offline' || snap.status === 'error') && (
        <p className="offline-strip" role="status">
          <Icon name="offline" size={14} />
          {snap.status === 'offline' ? 'Offline' : 'Can’t reach the server'}
          {waiting > 0 && ` · ${waiting} change${waiting === 1 ? '' : 's'} waiting`}
        </p>
      )}
      {snap.status === 'expired' && (
        <p className="banner banner-top" role="alert">
          Your sign-in expired. Changes are saved on this device.{' '}
          <button type="button" className="btn small" onClick={signInAgain}>
            Sign in again
          </button>
        </p>
      )}
      {snap.failures.length > 0 && (
        <div className="banner banner-top" role="alert">
          <p>
            {snap.failures.length} change{snap.failures.length > 1 ? 's were' : ' was'} refused by the server
            and undone:
          </p>
          <ul>
            {snap.failures.map((f) => (
              <li key={f.uuid}>
                {f.type.replace(/_/g, ' ')}: {f.error.error}
              </li>
            ))}
          </ul>
          <button type="button" className="btn small" onClick={() => client.dismissFailures()}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function MobileNav({ current, drawer }: { current: Route; drawer: boolean }) {
  const tab =
    !drawer && ['inbox', 'today', 'upcoming', 'search'].includes(current.name) ? current.name : null;
  const item = (to: Route, icon: 'inbox' | 'today' | 'upcoming' | 'search', label: string) => (
    <Link
      to={to}
      className={`mnav-item ${tab === to.name ? 'active' : ''}`}
      aria-current={tab === to.name ? 'page' : undefined}
    >
      <span className="mnav-pill">
        <Icon name={icon} />
      </span>
      <span>{label}</span>
    </Link>
  );
  return (
    <>
      <nav className="mobile-nav" aria-label="Quick navigation">
        {item({ name: 'inbox' }, 'inbox', 'Inbox')}
        {item({ name: 'today' }, 'today', 'Today')}
        {item({ name: 'upcoming', date: null }, 'upcoming', 'Upcoming')}
        {item({ name: 'search', q: '' }, 'search', 'Search')}
        <button
          type="button"
          className={`mnav-item ${tab ? '' : 'active'}`}
          aria-expanded={drawer}
          onClick={toggleSidebar}
        >
          <span className="mnav-pill">
            <Icon name="menu" />
          </span>
          <span>Browse</span>
        </button>
      </nav>
      <button
        type="button"
        className="fab"
        aria-label="Add task"
        inert={drawer || undefined}
        onClick={() => openQuickAdd()}
      >
        <Icon name="plus" size={26} />
      </button>
    </>
  );
}

/** Sets the account timezone from the browser while it's still the default. */
function useAutoTimezone() {
  const { state, synced } = useData();
  useEffect(() => {
    if (!synced) return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && state.settings.timezone === 'UTC' && tz !== 'UTC' && tz !== 'Etc/UTC') {
      client.dispatch({ type: 'settings_update', args: { timezone: tz } }, { undo: false });
    }
  }, [synced, state.settings.timezone]);
}

function useShellKeys() {
  const go = (r: Route) => () => navigate(r);
  const click = (selector: string) => () => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return false;
    el.click();
    return true;
  };
  useShortcuts({
    'quick-add': () => openQuickAdd(),
    search: () => {
      const box = document.getElementById('global-search') as HTMLInputElement | null;
      if (!box) return false;
      box.focus();
      box.select();
      return true;
    },
    palette: () => openPalette(),
    'open-palette': () => openPalette(),
    sidebar: () => toggleSidebar(),
    help: () => openShortcutsHelp(),
    undo: () => runUndoToast(),
    settings: () => openSettings(),
    'open-settings': () => openSettings(),
    'open-notifications': click('.topbar .icon-btn.bell'),
    'open-templates': () => openTemplates(),
    print: () => window.print(),
    back: () => history.back(),
    forward: () => history.forward(),
    'go-inbox': go({ name: 'inbox' }),
    'go-today': go({ name: 'today' }),
    'go-upcoming': go({ name: 'upcoming', date: null }),
    'go-filters-labels': go({ name: 'filters-labels' }),
    'go-completed': go({ name: 'completed' }),
    'go-activity': go({ name: 'activity' }),
    'go-home': () => navigate(homeRoute(client.getSnapshot().state.settings.homeView)),
    'go-project': () => openPalette({ only: 'Projects' }),
  });
}

// Remapped shortcuts are synced like other view settings.
setOverridesSource(
  () =>
    Object.values(client.getSnapshot().state.viewOptions).find(
      (v) => v.viewKey === KEYMAP_VIEW_KEY && !v.deletedAt,
    )?.options as Overrides | undefined,
);
