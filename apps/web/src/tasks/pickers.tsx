/**
 * Small pickers shared by task rows, the detail view, the context menu and the selection toolbar:
 * schedule (quick picks + typed date), move to project/section, priority, labels.
 * The full scheduler with calendar and repeat builder is Phase 6.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { byOrder, dueLocal } from '@todontist/client';
import type { Due, Id, Priority } from '@todontist/core';
import {
  dueFromText,
  moveTasks,
  quickDate,
  scheduleTasks,
  setPriority,
  toggleLabel,
  type QuickDate,
} from '../actions.js';
import type { Settings } from '@todontist/sync';
import { useData, useNow } from '../data.js';
import { colorHex, dueChip, formatTimeOfDay, monthShort, weekdayName } from '../format.js';
import { Icon, type IconName } from '../ui/icons.js';
import { Popover, type Anchor } from '../ui/popover.js';

// ── Schedule ─────────────────────────────────────────────────────────────

const PICKS: { pick: QuickDate; label: string; icon: IconName }[] = [
  { pick: 'today', label: 'Today', icon: 'today' },
  { pick: 'tomorrow', label: 'Tomorrow', icon: 'sun' },
  { pick: 'weekend', label: 'This weekend', icon: 'calendar' },
  { pick: 'next-week', label: 'Next week', icon: 'upcoming' },
  { pick: 'postpone', label: 'Postpone', icon: 'chevronRight' },
  { pick: 'none', label: 'No date', icon: 'close' },
];

export function SchedulePopover({
  anchor,
  ids,
  onClose,
  onPick,
}: {
  anchor: Anchor;
  ids: Id[];
  onClose: () => void;
  /** Override what happens with the chosen due (default: reschedule `ids`). */
  onPick?: (due: Due | null) => void;
}) {
  const { state: s } = useData();
  const now = useNow();
  const [text, setText] = useState('');
  const first = s.tasks[ids[0] ?? ''] ?? null;
  const typed = text.trim() ? dueFromText(text) : null;
  const preview =
    typed === 'clear'
      ? 'No date'
      : typed
        ? describeDue(typed, s.settings, now)
        : text.trim()
          ? 'Not a date I understand'
          : null;
  const apply = (due: Due | null) => {
    if (onPick) onPick(due);
    else scheduleTasks(ids, due);
    onClose();
  };
  const pickLabel = (p: QuickDate) => {
    const d = quickDate(p, first, now);
    const l = d ? dueLocal(d, s.settings.timezone) : null;
    return l ? weekdayName(l.date).slice(0, 3) : '';
  };
  const choosePick = (p: QuickDate) => {
    // Per task, so each keeps its own time of day (and recurring rule).
    if (onPick) onPick(quickDate(p, first, now));
    else scheduleTasks(ids, p);
    onClose();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} label="Schedule" className="schedule-pop">
      <input
        autoFocus
        className="schedule-input"
        placeholder="Type a date: fri 5pm, every mon…"
        aria-label="Date"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && typed) {
            e.preventDefault();
            apply(typed === 'clear' ? null : typed);
          }
        }}
      />
      {preview && <p className={`schedule-preview ${typed ? '' : 'muted'}`}>{preview}</p>}
      {first?.due && !text && (
        <p className="schedule-preview muted">Now: {describeDue(first.due, s.settings, now)}</p>
      )}
      <div className="menu" role="menu">
        {PICKS.map((p) => (
          <button
            key={p.pick}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => choosePick(p.pick)}
          >
            <Icon name={p.icon} size={16} />
            <span className="menu-label">{p.label}</span>
            <span className="menu-hint">{pickLabel(p.pick)}</span>
          </button>
        ))}
      </div>
    </Popover>
  );
}

export function describeDue(due: Due, settings: Settings, now: Date): string {
  const chip = dueChip(due, settings, now);
  const l = dueLocal(due, settings.timezone);
  if (!chip || !l) return due.string;
  const time = l.time ? ` ${formatTimeOfDay(l.time, settings.timeFormat)}` : '';
  const base = `${weekdayName(l.date).slice(0, 3)} ${monthShort(l.date.m)} ${l.date.d}${time}`;
  return due.isRecurring ? `${base} · ${due.string}` : base;
}

// ── Move ─────────────────────────────────────────────────────────────────

interface Place {
  key: string;
  label: string;
  sub?: string;
  dest: { projectId: Id } | { sectionId: Id };
  color?: string;
  inbox?: boolean;
  depth: number;
}

export function MovePopover({
  anchor,
  ids,
  onClose,
  onPick,
}: {
  anchor: Anchor;
  ids: Id[];
  onClose: () => void;
  onPick?: (dest: { projectId: Id } | { sectionId: Id }) => void;
}) {
  const { state: s } = useData();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const places = useMemo(() => {
    const out: Place[] = [];
    const projects = Object.values(s.projects)
      .filter((p) => !p.isArchived)
      .sort(byOrder);
    const inbox = projects.find((p) => p.isInbox);
    const depthOf = (id: Id | null, d = 0): number =>
      id && s.projects[id]?.parentId ? depthOf(s.projects[id]!.parentId, d + 1) : d;
    const add = (p: (typeof projects)[number]) => {
      out.push({
        key: p.id,
        label: p.isInbox ? 'Inbox' : p.name,
        dest: { projectId: p.id },
        color: colorHex(p.color),
        inbox: p.isInbox,
        depth: p.isInbox ? 0 : depthOf(p.id),
      });
      for (const sec of Object.values(s.sections)
        .filter((x) => x.projectId === p.id && !x.isArchived)
        .sort(byOrder)) {
        out.push({
          key: sec.id,
          label: sec.name,
          sub: p.isInbox ? 'Inbox' : p.name,
          dest: { sectionId: sec.id },
          depth: (p.isInbox ? 0 : depthOf(p.id)) + 1,
        });
      }
    };
    if (inbox) add(inbox);
    const walk = (parentId: Id | null) => {
      for (const p of projects.filter((x) => !x.isInbox && (x.parentId ?? null) === parentId)) {
        add(p);
        walk(p.id);
      }
    };
    walk(null);
    const needle = q.trim().toLowerCase();
    return needle
      ? out.filter((p) => p.label.toLowerCase().includes(needle) || p.sub?.toLowerCase().includes(needle))
      : out;
  }, [s.projects, s.sections, q]);

  const choose = (p: Place) => {
    if (onPick) onPick(p.dest);
    else moveTasks(ids, p.dest);
    onClose();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, places.length - 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
    else if (e.key === 'Enter' && places[active]) choose(places[active]!);
    else return;
    e.preventDefault();
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <Popover anchor={anchor} onClose={onClose} label="Move to" className="move-pop">
      <input
        autoFocus
        className="schedule-input"
        placeholder="Move to project or section…"
        aria-label="Find a project"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="move-list" role="listbox" ref={listRef}>
        {places.map((p, i) => (
          <button
            key={p.key}
            type="button"
            role="option"
            aria-selected={i === active}
            className={`menu-item ${i === active ? 'active' : ''}`}
            style={{ paddingLeft: 10 + p.depth * 16 }}
            onMouseEnter={() => setActive(i)}
            onClick={() => choose(p)}
          >
            {p.inbox ? (
              <Icon name="inbox" size={16} />
            ) : 'projectId' in p.dest ? (
              <span className="dot" style={{ background: p.color }} />
            ) : (
              <Icon name="section" size={16} />
            )}
            <span className="menu-label">{p.label}</span>
            {q && p.sub && <span className="menu-hint">{p.sub}</span>}
          </button>
        ))}
        {places.length === 0 && <p className="muted small">No matches.</p>}
      </div>
    </Popover>
  );
}

// ── Priority ─────────────────────────────────────────────────────────────

export const PRIORITIES: { p: Priority; label: string }[] = [
  { p: 1, label: 'Priority 1' },
  { p: 2, label: 'Priority 2' },
  { p: 3, label: 'Priority 3' },
  { p: 4, label: 'Priority 4' },
];

export function PriorityPopover({
  anchor,
  ids,
  current,
  onClose,
  onPick,
}: {
  anchor: Anchor;
  ids: Id[];
  current?: Priority;
  onClose: () => void;
  onPick?: (p: Priority) => void;
}) {
  return (
    <Popover anchor={anchor} onClose={onClose} label="Priority" className="menu">
      {PRIORITIES.map(({ p, label }) => (
        <button
          key={p}
          type="button"
          role="menuitemradio"
          aria-checked={current === p}
          className="menu-item"
          autoFocus={current === p || (!current && p === 1)}
          onClick={() => {
            if (onPick) onPick(p);
            else setPriority(ids, p);
            onClose();
          }}
        >
          <Icon name="flag" size={16} style={{ color: `var(--p${p})` }} />
          <span className="menu-label">{label}</span>
          {current === p && <Icon name="check" size={16} />}
          <kbd className="menu-hint">{p}</kbd>
        </button>
      ))}
    </Popover>
  );
}

// ── Labels ───────────────────────────────────────────────────────────────

export function LabelPopover({
  anchor,
  ids,
  onClose,
  value,
  onChange,
}: {
  anchor: Anchor;
  ids: Id[];
  onClose: () => void;
  /** Controlled mode (detail view): current labels and a setter. */
  value?: string[];
  onChange?: (labels: string[]) => void;
}) {
  const { state: s } = useData();
  const [q, setQ] = useState('');
  const tasks = ids.map((id) => s.tasks[id]).filter((t) => !!t);
  const has = (name: string) =>
    value
      ? value.some((l) => l.toLowerCase() === name.toLowerCase())
      : tasks.length > 0 && tasks.every((t) => t.labels.some((l) => l.toLowerCase() === name.toLowerCase()));
  const toggle = (name: string) => {
    if (value && onChange) {
      onChange(has(name) ? value.filter((l) => l.toLowerCase() !== name.toLowerCase()) : [...value, name]);
    } else toggleLabel(ids, name);
  };
  const needle = q.trim().replace(/^[@%]/, '');
  const labels = Object.values(s.labels)
    .sort(byOrder)
    .filter((l) => !needle || l.name.toLowerCase().includes(needle.toLowerCase()));
  const exact = labels.some((l) => l.name.toLowerCase() === needle.toLowerCase());
  return (
    <Popover anchor={anchor} onClose={onClose} label="Labels" className="label-pop">
      <input
        autoFocus
        className="schedule-input"
        placeholder="Type a label"
        aria-label="Find or create a label"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && needle) {
            e.preventDefault();
            toggle(
              labels.find((l) => l.name.toLowerCase() === needle.toLowerCase())?.name ??
                labels[0]?.name ??
                needle,
            );
            setQ('');
          }
        }}
      />
      <div className="move-list">
        {labels.map((l) => (
          <label key={l.id} className="menu-item label-option">
            <Icon name="label" size={16} style={{ color: colorHex(l.color) }} />
            <span className="menu-label">{l.name}</span>
            <input type="checkbox" checked={has(l.name)} onChange={() => toggle(l.name)} />
          </label>
        ))}
        {needle && !exact && (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              toggle(needle);
              setQ('');
            }}
          >
            <Icon name="plus" size={16} />
            <span className="menu-label">Create “{needle}”</span>
          </button>
        )}
        {!labels.length && !needle && <p className="muted small">No labels yet. Type to create one.</p>}
      </div>
    </Popover>
  );
}
