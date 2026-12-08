/** The app shell: sidebar, top bar, the routed view, task modal, Quick Add, toasts and dialogs. */
import { useEffect } from 'react';
import { client, signInAgain, startClient, useData } from './data.js';
import { DndRoot } from './dnd.js';
import { openPalette } from './palette/CommandPalette.js';
import { combo, installKeyboard, isTyping, useKeys } from './keyboard.js';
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
import { Toaster } from './ui/toast.js';
import { closeDrawerOnMobile, openQuickAdd, toggleSidebar, useUi } from './ui-state.js';
import {
  ActivityView,
  CompletedView,
  FilterView,
  FiltersLabelsView,
  LabelView,
  NotFound,
  ProjectView,
  SearchView,
  TodayView,
  UpcomingView,
} from './views/views.js';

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

  return (
    <DndRoot>
      <div className={`app ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <Sidebar />
        <div className="main-col">
          <TopBar />
          <Banners />
          <main id="main" tabIndex={-1} aria-labelledby="view-title">
            <div className="view">
              <View route={viewRoute} />
            </div>
          </main>
        </div>
        <MobileNav current={viewRoute} />
        <SelectionBar />
        {route.name === 'task' && <TaskModal id={route.id} />}
        <TaskPopoverHost />
        <QuickAddModal />
        <Toaster />
        <SheetHost />
        <DialogHost />
      </div>
    </DndRoot>
  );
}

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
  return (
    <>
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

function MobileNav({ current }: { current: Route }) {
  const item = (to: Route, icon: 'inbox' | 'today' | 'upcoming' | 'search', label: string) => (
    <Link
      to={to}
      className={`mnav-item ${current.name === to.name ? 'active' : ''}`}
      aria-current={current.name === to.name ? 'page' : undefined}
    >
      <Icon name={icon} />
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
        <button type="button" className="mnav-item" onClick={toggleSidebar}>
          <Icon name="menu" />
          <span>Browse</span>
        </button>
      </nav>
      <button type="button" className="fab" aria-label="Add task" onClick={() => openQuickAdd()}>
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
  useKeys((e) => {
    const k = combo(e);
    const go = (r: Route) => {
      navigate(r);
      return true;
    };
    if (k === 'ctrl+1') return go({ name: 'inbox' });
    if (k === 'ctrl+2') return go({ name: 'today' });
    if (k === 'ctrl+3') return go({ name: 'upcoming', date: null });
    if (k === 'ctrl+4') return go({ name: 'filters-labels' });
    if (k === 'ctrl+k') {
      openPalette();
      return true;
    }
    if (k === 'ctrl+f') {
      const box = document.getElementById('global-search') as HTMLInputElement | null;
      if (!box) return false;
      box.focus();
      box.select();
      return true;
    }
    if (isTyping(e)) return false;
    if (k === 'm') {
      toggleSidebar();
      return true;
    }
    if (k === 'q') {
      openQuickAdd();
      return true;
    }
    if (k === '/' || k === 'f') {
      document.getElementById('global-search')?.focus();
      return true;
    }
    // Back/forward; task lists take these keys first for indent/outdent when a task is focused.
    if (k === 'ctrl+[') {
      history.back();
      return true;
    }
    if (k === 'ctrl+]') {
      history.forward();
      return true;
    }
    return false;
  });
}
