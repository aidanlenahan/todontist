/** Top bar: sidebar toggle, search, quick add, notifications, settings, sync status. */
import type { SettingsPatch } from '@todontist/sync';
import { run } from '../actions.js';
import { client, useData } from '../data.js';
import {
  clearNotifications,
  completeFromNotification,
  markRead,
  refreshNotifications,
  snoozeNotification,
  useNotificationPolling,
  useNotifications,
} from '../notify.js';
import { navigate, openTask } from '../router.js';
import { ACCENTS, formatTheme, parseTheme, type Theme } from '../theme.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor } from '../ui/popover.js';
import { showToast } from '../ui/toast.js';
import { shortcutText } from '../keymap.js';
import { openShortcutsHelp } from './ShortcutsHelp.js';
import { openSettings } from '../settings/Settings.js';
import { ProductivityButton } from '../productivity/Panel.js';
import { openNotificationSettings } from './NotificationSettings.js';
import { SearchBox } from './SearchBox.js';
import { openPalette } from '../palette/CommandPalette.js';
import { openQuickAdd, toggleSidebar, useMobile, useUi } from '../ui-state.js';
import { TITLE_SLOT } from '../views/common.js';

export function TopBar({ searching }: { searching: boolean }) {
  const { sidebarOpen } = useUi();
  // Phones: the title (or, on the Search tab, the search box) and what the tab bar doesn't have.
  if (useMobile())
    return (
      <header className="topbar">
        {/* Always here: views draw their title into it. */}
        <div id={TITLE_SLOT} className={`topbar-title ${searching ? 'sr-only' : ''}`} />
        {searching && <SearchBox autoFocus />}
        <div className="topbar-actions">
          <SyncStatus />
          <ProductivityButton />
          <Notifications />
          <SettingsMenu />
        </div>
      </header>
    );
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
        <ProductivityButton />
        <Notifications />
        <SettingsMenu />
      </div>
    </header>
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

/** Opens an app URL from a notification: tasks open as the detail modal over the current view. */
export function openAppUrl(url: string): void {
  const task = /^\/app\/task\/([^/?#]+)/.exec(url);
  if (task) openTask(task[1]!);
  else navigate(url);
}

function ago(iso: string, now: number): string {
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

function Notifications() {
  const menu = useAnchor();
  const { items, unread, loaded } = useNotifications();
  useNotificationPolling(openAppUrl);
  const open = (e: React.MouseEvent<HTMLElement>) => {
    if (!menu.anchor) void refreshNotifications();
    menu.toggle(e);
  };
  const now = Date.now();
  return (
    <>
      <button
        type="button"
        className="icon-btn bell"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        title="Notifications"
        onClick={open}
      >
        <Icon name="bell" />
        {unread > 0 && <span className="bell-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {menu.anchor && (
        <Popover
          anchor={menu.anchor}
          onClose={menu.close}
          placement="bottom-end"
          label="Notifications"
          className="notif-pop"
        >
          <div className="notif-head">
            <p className="pop-title">Notifications</p>
            {unread > 0 && (
              <button type="button" className="link small" onClick={() => void markRead()}>
                Mark all read
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="Notification settings"
              title="Notification settings"
              onClick={() => {
                menu.close();
                openNotificationSettings();
              }}
            >
              <Icon name="settings" size={16} />
            </button>
          </div>
          {!loaded ? (
            <p className="muted">Loading…</p>
          ) : items.length === 0 ? (
            <p className="muted">You’re all caught up.</p>
          ) : (
            <>
              <ul className="notif-list">
                {items.map((n) => (
                  <li key={n.id} className={`notif-item ${n.readAt ? '' : 'unread'}`}>
                    <button
                      type="button"
                      className="notif-open"
                      onClick={() => {
                        if (!n.readAt) void markRead([n.id]);
                        menu.close();
                        openAppUrl(n.url);
                      }}
                    >
                      <span className="notif-title">{n.title}</span>
                      {n.body && <span className="notif-body">{n.body}</span>}
                    </button>
                    <span className="notif-time" title={new Date(n.fireAt).toLocaleString()}>
                      {ago(n.fireAt, now)}
                    </span>
                    {n.taskId && (
                      <span className="notif-actions">
                        <button
                          type="button"
                          className="link small"
                          onClick={async () => {
                            await completeFromNotification(n.id).catch(() => null);
                            await refreshNotifications();
                          }}
                        >
                          Complete
                        </button>
                        <button
                          type="button"
                          className="link small"
                          onClick={async () => {
                            const r = await snoozeNotification(n.id, 60).catch(() => null);
                            if (r) showToast({ message: 'Snoozed for 1 hour' });
                            await refreshNotifications();
                          }}
                        >
                          Snooze 1 h
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="link small notif-clear"
                onClick={() => void clearNotifications()}
              >
                Clear history
              </button>
            </>
          )}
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
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              menu.close();
              openSettings();
            }}
          >
            <Icon name="settings" size={16} /> All settings…{' '}
            <kbd className="menu-kbd">{shortcutText('settings')}</kbd>
          </button>
          <hr className="menu-sep" />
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
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              menu.close();
              navigate({ name: 'profile' });
            }}
          >
            <Icon name="user" size={16} /> Profile & stats
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              menu.close();
              openNotificationSettings();
            }}
          >
            <Icon name="bell" size={16} /> Notifications…
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              menu.close();
              openPalette();
            }}
          >
            <Icon name="search" size={16} /> Command palette{' '}
            <kbd className="menu-kbd">{shortcutText('palette')}</kbd>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              menu.close();
              openShortcutsHelp();
            }}
          >
            <Icon name="keyboard" size={16} /> Keyboard shortcuts{' '}
            <kbd className="menu-kbd">{shortcutText('help')}</kbd>
          </button>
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
