/**
 * Small pickers shared by task rows, the detail view, the context menu and the selection toolbar:
 * move to project/section, priority, labels. The scheduler lives in Scheduler.tsx.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { byOrder } from '@todontist/client';
import type { Id, Priority } from '@todontist/core';
import { moveTasks, setPriority, toggleLabel } from '../actions.js';
import { useData } from '../data.js';
import { colorHex } from '../format.js';
import { Icon } from '../ui/icons.js';
import { Popover, type Anchor } from '../ui/popover.js';
import { focusPickers } from '../ui-state.js';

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
        autoFocus={focusPickers()}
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
        autoFocus={focusPickers()}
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
