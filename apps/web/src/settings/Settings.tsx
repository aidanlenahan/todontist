/**
 * Settings (Ctrl+,): General, Theme, Sidebar, Quick Add, Notifications, Productivity, Shortcuts,
 * Integrations (API tokens), Backups, Data and About. Everything except API tokens and backups is a
 * synced setting, saved as soon as it changes.
 */
import { apiFetch } from '../api.js';
import { badgeSupported, INSTALL_HELP, promptInstall, useInstallState } from '../install.js';
import { useEffect, useState, type ReactNode } from 'react';
import { byOrder, sortedLabels } from '@todontist/client';
import type { SettingsPatch } from '@todontist/sync';
import { chime, run } from '../actions.js';
import { client, useData } from '../data.js';
import { currentKeymap, keysFor, SHORTCUTS } from '../keymap.js';
import { NotificationSettingsBody } from '../shell/NotificationSettings.js';
import { openShortcutsHelp, openTemplates } from '../dialogs.js';
import { Binding, KEYMAP_VIEW_KEY } from '../shell/Shortcut.js';
import { GROUPS } from '../shell/ShortcutsHelp.js';
import { download, fileName } from '../templates/TemplatesDialog.js';
import { projectToTemplate } from '../templates/apply.js';
import { rowsToCsv } from '../templates/csv.js';
import { ACCENTS, formatTheme, parseTheme, type Theme } from '../theme.js';
import { confirmDialog, Modal } from '../ui/dialog.js';
import { Icon, type IconName } from '../ui/icons.js';
import { SheetHandle } from '../ui/sheet-handle.js';
import { useMobile } from '../ui-state.js';
import { setTextSize, TEXT_SIZES, useTextSize } from '../text-size.js';
import { openSheet } from '../ui/sheet.js';
import { showToast } from '../ui/toast.js';
import {
  createApiToken,
  listApiTokens,
  listBackups,
  restoreBackup,
  revokeApiToken,
  takeBackup,
  wipeEverything,
  WIPE_PHRASE,
  type ApiToken,
  type Backup,
} from './admin-api.js';
import { chipOrder, QUICK_ADD_CHIPS, type ChipId } from './chips.js';
import { CalendarFeeds, EmailIn, TodoistImport, Webhooks } from './IntegrationLinks.js';
import { zip } from './zip.js';

export type SettingsSection =
  | 'general'
  | 'theme'
  | 'sidebar'
  | 'quick-add'
  | 'notifications'
  | 'productivity'
  | 'shortcuts'
  | 'integrations'
  | 'backups'
  | 'data'
  | 'about';

const SECTIONS: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'general', label: 'General', icon: 'settings' },
  { id: 'theme', label: 'Theme & text size', icon: 'sun' },
  { id: 'sidebar', label: 'Sidebar', icon: 'sidebar' },
  { id: 'quick-add', label: 'Quick Add', icon: 'plus' },
  { id: 'notifications', label: 'Reminders & notifications', icon: 'bell' },
  { id: 'productivity', label: 'Productivity', icon: 'done' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard' },
  { id: 'integrations', label: 'Integrations', icon: 'link' },
  { id: 'backups', label: 'Backups', icon: 'archive' },
  { id: 'data', label: 'Import & export', icon: 'sliders' },
  { id: 'about', label: 'About', icon: 'description' },
];

let open = false;
/** Phones start on the list of sections unless one is asked for. */
export function openSettings(section?: SettingsSection): void {
  if (open) return;
  open = true;
  openSheet((close) => (
    <SettingsDialog
      initial={section}
      onClose={() => {
        open = false;
        close();
      }}
    />
  ));
}

const patch = (args: SettingsPatch) => run({ type: 'settings_update', args }, { toast: false, undo: false });

/** The phone's list: everyday settings first, the ones better done at a desk under Advanced. */
const PHONE_GROUPS: { title?: string; ids: SettingsSection[] }[] = [
  { ids: ['general', 'theme', 'notifications', 'quick-add', 'productivity', 'sidebar'] },
  { title: 'Advanced', ids: ['integrations', 'data', 'backups', 'shortcuts'] },
  { ids: ['about'] },
];

function SettingsDialog({ initial, onClose }: { initial?: SettingsSection; onClose: () => void }) {
  const mobile = useMobile();
  const [chosen, setSection] = useState<SettingsSection | null>(initial ?? null);
  const section = chosen ?? (mobile ? null : 'general');
  const current = SECTIONS.find((s) => s.id === section);
  const close = (
    <button type="button" className="icon-btn" aria-label="Close settings" onClick={onClose}>
      <Icon name="close" />
    </button>
  );
  if (mobile)
    return (
      <Modal label="Settings" onClose={onClose} className="settings-dialog">
        <SheetHandle onClose={onClose} />
        <div className="settings-main">
          <div className="settings-head">
            {current && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Back to all settings"
                onClick={() => setSection(null)}
              >
                <Icon name="chevronLeft" />
              </button>
            )}
            <h3>{current?.label ?? 'Settings'}</h3>
            {close}
          </div>
          <div className="settings-body" key={section ?? 'list'}>
            {section ? (
              <SectionBody section={section} onClose={onClose} />
            ) : (
              <nav aria-label="Settings sections">
                {PHONE_GROUPS.map((g, i) => (
                  <div key={i} className="settings-group">
                    {g.title && <h4>{g.title}</h4>}
                    <ul>
                      {g.ids.map((id) => {
                        const s = SECTIONS.find((x) => x.id === id)!;
                        return (
                          <li key={id}>
                            <button type="button" onClick={() => setSection(id)}>
                              <Icon name={s.icon} size={18} />
                              <span>{s.label}</span>
                              <Icon name="chevronRight" size={16} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>
            )}
          </div>
        </div>
      </Modal>
    );
  return (
    <Modal label="Settings" onClose={onClose} className="settings-dialog">
      <nav className="settings-nav" aria-label="Settings sections">
        <h2>Settings</h2>
        <ul role="tablist" aria-orientation="vertical">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                role="tab"
                aria-selected={s.id === section}
                className={s.id === section ? 'on' : ''}
                onClick={() => setSection(s.id)}
              >
                <Icon name={s.icon} size={16} />
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings-main" role="tabpanel" aria-label={current!.label}>
        <div className="settings-head">
          <h3>{current!.label}</h3>
          {close}
        </div>
        <div className="settings-body">
          <SectionBody section={section!} onClose={onClose} />
        </div>
      </div>
    </Modal>
  );
}

function SectionBody({ section, onClose }: { section: SettingsSection; onClose: () => void }) {
  return (
    <>
      {section === 'general' && <General />}
      {section === 'theme' && <ThemeSection />}
      {section === 'sidebar' && <SidebarSection />}
      {section === 'quick-add' && <QuickAddSection />}
      {section === 'notifications' && <NotificationSettingsBody />}
      {section === 'productivity' && <Productivity />}
      {section === 'shortcuts' && <Shortcuts />}
      {section === 'integrations' && <Integrations />}
      {section === 'backups' && <Backups />}
      {section === 'data' && <DataSection onClose={onClose} />}
      {section === 'about' && <About />}
    </>
  );
}

// ── Building blocks ────────────────────────────────────────────────────────

function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function InstallRow() {
  const state = useInstallState();
  if (state === 'installed')
    return (
      <Row label="App" hint="You’re using the installed app.">
        {null}
      </Row>
    );
  return (
    <Row
      label="Install the app"
      hint={
        state === 'prompt'
          ? 'Opens in its own window, works offline, and can show notifications.'
          : INSTALL_HELP[state]
      }
    >
      {state === 'prompt' && (
        <button type="button" className="btn btn-primary" onClick={() => void promptInstall()}>
          Install
        </button>
      )}
    </Row>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="set-row set-toggle">
      <div className="set-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      value={String(value)}
      onChange={(e) => {
        const o = options.find((x) => String(x.value) === e.target.value);
        if (o) onChange(o.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const weekdayOptions = WEEKDAYS.map((label, i) => ({ value: i + 1, label }));

// ── General ────────────────────────────────────────────────────────────────

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function timeZones(): string[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  const list = supported ? supported('timeZone') : [];
  return list.includes('UTC') ? list : ['UTC', ...list];
}

function zoneLabel(zone: string): string {
  try {
    const off = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value;
    return `${zone.replace(/_/g, ' ')}${off ? ` (${off})` : ''}`;
  } catch {
    return zone;
  }
}

function General() {
  const { state } = useData();
  const s = state.settings;
  const here = browserZone();
  const projects = Object.values(state.projects)
    .filter((p) => !p.isInbox && !p.isArchived)
    .sort(byOrder);
  const filters = Object.values(state.filters).sort(byOrder);
  const labels = sortedLabels(state.labels);
  const home = [
    { value: 'today', label: 'Today' },
    { value: 'inbox', label: 'Inbox' },
    { value: 'upcoming', label: 'Upcoming' },
    ...projects.map((p) => ({ value: `project:${p.id}`, label: `Project: ${p.name}` })),
    ...filters.map((f) => ({ value: `filter:${f.id}`, label: `Filter: ${f.name}` })),
    ...labels.map((l) => ({ value: `label:${l.name}`, label: `Label: ${l.name}` })),
  ];
  if (!home.some((h) => h.value === s.homeView)) home.push({ value: s.homeView, label: s.homeView });

  return (
    <>
      <Row label="Home view" hint="What opens when you start the app.">
        <Select
          label="Home view"
          value={s.homeView}
          options={home}
          onChange={(homeView) => patch({ homeView })}
        />
      </Row>
      <Row
        label="Time zone"
        hint={s.timezone === here ? 'Matches this device.' : `This device is in ${here.replace(/_/g, ' ')}.`}
      >
        <div className="set-inline">
          <Select
            label="Time zone"
            value={s.timezone}
            options={timeZones().map((z) => ({ value: z, label: zoneLabel(z) }))}
            onChange={(timezone) => patch({ timezone })}
          />
          {s.timezone !== here && (
            <button type="button" className="btn small" onClick={() => patch({ timezone: here })}>
              Use this device’s
            </button>
          )}
        </div>
      </Row>
      <Row label="Language" hint="More languages may come later.">
        <Select
          label="Language"
          value={s.language}
          options={[{ value: 'en', label: 'English' }]}
          onChange={() => {}}
        />
      </Row>
      <Row label="Date format">
        <Select
          label="Date format"
          value={s.dateFormat}
          options={[
            { value: 'MDY', label: 'Dec 20 · 12/20' },
            { value: 'DMY', label: '20 Dec · 20/12' },
            { value: 'YMD', label: 'Dec 20 · 2026-12-20' },
          ]}
          onChange={(dateFormat) => patch({ dateFormat })}
        />
      </Row>
      <Row label="Time format">
        <Select
          label="Time format"
          value={s.timeFormat}
          options={[
            { value: '12h', label: '1:00 PM' },
            { value: '24h', label: '13:00' },
          ]}
          onChange={(timeFormat) => patch({ timeFormat })}
        />
      </Row>
      <Row label="Start of week">
        <Select
          label="Start of week"
          value={s.startDay}
          options={weekdayOptions}
          onChange={(startDay) => patch({ startDay })}
        />
      </Row>
      <Row label="“Next week” means" hint="The day “next week” schedules to.">
        <Select
          label="Next week day"
          value={s.nextWeekDay}
          options={weekdayOptions}
          onChange={(nextWeekDay) => patch({ nextWeekDay })}
        />
      </Row>
      <Row label="“Weekend” means" hint="The day “weekend” schedules to.">
        <Select
          label="Weekend day"
          value={s.weekendDay}
          options={weekdayOptions}
          onChange={(weekendDay) => patch({ weekendDay })}
        />
      </Row>
      <Toggle
        label="Smart date recognition"
        hint="Turn dates typed in a task name (“tomorrow 5pm”) into its date."
        checked={s.smartDateRecognition}
        onChange={(smartDateRecognition) => patch({ smartDateRecognition })}
      />
      <InstallRow />
      {badgeSupported() && (
        <Toggle
          label="Show Today’s count on the app icon"
          hint="Overdue tasks included. Works in the installed app."
          checked={s.appBadge}
          onChange={(appBadge) => patch({ appBadge })}
        />
      )}
      <Toggle
        label="Sound when completing a task"
        checked={s.completionSound}
        onChange={(completionSound) => {
          patch({ completionSound });
          if (completionSound) chime();
        }}
      />
      <Toggle
        label="Reset sub-tasks when a repeating task repeats"
        checked={s.resetSubtasksOnRecur}
        onChange={(resetSubtasksOnRecur) => patch({ resetSubtasksOnRecur })}
      />
    </>
  );
}

// ── Theme ──────────────────────────────────────────────────────────────────

function ThemeSection() {
  const textSize = useTextSize();
  const { state } = useData();
  const theme = parseTheme(state.settings.theme);
  const setTheme = (t: Theme) => patch({ theme: formatTheme(t) });
  return (
    <>
      <Row label="Mode" hint="Auto follows your device.">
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
      </Row>
      <Row label="Text size" hint="Only on this device.">
        <div className="segmented" role="radiogroup" aria-label="Text size">
          {TEXT_SIZES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={textSize === t.id}
              className={textSize === t.id ? 'on' : ''}
              onClick={() => setTextSize(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </Row>
      <div className="set-block">
        <p className="set-block-title">Accent color</p>
        <div className="theme-grid" role="radiogroup" aria-label="Accent color">
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={theme.accent === a.id}
              className={`theme-card ${theme.accent === a.id ? 'on' : ''}`}
              onClick={() => setTheme({ ...theme, accent: a.id })}
            >
              <span className="swatch" data-accent-swatch={a.id} />
              {a.name}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

// ── Sidebar ────────────────────────────────────────────────────────────────

const VIEWS: { id: string; label: string }[] = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'filters-labels', label: 'Filters & Labels' },
  { id: 'completed', label: 'Completed' },
];

function SidebarSection() {
  const { state } = useData();
  const sb = state.settings.sidebar;
  const hidden = new Set(sb.hiddenViews);
  const setShown = (id: string, show: boolean) => {
    const next = new Set(hidden);
    if (show) next.delete(id);
    else next.add(id);
    patch({ sidebar: { hiddenViews: [...next] } });
  };
  return (
    <>
      <div className="set-block">
        <p className="set-block-title">Views in the sidebar</p>
        {VIEWS.map((v) => (
          <Toggle
            key={v.id}
            label={v.label}
            checked={!hidden.has(v.id)}
            onChange={(on) => setShown(v.id, on)}
          />
        ))}
        <p className="set-note">Hidden views stay reachable with shortcuts and the command palette.</p>
      </div>
      <Toggle
        label="Show task counts"
        checked={sb.showTaskCounts}
        onChange={(showTaskCounts) => patch({ sidebar: { showTaskCounts } })}
      />
    </>
  );
}

// ── Quick Add ──────────────────────────────────────────────────────────────

function QuickAddSection() {
  const { state } = useData();
  const qa = state.settings.quickAdd;
  const shown = chipOrder(qa.chips);
  const hidden = (Object.keys(QUICK_ADD_CHIPS) as ChipId[]).filter((c) => !shown.includes(c));
  const setChips = (chips: ChipId[]) => patch({ quickAdd: { chips } });
  const move = (i: number, d: number) => {
    const next = [...shown];
    const [c] = next.splice(i, 1);
    next.splice(i + d, 0, c!);
    setChips(next);
  };
  return (
    <>
      <div className="set-block">
        <p className="set-block-title">Buttons under the task name</p>
        <ul className="chip-order">
          {shown.map((c, i) => (
            <li key={c}>
              <Icon name={QUICK_ADD_CHIPS[c].icon} size={16} />
              <span className="chip-order-label">{QUICK_ADD_CHIPS[c].label}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Move ${QUICK_ADD_CHIPS[c].label} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <Icon name="up" size={15} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Move ${QUICK_ADD_CHIPS[c].label} down`}
                disabled={i === shown.length - 1}
                onClick={() => move(i, 1)}
              >
                <Icon name="down" size={15} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Hide ${QUICK_ADD_CHIPS[c].label}`}
                onClick={() => setChips(shown.filter((x) => x !== c))}
              >
                <Icon name="close" size={15} />
              </button>
            </li>
          ))}
          {hidden.map((c) => (
            <li key={c} className="off">
              <Icon name={QUICK_ADD_CHIPS[c].icon} size={16} />
              <span className="chip-order-label">{QUICK_ADD_CHIPS[c].label}</span>
              <button type="button" className="btn small" onClick={() => setChips([...shown, c])}>
                Show
              </button>
            </li>
          ))}
        </ul>
      </div>
      <Toggle
        label="Show button labels"
        hint="Off: icons only, for a more compact Quick Add."
        checked={qa.showActionLabels}
        onChange={(showActionLabels) => patch({ quickAdd: { showActionLabels } })}
      />
      <Toggle
        label="Always show the description field"
        checked={qa.showDescription}
        onChange={(showDescription) => patch({ quickAdd: { showDescription } })}
      />
    </>
  );
}

// ── Productivity ───────────────────────────────────────────────────────────

function NumberField({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(text));
    if (Number.isFinite(n) && n >= 0 && n <= max && n !== value) onChange(n);
    else setText(String(value));
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      className="set-number"
      aria-label={label}
      min={0}
      max={max}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}

function Productivity() {
  const { state } = useData();
  const s = state.settings;
  const off = new Set(s.daysOff);
  return (
    <>
      <Row label="Daily goal" hint="Tasks to complete each day.">
        <NumberField
          label="Daily goal"
          value={s.dailyGoal}
          max={100}
          onChange={(dailyGoal) => patch({ dailyGoal })}
        />
      </Row>
      <Row label="Weekly goal" hint="Tasks to complete each week.">
        <NumberField
          label="Weekly goal"
          value={s.weeklyGoal}
          max={700}
          onChange={(weeklyGoal) => patch({ weeklyGoal })}
        />
      </Row>
      <div className="set-block">
        <p className="set-block-title">Days off</p>
        <p className="set-note">On days off there’s no daily goal; the top bar shows your week instead.</p>
        <div className="day-toggles" role="group" aria-label="Days off">
          {WEEKDAYS.map((d, i) => (
            <button
              key={d}
              type="button"
              aria-pressed={off.has(i + 1)}
              className={off.has(i + 1) ? 'on' : ''}
              onClick={() => {
                const next = new Set(off);
                if (next.has(i + 1)) next.delete(i + 1);
                else next.add(i + 1);
                patch({ daysOff: [...next].sort() });
              }}
            >
              {d.slice(0, 3)}
            </button>
          ))}
        </div>
      </div>
      <Toggle
        label="Vacation mode"
        hint="Pause goals, and overdue tasks don’t cost karma, while you’re away."
        checked={s.vacationMode}
        onChange={(vacationMode) => patch({ vacationMode })}
      />
      <Toggle
        label="Karma"
        hint="Points and levels for getting things done."
        checked={s.karmaEnabled}
        onChange={(karmaEnabled) => patch({ karmaEnabled })}
      />
      <Toggle
        label="Celebrate reaching a goal"
        checked={s.goalCelebrations}
        onChange={(goalCelebrations) => patch({ goalCelebrations })}
      />
    </>
  );
}

// ── Shortcuts ──────────────────────────────────────────────────────────────

function Shortcuts() {
  const { state } = useData();
  const custom = Object.values(state.viewOptions).find((v) => v.viewKey === KEYMAP_VIEW_KEY && !v.deletedAt);
  const changed = custom ? Object.keys(custom.options).length : 0;
  currentKeymap();
  return (
    <>
      <p className="set-note">
        {SHORTCUTS.length} shortcuts
        {changed ? `, ${changed} changed by you` : ''}. Press <kbd>?</kbd> anywhere to see them.
      </p>
      <button type="button" className="btn" onClick={() => openShortcutsHelp()}>
        <Icon name="keyboard" size={16} /> Show and change shortcuts
      </button>
      {GROUPS.map((g) => (
        <section key={g} className="set-shortcuts">
          <h3>{g}</h3>
          <dl>
            {SHORTCUTS.filter((s) => s.group === g).map((s) => {
              const first = keysFor(s.id)[0];
              return (
                <div key={s.id}>
                  <dt>{s.label}</dt>
                  <dd>{first ? <Binding binding={first} /> : <span className="muted">None</span>}</dd>
                </div>
              );
            })}
          </dl>
        </section>
      ))}
    </>
  );
}

// ── Integrations ───────────────────────────────────────────────────────────

function when(iso: string | null): string {
  if (!iso) return 'never';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Integrations() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    listApiTokens()
      .then((t) => {
        setTokens(t);
        setError(null);
      })
      .catch(() => setError('Couldn’t load tokens. Are you online?'));
  useEffect(() => void load(), []);

  const create = async () => {
    try {
      const r = await createApiToken(name.trim() || 'API token');
      setFresh(r.token);
      setName('');
      await load();
    } catch {
      setError('Couldn’t create the token.');
    }
  };
  const revoke = async (t: ApiToken) => {
    const ok = await confirmDialog({
      title: `Revoke “${t.name}”?`,
      body: 'Anything using this token stops working right away.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    await revokeApiToken(t.id).catch(() => setError('Couldn’t revoke the token.'));
    await load();
  };

  return (
    <>
      <div className="set-block">
        <p className="set-block-title">API tokens</p>
        <p className="set-note">
          For your own scripts: send <code>Authorization: Bearer &lt;token&gt;</code> to <code>/api/v1</code>.
          Cloudflare Access still has to let the request in, so pair it with an Access service token (or a
          bypass rule for <code>/api/v1</code>). A token can read and change your tasks, but can’t manage
          tokens, backups or your data.
        </p>
        {fresh && (
          <div className="token-fresh" role="status">
            <p>Copy your new token now. It won’t be shown again.</p>
            <div className="set-inline">
              <code className="token-value">{fresh}</code>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  void navigator.clipboard?.writeText(fresh);
                  showToast({ message: 'Token copied' });
                }}
              >
                <Icon name="copy" size={15} /> Copy
              </button>
            </div>
          </div>
        )}
        <form
          className="set-inline"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input
            className="set-text"
            placeholder="Token name, e.g. Shortcuts app"
            aria-label="Token name"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn">
            Create token
          </button>
        </form>
        {error && <p className="form-error">{error}</p>}
        {tokens === null && !error && <p className="set-note">Loading…</p>}
        {tokens && tokens.length > 0 && (
          <ul className="set-list">
            {tokens.map((t) => (
              <li key={t.id}>
                <div className="set-label">
                  <span>{t.name}</span>
                  <small>
                    <code>{t.prefix}…</code> · created {when(t.createdAt)} · last used {when(t.lastUsedAt)}
                  </small>
                </div>
                <button type="button" className="btn small" onClick={() => void revoke(t)}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <CalendarFeeds />
      <EmailIn />
      <Webhooks />
    </>
  );
}

// ── Backups ────────────────────────────────────────────────────────────────

const KIND: Record<Backup['kind'], string> = {
  daily: 'Daily',
  manual: 'Made by you',
  'before-restore': 'Before a restore',
  'before-wipe': 'Before deleting everything',
  'before-upgrade': 'Before an upgrade',
};

const size = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

function Backups() {
  const [list, setList] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    listBackups()
      .then((b) => {
        setList(b);
        setError(null);
      })
      .catch(() => setError('Couldn’t load backups. Are you online?'));
  useEffect(() => void load(), []);

  const backUp = async () => {
    setBusy('backup');
    try {
      await takeBackup();
      showToast({ message: 'Backup made' });
      await load();
    } catch {
      setError('Couldn’t make a backup.');
    }
    setBusy(null);
  };

  const restore = async (file: File) => {
    const ok = await confirmDialog({
      title: `Restore “${file.name}”?`,
      body: 'Everything is replaced with what’s in this backup, on all your devices. A backup of what you have now is made first, so you can go back.',
      confirmLabel: 'Restore',
      danger: true,
    });
    if (!ok) return;
    setBusy('restore');
    setError(null);
    try {
      const r = await restoreBackup(file);
      showToast({ message: `Restored: ${r.projects} projects, ${r.tasks} tasks` });
      void client.syncNow();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  };

  return (
    <>
      <p className="set-note">
        A backup is made every day and the last 21 are kept, plus your 10 latest other backups. Attachments
        aren’t included; they stay on the server.
      </p>
      <div className="set-inline">
        <button type="button" className="btn" disabled={!!busy} onClick={() => void backUp()}>
          {busy === 'backup' ? 'Backing up…' : 'Back up now'}
        </button>
        <label className={`btn ${busy ? 'disabled' : ''}`}>
          {busy === 'restore' ? 'Restoring…' : 'Restore from a file…'}
          <input
            type="file"
            accept=".db,.sqlite,application/vnd.sqlite3,application/octet-stream"
            hidden
            disabled={!!busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void restore(f);
            }}
          />
        </label>
      </div>
      {error && <p className="form-error">{error}</p>}
      {list === null && !error && <p className="set-note">Loading…</p>}
      {list && list.length === 0 && (
        <p className="set-note">No backups yet. The first daily one is made soon after the server starts.</p>
      )}
      {list && list.length > 0 && (
        <ul className="set-list">
          {list.map((b) => (
            <li key={b.name}>
              <div className="set-label">
                <span>{when(b.createdAt)}</span>
                <small>
                  {KIND[b.kind]} · {size(b.size)}
                </small>
              </div>
              <a
                className="btn small"
                href={`/api/v1/backups/${encodeURIComponent(b.name)}`}
                download={b.name}
              >
                Download
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── Import & export ────────────────────────────────────────────────────────

function exportCsvZip(): void {
  const s = client.getSnapshot().state;
  const projects = Object.values(s.projects)
    .filter((p) => !p.deletedAt)
    .sort(byOrder);
  const used = new Set<string>();
  const files = projects.map((p) => {
    const t = projectToTemplate(s, p.id);
    let name = fileName(p.isInbox ? 'Inbox' : t.name, 'csv');
    for (let i = 2; used.has(name.toLowerCase()); i++) name = fileName(`${t.name} (${i})`, 'csv');
    used.add(name.toLowerCase());
    return { name: p.isArchived ? `Archived/${name}` : name, data: '﻿' + rowsToCsv(t.rows) };
  });
  const day = new Date().toISOString().slice(0, 10);
  download(`todontist-csv-${day}.zip`, 'application/zip', zip(files) as Uint8Array<ArrayBuffer>);
}

function DataSection({ onClose }: { onClose: () => void }) {
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wipe = async () => {
    setBusy(true);
    setError(null);
    try {
      await wipeEverything(phrase);
      setPhrase('');
      showToast({ message: 'Everything was deleted. A backup was made first.' });
      void client.syncNow();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <>
      <div className="set-block">
        <p className="set-block-title">Export</p>
        <p className="set-note">
          JSON has everything, completed tasks and comments included. The CSV zip has one file per project, in
          the format Import reads back.
        </p>
        <div className="set-inline">
          <a className="btn" href="/api/v1/data/export" download>
            <Icon name="up" size={15} /> Export everything (JSON)
          </a>
          <button type="button" className="btn" onClick={exportCsvZip}>
            <Icon name="up" size={15} /> Export projects (CSV zip)
          </button>
        </div>
      </div>
      <div className="set-block">
        <p className="set-block-title">Import a project</p>
        <p className="set-note">Add a project from a CSV or JSON file, e.g. exported from Todoist.</p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose();
            setTimeout(() => openTemplates({ tab: 'import' }), 0);
          }}
        >
          <Icon name="down" size={15} /> Import a project…
        </button>
      </div>
      <TodoistImport />
      <div className="set-block danger-zone">
        <p className="set-block-title">Delete everything</p>
        <p className="set-note">
          Deletes all projects, tasks, labels, filters, comments and settings on every device, and starts over
          with an empty Inbox. A backup is made first (see Backups). Type <strong>{WIPE_PHRASE}</strong> to
          confirm.
        </p>
        <form
          className="set-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (phrase === WIPE_PHRASE) void wipe();
          }}
        >
          <input
            className="set-text"
            aria-label={`Type ${WIPE_PHRASE} to confirm`}
            placeholder={WIPE_PHRASE}
            value={phrase}
            onChange={(e) => setPhrase(e.target.value)}
            autoComplete="off"
          />
          <button type="submit" className="btn btn-danger" disabled={phrase !== WIPE_PHRASE || busy}>
            {busy ? 'Deleting…' : 'Delete everything'}
          </button>
        </form>
        {error && <p className="form-error">{error}</p>}
      </div>
    </>
  );
}

// ── About ──────────────────────────────────────────────────────────────────

function About() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/v1/version')
      .then((r) => r.json() as Promise<{ version: string }>)
      .then((v) => setVersion(v.version))
      .catch(() => setVersion('unknown (offline)'));
  }, []);
  const { state, synced } = useData();
  const tasks = Object.values(state.tasks).filter((t) => !t.deletedAt).length;
  return (
    <>
      <Row label="Server version">
        <code>{version ?? '…'}</code>
      </Row>
      <Row label="On this device">
        <span>
          {tasks} open tasks · {synced ? 'synced' : 'not synced yet'}
        </span>
      </Row>
      <Row label="App version">
        <code>{__APP_VERSION__}</code>
      </Row>
      <ErrorReports />
      <p className="set-note">Todontist is a personal, self-hosted task manager.</p>
    </>
  );
}

interface ClientError {
  id: number;
  at: string;
  message: string;
  stack: string;
  url: string;
  version: string;
  userAgent: string;
  count: number;
}

/** Errors browsers reported to the server (newest first), so phone crashes aren't invisible. */
function ErrorReports() {
  const [errors, setErrors] = useState<ClientError[] | null>(null);
  const load = () =>
    apiFetch<{ errors: ClientError[] }>('/client-errors')
      .then((r) => setErrors(r.errors))
      .catch(() => setErrors([]));
  useEffect(() => void load(), []);
  if (!errors) return null;
  return (
    <div className="set-block">
      <p className="set-block-title">Error reports</p>
      {errors.length > 0 && (
        <button
          type="button"
          className="btn small"
          onClick={() =>
            void fetch('/api/v1/client-errors', { method: 'DELETE', credentials: 'same-origin' }).then(load)
          }
        >
          Clear
        </button>
      )}
      {errors.length === 0 ? (
        <p className="set-note">No errors reported by your devices.</p>
      ) : (
        <ul className="error-list">
          {errors.map((e) => (
            <li key={e.id}>
              <div className="err-msg">{e.message}</div>
              <div className="err-meta">
                {new Date(e.at).toLocaleString()}
                {e.count > 1 ? ` · ${e.count} times` : ''} · {e.url || '/'} · version {e.version || '?'}
              </div>
              {e.stack && (
                <details>
                  <summary>Details</summary>
                  <pre>{`${e.stack}\n\n${e.userAgent}`}</pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
