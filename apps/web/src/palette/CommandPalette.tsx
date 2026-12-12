/**
 * Command palette (Ctrl+K): fuzzy-jump to any view, project, label or filter, or run an action.
 * With no query it shows recently used commands first.
 */
import { installState, promptInstall } from '../install.js';
import { useMemo, useRef, useState } from 'react';
import { byOrder, sortedLabels } from '@todontist/client';
import { run } from '../actions.js';
import { client, useData } from '../data.js';
import { colorHex } from '../format.js';
import { navigate, type Route } from '../router.js';
import { fuzzy, highlightRuns } from '../search/match.js';
import { openNotificationSettings } from '../shell/NotificationSettings.js';
import { openProjectEditor } from '../shell/ProjectEditor.js';
import { openTemplates } from '../templates/TemplatesDialog.js';
import { formatTheme, parseTheme, type Theme } from '../theme.js';
import { Modal } from '../ui/dialog.js';
import { Icon, type IconName } from '../ui/icons.js';
import { openSheet } from '../ui/sheet.js';
import { showToast } from '../ui/toast.js';
import { openShortcutsHelp, ShortcutHint } from '../shell/ShortcutsHelp.js';
import { openSettings } from '../settings/Settings.js';
import { openQuickAdd, toggleSidebar } from '../ui-state.js';
import { openFilterEditor, openLabelEditor } from '../views/FiltersLabels.js';

export interface Command {
  id: string;
  label: string;
  group: 'Go to' | 'Actions' | 'Projects' | 'Labels' | 'Filters';
  icon: IconName;
  iconColor?: string;
  /** Extra words that should match ("dark mode" → "theme") */
  keywords?: string;
  /** Shortcut id in keymap.ts; its first key is shown as a hint. */
  shortcut?: string;
  hint?: string;
  run: () => void;
}

let open = false;
/** `only`: restrict to one group (G P opens it as a project picker). */
export function openPalette(opts: { only?: Command['group'] } = {}): void {
  if (open) return;
  open = true;
  openSheet((close) => (
    <CommandPalette
      only={opts.only}
      onClose={() => {
        open = false;
        close();
      }}
    />
  ));
}

const RECENT_KEY = 'todontist:recent-commands';
function recentIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function remember(id: string): void {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 5)),
    );
  } catch {
    // ignore
  }
}

const setTheme = (patch: Partial<Theme>, current: string) =>
  run(
    { type: 'settings_update', args: { theme: formatTheme({ ...parseTheme(current), ...patch }) } },
    { toast: false, undo: false },
  );

/** Every command, built from the current data. Exported for tests. */
export function useCommands(): Command[] {
  const { state } = useData();
  return useMemo(() => {
    const go = (r: Route) => () => navigate(r);
    const out: Command[] = [
      {
        id: 'go:inbox',
        group: 'Go to',
        label: 'Inbox',
        icon: 'inbox',
        shortcut: 'go-inbox',
        run: go({ name: 'inbox' }),
      },
      {
        id: 'go:today',
        group: 'Go to',
        label: 'Today',
        icon: 'today',
        shortcut: 'go-today',
        run: go({ name: 'today' }),
      },
      {
        id: 'go:upcoming',
        group: 'Go to',
        label: 'Upcoming',
        icon: 'upcoming',
        shortcut: 'go-upcoming',
        run: go({ name: 'upcoming', date: null }),
      },
      {
        id: 'go:fl',
        group: 'Go to',
        label: 'Filters & Labels',
        icon: 'filter',
        shortcut: 'go-filters-labels',
        run: go({ name: 'filters-labels' }),
      },
      {
        id: 'go:completed',
        group: 'Go to',
        label: 'Completed',
        icon: 'done',
        keywords: 'done history',
        run: go({ name: 'completed' }),
      },
      {
        id: 'go:profile',
        group: 'Go to',
        label: 'Profile',
        icon: 'user',
        keywords: 'account me',
        run: go({ name: 'profile' }),
      },
      {
        id: 'go:stats',
        group: 'Go to',
        label: 'Stats & reports',
        icon: 'activity',
        keywords: 'statistics productivity report charts',
        run: go({ name: 'stats' }),
      },
      {
        id: 'go:karma',
        group: 'Go to',
        label: 'Karma',
        icon: 'star',
        keywords: 'points level',
        run: go({ name: 'karma' }),
      },
      {
        id: 'go:activity',
        group: 'Go to',
        label: 'Activity',
        icon: 'activity',
        keywords: 'log history',
        run: go({ name: 'activity' }),
      },
      {
        id: 'go:search',
        group: 'Go to',
        label: 'Search',
        icon: 'search',
        shortcut: 'search',
        run: go({ name: 'search', q: '' }),
      },

      {
        id: 'do:add-task',
        group: 'Actions',
        label: 'Add task',
        icon: 'plus',
        shortcut: 'quick-add',
        keywords: 'new create',
        run: () => openQuickAdd(),
      },
      {
        id: 'do:add-project',
        group: 'Actions',
        label: 'Add project',
        icon: 'project',
        keywords: 'new create',
        run: () => openProjectEditor(),
      },
      {
        id: 'do:add-label',
        group: 'Actions',
        label: 'Add label',
        icon: 'label',
        keywords: 'new create tag',
        run: () => openLabelEditor(),
      },
      {
        id: 'do:add-filter',
        group: 'Actions',
        label: 'Add filter',
        icon: 'filter',
        keywords: 'new create saved search',
        run: () => openFilterEditor(),
      },
      {
        id: 'do:templates',
        group: 'Actions',
        label: 'Templates & import',
        icon: 'board',
        keywords: 'csv json gallery',
        run: () => openTemplates(),
      },
      {
        id: 'do:notifications',
        group: 'Actions',
        label: 'Notification settings',
        icon: 'bell',
        keywords: 'push ntfy email reminders digest',
        run: () => openNotificationSettings(),
      },
      {
        id: 'do:settings',
        group: 'Actions',
        label: 'Settings',
        icon: 'settings',
        keywords: 'preferences options account backup export import token timezone',
        shortcut: 'settings',
        run: () => openSettings(),
      },
      {
        id: 'do:backups',
        group: 'Actions',
        label: 'Backups',
        icon: 'archive',
        keywords: 'restore download backup',
        run: () => openSettings('backups'),
      },
      {
        id: 'do:export',
        group: 'Actions',
        label: 'Export all data',
        icon: 'up',
        keywords: 'download json csv zip',
        run: () => openSettings('data'),
      },
      {
        id: 'do:shortcuts',
        group: 'Actions',
        label: 'Keyboard shortcuts',
        icon: 'keyboard',
        keywords: 'keys hotkeys keymap remap help',
        shortcut: 'help',
        run: () => openShortcutsHelp(),
      },
      {
        id: 'do:sidebar',
        group: 'Actions',
        label: 'Toggle sidebar',
        icon: 'sidebar',
        shortcut: 'sidebar',
        keywords: 'menu hide show',
        run: () => toggleSidebar(),
      },
      {
        id: 'do:theme-light',
        group: 'Actions',
        label: 'Theme: light',
        icon: 'sun',
        keywords: 'appearance mode',
        run: () => setTheme({ mode: 'light' }, state.settings.theme),
      },
      {
        id: 'do:theme-dark',
        group: 'Actions',
        label: 'Theme: dark',
        icon: 'moon',
        keywords: 'appearance mode night',
        run: () => setTheme({ mode: 'dark' }, state.settings.theme),
      },
      {
        id: 'do:theme-auto',
        group: 'Actions',
        label: 'Theme: match system',
        icon: 'settings',
        keywords: 'appearance mode auto',
        run: () => setTheme({ mode: 'auto' }, state.settings.theme),
      },
      {
        id: 'do:sync',
        group: 'Actions',
        label: 'Sync now',
        icon: 'sync',
        keywords: 'refresh reload',
        run: () =>
          void client.syncNow().then(
            () => showToast({ message: 'Synced' }),
            () => showToast({ message: 'Couldn’t sync. Are you online?', tone: 'error' }),
          ),
      },
      ...(installState() === 'installed'
        ? []
        : [
            {
              id: 'do:install',
              group: 'Actions' as const,
              label: 'Install app',
              icon: 'plus' as const,
              keywords: 'pwa home screen desktop',
              run: () => {
                const st = installState();
                if (st === 'prompt') void promptInstall();
                else openSettings('general');
              },
            },
          ]),
      {
        id: 'do:print',
        group: 'Actions',
        label: 'Print this view',
        icon: 'print',
        run: () => setTimeout(() => window.print(), 50),
      },
    ];
    const projects = Object.values(state.projects)
      .filter((p) => !p.deletedAt && !p.isInbox)
      .sort(byOrder);
    for (const p of projects)
      out.push({
        id: `project:${p.id}`,
        group: 'Projects',
        label: p.icon ? `${p.icon} ${p.name}` : p.name,
        icon: p.isArchived ? 'archive' : 'project',
        iconColor: p.isArchived ? undefined : colorHex(p.color),
        hint: p.isArchived ? 'archived' : p.parentId ? state.projects[p.parentId]?.name : undefined,
        run: go({ name: 'project', id: p.id }),
      });
    for (const l of sortedLabels(state.labels))
      out.push({
        id: `label:${l.id}`,
        group: 'Labels',
        label: l.name,
        icon: 'label',
        iconColor: colorHex(l.color),
        run: go({ name: 'label', label: l.name }),
      });
    for (const f of Object.values(state.filters).sort(byOrder))
      out.push({
        id: `filter:${f.id}`,
        group: 'Filters',
        label: f.name,
        icon: 'filter',
        iconColor: colorHex(f.color),
        keywords: f.query,
        run: go({ name: 'filter', id: f.id }),
      });
    return out;
  }, [state.projects, state.labels, state.filters, state.settings.theme]);
}

const GROUP_ORDER: Command['group'][] = ['Go to', 'Actions', 'Projects', 'Labels', 'Filters'];

interface Row {
  cmd: Command;
  indices: number[];
  section?: string;
}

/** Ranks commands for a query (exported for tests). */
export function rankCommands(cmds: Command[], query: string, recent: string[] = []): Row[] {
  const q = query.trim();
  if (!q) {
    const byId = new Map(cmds.map((c) => [c.id, c]));
    const rec = recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
    const recSet = new Set(rec.map((c) => c.id));
    const rows: Row[] = rec.map((cmd, i) => ({ cmd, indices: [], section: i === 0 ? 'Recent' : undefined }));
    for (const g of GROUP_ORDER) {
      const inGroup = cmds.filter((c) => c.group === g && !recSet.has(c.id));
      inGroup.forEach((cmd, i) => rows.push({ cmd, indices: [], section: i === 0 ? g : undefined }));
    }
    return rows;
  }
  const scored: (Row & { score: number })[] = [];
  for (const cmd of cmds) {
    const m = fuzzy(q, cmd.label);
    const k = !m && cmd.keywords ? fuzzy(q, cmd.keywords) : null;
    const score = m ? m.score : k ? k.score * 0.6 : null;
    if (score === null) continue;
    // Navigation beats actions beats data on ties; recently used commands get a nudge.
    const bonus = (recent.includes(cmd.id) ? 1.5 : 0) + (cmd.group === 'Go to' ? 0.3 : 0);
    scored.push({ cmd, indices: m?.indices ?? [], score: score + bonus });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 50);
}

function CommandPalette({ onClose, only }: { onClose: () => void; only?: Command['group'] }) {
  const all = useCommands();
  const cmds = useMemo(() => (only ? all.filter((c) => c.group === only) : all), [all, only]);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const rows = useMemo(() => {
    const r = rankCommands(cmds, q, recentIds());
    if (q.trim() && !only)
      r.push({
        cmd: {
          id: 'search',
          group: 'Go to',
          label: `Search for “${q.trim()}”`,
          icon: 'search',
          run: () => navigate({ name: 'search', q: q.trim() }),
        },
        indices: [],
      });
    return r;
  }, [cmds, q, only]);

  const runRow = (row: Row | undefined) => {
    if (!row) return;
    if (row.cmd.id !== 'search') remember(row.cmd.id);
    onClose();
    // Let the palette close before opening another dialog.
    setTimeout(row.cmd.run, 0);
  };
  const move = (d: number) => {
    setActive((i) => {
      const n = (i + d + rows.length) % rows.length;
      listRef.current?.querySelector(`[data-i="${n}"]`)?.scrollIntoView({ block: 'nearest' });
      return n;
    });
  };

  return (
    <Modal label="Command palette" onClose={onClose} className="palette">
      <div className="palette-input">
        <Icon name="search" size={18} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={rows[active] ? `palette-${active}` : undefined}
          aria-label="Type a command or search"
          placeholder={only ? `${only}…` : 'Jump to or do anything…'}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(-1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              runRow(rows[active]);
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <ul className="palette-list" id="palette-list" role="listbox" aria-label="Commands" ref={listRef}>
        {rows.length === 0 && <li className="palette-empty muted">No matches</li>}
        {rows.map((row, i) => (
          <PaletteRow
            key={row.cmd.id}
            row={row}
            i={i}
            active={i === active}
            onHover={() => setActive(i)}
            onPick={() => runRow(row)}
            showGroup={!!q.trim()}
          />
        ))}
      </ul>
    </Modal>
  );
}

function PaletteRow({
  row,
  i,
  active,
  onHover,
  onPick,
  showGroup,
}: {
  row: Row;
  i: number;
  active: boolean;
  onHover: () => void;
  onPick: () => void;
  showGroup: boolean;
}) {
  const { cmd } = row;
  return (
    <>
      {row.section && (
        <li className="palette-section" role="presentation">
          {row.section}
        </li>
      )}
      <li
        id={`palette-${i}`}
        data-i={i}
        role="option"
        aria-selected={active}
        className={`palette-row ${active ? 'active' : ''}`}
        onMouseMove={onHover}
        onClick={onPick}
      >
        <Icon name={cmd.icon} size={16} style={cmd.iconColor ? { color: cmd.iconColor } : undefined} />
        <span className="palette-label">
          {highlightRuns(cmd.label, row.indices).map((r, j) =>
            r.hit ? <mark key={j}>{r.text}</mark> : <span key={j}>{r.text}</span>,
          )}
        </span>
        {cmd.hint && <span className="palette-hint">{cmd.hint}</span>}
        {showGroup && <span className="palette-group">{cmd.group}</span>}
        {cmd.shortcut && <ShortcutHint id={cmd.shortcut} />}
      </li>
    </>
  );
}
