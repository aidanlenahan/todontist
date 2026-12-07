/** Top bar: sidebar toggle, search, quick add, notifications, settings, sync status. */
import type { SettingsPatch } from '@todontist/sync';
import { useEffect, useRef, useState } from 'react';
import { run } from '../actions.js';
import { client, useData } from '../data.js';
import { navigate, useRoute } from '../router.js';
import { ACCENTS, formatTheme, parseTheme, type Theme } from '../theme.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor } from '../ui/popover.js';
import { openQuickAdd, toggleSidebar, useUi } from '../ui-state.js';

export function TopBar() {
  const { sidebarOpen } = useUi();
  return (
    <header className="topbar">
      <button
        type="button"
        className="icon-btn"
        aria-label={sidebarOpen ? 'Close sidebar' : 'Open sidebar'}
        aria-expanded={sidebarOpen}
        title="Toggle sidebar (M)"
        onClick={toggleSidebar}
      >
        <Icon name="sidebar" />
      </button>
      <SearchBox />
      <div className="topbar-actions">
        <SyncStatus />
        <button
          type="button"
          className="icon-btn"
          aria-label="Quick add task"
          title="Quick add (Q)"
          onClick={() => openQuickAdd()}
        >
          <Icon name="plus" />
        </button>
        <Notifications />
        <SettingsMenu />
      </div>
    </header>
  );
}

function SearchBox() {
  const { route } = useRoute();
  const [q, setQ] = useState(route.name === 'search' ? route.q : '');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (route.name === 'search') setQ(route.q);
  }, [route]);
  return (
    <form
      className="searchbox"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        navigate({ name: 'search', q: q.trim() });
      }}
    >
      <Icon name="search" size={16} />
      <input
        ref={ref}
        id="global-search"
        type="search"
        placeholder="Search"
        aria-label="Search tasks"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          if (route.name === 'search') navigate({ name: 'search', q: e.target.value }, { replace: true });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setQ('');
            ref.current?.blur();
          }
        }}
      />
    </form>
  );
}

function SyncStatus() {
  const snap = useData();
  const menu = useAnchor();
  const [label, icon, tone] =
    snap.status === 'syncing'
      ? ['Syncing…', 'sync', 'busy']
      : snap.status === 'offline'
        ? ['Offline', 'offline', 'warn']
        : snap.status === 'expired'
          ? ['Signed out', 'warn', 'warn']
          : snap.status === 'error'
            ? ['Can’t reach server', 'warn', 'warn']
            : snap.status === 'starting'
              ? ['Starting…', 'sync', 'busy']
              : ['Synced', 'check', 'ok'];
  const pending = snap.pendingCount > 0 ? ` · ${snap.pendingCount} to send` : '';
  return (
    <>
      <button
        type="button"
        className={`sync-status sync-${tone}`}
        onClick={menu.toggle}
        title={snap.statusMessage ?? label + pending}
        aria-label={`Sync status: ${label}${pending}`}
      >
        <Icon name={icon as 'sync'} size={16} className={`icon ${tone === 'busy' ? 'spin' : ''}`} />
        <span className="sync-label">
          {label}
          {pending}
        </span>
      </button>
      {menu.anchor && (
        <Popover
          anchor={menu.anchor}
          onClose={menu.close}
          placement="bottom-end"
          label="Sync"
          className="sync-pop"
        >
          <p>
            <strong>{label}</strong>
            {pending}
          </p>
          {snap.lastSyncAt && (
            <p className="muted">Last synced {new Date(snap.lastSyncAt).toLocaleTimeString()}</p>
          )}
          {snap.statusMessage && <p className="muted">{snap.statusMessage}</p>}
          <div className="pop-actions">
            <button type="button" className="btn" onClick={() => void client.syncNow()}>
              Sync now
            </button>
            <button type="button" className="btn" onClick={() => void client.resyncEverything()}>
              Resync everything
            </button>
          </div>
        </Popover>
      )}
    </>
  );
}

function Notifications() {
  const menu = useAnchor();
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label="Notifications"
        title="Notifications"
        onClick={menu.toggle}
      >
        <Icon name="bell" />
      </button>
      {menu.anchor && (
        <Popover
          anchor={menu.anchor}
          onClose={menu.close}
          placement="bottom-end"
          label="Notifications"
          className="notif-pop"
        >
          <p className="pop-title">Notifications</p>
          <p className="muted">You’re all caught up.</p>
        </Popover>
      )}
    </>
  );
}

function SettingsMenu() {
  const menu = useAnchor();
  const { state } = useData();
  const theme = parseTheme(state.settings.theme);
  const setTheme = (t: Theme) =>
    run({ type: 'settings_update', args: { theme: formatTheme(t) } }, { toast: false, undo: false });
  const toggle = (key: 'completionSound', value: boolean) =>
    run({ type: 'settings_update', args: { [key]: value } }, { toast: false, undo: false });
  return (
    <>
      <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={menu.toggle}>
        <Icon name="settings" />
      </button>
      {menu.anchor && (
        <Popover
          anchor={menu.anchor}
          onClose={menu.close}
          placement="bottom-end"
          label="Settings"
          className="settings-pop"
        >
          <p className="pop-title">Theme</p>
          <div className="segmented" role="radiogroup" aria-label="Color mode">
            {(['auto', 'light', 'dark'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={theme.mode === m}
                className={theme.mode === m ? 'on' : ''}
                onClick={() => setTheme({ ...theme, mode: m })}
              >
                {m === 'auto' ? 'Auto' : m === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
          <div className="swatches" role="radiogroup" aria-label="Accent color">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={theme.accent === a.id}
                aria-label={a.name}
                title={a.name}
                data-accent-swatch={a.id}
                className={`swatch ${theme.accent === a.id ? 'on' : ''}`}
                onClick={() => setTheme({ ...theme, accent: a.id })}
              />
            ))}
          </div>
          <hr className="menu-sep" />
          <label className="check-row">
            <input
              type="checkbox"
              checked={state.settings.sidebar.showTaskCounts}
              onChange={(e) =>
                run(
                  { type: 'settings_update', args: { sidebar: { showTaskCounts: e.target.checked } } },
                  { toast: false, undo: false },
                )
              }
            />
            Show task counts in the sidebar
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={state.settings.completionSound}
              onChange={(e) => toggle('completionSound', e.target.checked)}
            />
            Sound when completing tasks
          </label>
          <label className="check-row">
            <span>Time format</span>
            <select
              value={state.settings.timeFormat}
              onChange={(e) =>
                run(
                  { type: 'settings_update', args: { timeFormat: e.target.value as '12h' | '24h' } },
                  { toast: false, undo: false },
                )
              }
            >
              <option value="12h">1:00 PM</option>
              <option value="24h">13:00</option>
            </select>
          </label>
          <label className="check-row">
            <span>Date format</span>
            <select
              value={state.settings.dateFormat}
              onChange={(e) => patch({ dateFormat: e.target.value as 'MDY' | 'DMY' | 'YMD' })}
            >
              <option value="MDY">Dec 20 · 12/20</option>
              <option value="DMY">20 Dec · 20/12</option>
              <option value="YMD">Dec 20 · 2026-12-20</option>
            </select>
          </label>
          <WeekdaySetting
            label="Start of week"
            value={state.settings.startDay}
            onChange={(v) => patch({ startDay: v })}
          />
          <WeekdaySetting
            label="“Next week” is"
            value={state.settings.nextWeekDay}
            onChange={(v) => patch({ nextWeekDay: v })}
          />
          <WeekdaySetting
            label="“Weekend” is"
            value={state.settings.weekendDay}
            onChange={(v) => patch({ weekendDay: v })}
          />
        </Popover>
      )}
    </>
  );
}

const patch = (args: SettingsPatch) => run({ type: 'settings_update', args }, { toast: false, undo: false });

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function WeekdaySetting({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="check-row">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {WEEKDAY_NAMES.map((n, i) => (
          <option key={n} value={i + 1}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
