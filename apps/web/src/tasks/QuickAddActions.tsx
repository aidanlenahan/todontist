/**
 * The buttons under the task name (Date, Deadline, Priority, Reminders, Labels, Duration,
 * Attachment; which and in what order is a setting). Each one writes the same Quick Add text you
 * could type ("tomorrow", "{fri}", "p1", "!1hb", "@home", "for 30m"), so the text stays the one
 * source of truth and the highlighting shows what was picked.
 */
import { useState, type ReactNode } from 'react';
import { dueLocal } from '@todontist/client';
import type { Highlight, HighlightType, Priority, QuickAddResult } from '@todontist/core';
import { dueFromText } from '../actions.js';
import { useData, useNow } from '../data.js';
import { shortDate, todayDate } from '../format.js';
import { QUICK_ADD_CHIPS, chipOrder, type ChipId } from '../settings/chips.js';
import { MiniCalendar } from '../ui/calendar.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor, type Anchor } from '../ui/popover.js';
import { LabelPopover, PriorityPopover } from './pickers.js';
import { append, dayPhrase, removeRange, setToken } from './qa-text.js';
import { describeDue, useDayLoads } from './Scheduler.js';
import { focusPickers } from '../ui-state.js';

/** Highlight types shown on a button (single values only) rather than in the recognised row. */
const SINGLE: Partial<Record<ChipId, HighlightType>> = {
  date: 'date',
  deadline: 'deadline',
  priority: 'priority',
  duration: 'duration',
};
export const buttonTypes = (chips: string[]): HighlightType[] =>
  chipOrder(chips).flatMap((c) => (SINGLE[c] ? [SINGLE[c]] : []));

export function QuickAddActions({
  text,
  parsed,
  onText,
  onKeepAsText,
  files,
  onFiles,
}: {
  text: string;
  parsed: QuickAddResult;
  onText: (next: string) => void;
  /** Un-highlight a recognised part (the words stay in the name). */
  onKeepAsText: (h: Highlight) => void;
  /** Only where attachments can be saved (Quick Add). */
  files?: File[];
  onFiles?: (files: File[]) => void;
}) {
  const { state } = useData();
  const qa = state.settings.quickAdd;
  const chips = chipOrder(qa.chips).filter((c) => c !== 'attachment' || onFiles);
  if (!chips.length && !files?.length) return null;
  return (
    <div className={`qa-actions ${qa.showActionLabels ? '' : 'icons-only'}`}>
      {chips.map((c) => (
        <Chip
          key={c}
          id={c}
          text={text}
          parsed={parsed}
          onText={onText}
          onKeepAsText={onKeepAsText}
          files={files}
          onFiles={onFiles}
        />
      ))}
      {files?.map((f, i) => (
        <span key={`${f.name}-${i}`} className="chip qa-file">
          <Icon name="attach" size={13} />
          {f.name}
          <button
            type="button"
            className="chip-x"
            aria-label={`Remove ${f.name}`}
            onClick={() => onFiles?.(files.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

function Chip({
  id,
  text,
  parsed,
  onText,
  onKeepAsText,
  files,
  onFiles,
}: {
  id: ChipId;
  text: string;
  parsed: QuickAddResult;
  onText: (next: string) => void;
  onKeepAsText: (h: Highlight) => void;
  files?: File[];
  onFiles?: (files: File[]) => void;
}) {
  const { state } = useData();
  const menu = useAnchor();
  const def = QUICK_ADD_CHIPS[id];
  const labelsOn = state.settings.quickAdd.showActionLabels;

  // What's set already shows on the button.
  let value: string | null = null;
  if (id === 'date' && parsed.due) value = describeDue(parsed.due, state.settings);
  else if (id === 'date' && parsed.dueCleared) value = 'No date';
  else if (id === 'deadline' && parsed.deadline) {
    const [y, m, d] = parsed.deadline.split('-').map(Number) as [number, number, number];
    value = shortDate({ y, m, d }, state.settings.dateFormat, new Date().getFullYear());
  } else if (id === 'priority' && parsed.priority) value = `P${parsed.priority}`;
  else if (id === 'reminders' && parsed.reminders.length) value = String(parsed.reminders.length);
  else if (id === 'labels' && parsed.labels.length) value = parsed.labels.join(', ');
  else if (id === 'duration' && parsed.duration)
    value =
      parsed.duration.unit === 'day' ? `${parsed.duration.amount} d` : minutesLabel(parsed.duration.amount);

  const single = SINGLE[id];
  const typed = single ? parsed.highlights.find((h) => h.type === single) : undefined;
  const button = (onClick: (e: { currentTarget: HTMLElement }) => void) => (
    <span className={`qa-chip-wrap ${value ? 'on' : ''}`}>
      <button
        type="button"
        className={`btn small qa-chip ${value ? 'on' : ''}`}
        aria-label={value ? `${def.label}: ${value}` : def.label}
        title={typed ? `${def.label}: from “${typed.text}”` : def.label}
        onClick={onClick}
      >
        <Icon name={def.icon} size={15} />
        {(labelsOn || value) && <span className="qa-chip-text">{value ?? def.label}</span>}
      </button>
      {typed && (
        <button
          type="button"
          className="qa-chip-x"
          aria-label={`Keep “${typed.text}” as text`}
          title={`Keep “${typed.text}” as text`}
          onClick={() => onKeepAsText(typed)}
        >
          ×
        </button>
      )}
    </span>
  );

  if (id === 'attachment')
    return (
      <label className="btn small qa-chip" title="Attachment">
        <Icon name="attach" size={15} />
        {labelsOn && <span className="qa-chip-text">Attachment</span>}
        <input
          type="file"
          multiple
          hidden
          aria-label="Attach files"
          onChange={(e) => {
            const picked = [...(e.target.files ?? [])];
            e.target.value = '';
            if (picked.length) onFiles?.([...(files ?? []), ...picked]);
          }}
        />
      </label>
    );

  const close = menu.close;
  let pop: ReactNode = null;
  if (menu.anchor) {
    if (id === 'date' || id === 'deadline')
      pop = (
        <DatePop
          anchor={menu.anchor}
          deadline={id === 'deadline'}
          onClose={close}
          onPick={(phrase) => {
            onText(setToken(text, parsed, id, id === 'deadline' ? (phrase ? `{${phrase}}` : '') : phrase));
            close();
          }}
        />
      );
    else if (id === 'priority')
      pop = (
        <PriorityPopover
          anchor={menu.anchor}
          ids={[]}
          current={parsed.priority ?? 4}
          onClose={close}
          onPick={(p: Priority) => onText(setToken(text, parsed, 'priority', p === 4 ? '' : `p${p}`))}
        />
      );
    else if (id === 'labels')
      pop = (
        <LabelPopover
          anchor={menu.anchor}
          ids={[]}
          onClose={close}
          value={parsed.labels}
          onChange={(next) => {
            const lower = new Set(next.map((l) => l.toLowerCase()));
            const removed = parsed.highlights
              .filter((h) => h.type === 'label' && !lower.has(h.text.slice(1).toLowerCase()))
              .sort((a, b) => b.start - a.start);
            let t = text;
            for (const h of removed) t = removeRange(t, h.start, h.end);
            const had = new Set(parsed.labels.map((l) => l.toLowerCase()));
            for (const l of next) if (!had.has(l.toLowerCase())) t = append(t, `@${l}`);
            onText(t);
          }}
        />
      );
    else if (id === 'reminders')
      pop = (
        <ReminderPop
          anchor={menu.anchor}
          hasTime={!!parsed.due && !!dueLocal(parsed.due, state.settings.timezone)?.time}
          onClose={close}
          onPick={(token) => {
            onText(append(text, token));
            close();
          }}
        />
      );
    else if (id === 'duration')
      pop = (
        <Popover anchor={menu.anchor} onClose={close} label="Duration" role="menu">
          {DURATIONS.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                onText(setToken(text, parsed, 'duration', `for ${m}m`));
                close();
              }}
            >
              <Icon name="hourglass" size={16} />
              <span className="menu-label">{minutesLabel(m)}</span>
            </button>
          ))}
          {parsed.duration && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                onText(setToken(text, parsed, 'duration', ''));
                close();
              }}
            >
              <Icon name="close" size={16} />
              <span className="menu-label">No duration</span>
            </button>
          )}
        </Popover>
      );
  }
  return (
    <>
      {button(menu.toggle)}
      {pop}
    </>
  );
}

const DURATIONS = [15, 30, 45, 60, 90, 120, 180];
const minutesLabel = (m: number) =>
  m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;

const PICKS: { phrase: string; label: string }[] = [
  { phrase: 'today', label: 'Today' },
  { phrase: 'tomorrow', label: 'Tomorrow' },
  { phrase: 'next week', label: 'Next week' },
  { phrase: 'weekend', label: 'This weekend' },
];

function DatePop({
  anchor,
  deadline,
  onClose,
  onPick,
}: {
  anchor: Anchor;
  deadline: boolean;
  onClose: () => void;
  onPick: (phrase: string) => void;
}) {
  const { state } = useData();
  const now = useNow();
  const loads = useDayLoads();
  const today = todayDate(state.settings, now);
  const [typed, setTyped] = useState('');
  const parsedDue = typed.trim() ? dueFromText(typed) : null;
  const due = parsedDue === 'clear' ? null : parsedDue;
  const ok = !!due && !(deadline && due.isRecurring);
  let preview: string | null = null;
  if (typed.trim())
    preview = !due
      ? 'Not a date I understand'
      : deadline && due.isRecurring
        ? 'Deadlines can’t repeat'
        : describeDue(due, state.settings);
  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      label={deadline ? 'Deadline' : 'Date'}
      className="schedule-pop"
    >
      <input
        autoFocus={focusPickers()}
        className="schedule-input"
        placeholder={deadline ? 'Type a deadline: fri, dec 20…' : 'Type a date: fri 5pm, every mon…'}
        aria-label={deadline ? 'Deadline' : 'Date'}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && ok) {
            e.preventDefault();
            e.stopPropagation();
            onPick(typed.trim());
          }
        }}
      />
      {preview && <p className={`schedule-preview ${ok ? '' : 'muted'}`}>{preview}</p>}
      <div className="sched-picks" role="menu">
        {PICKS.map((p) => (
          <button
            key={p.phrase}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => onPick(p.phrase)}
          >
            <Icon name="calendar" size={16} />
            <span className="menu-label">{p.label}</span>
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => onPick(deadline ? '' : 'no date')}
        >
          <Icon name="close" size={16} />
          <span className="menu-label">{deadline ? 'No deadline' : 'No date'}</span>
        </button>
      </div>
      <MiniCalendar
        value={null}
        today={today}
        startDay={state.settings.startDay}
        dateFormat={state.settings.dateFormat}
        loads={loads}
        min={today}
        onPick={(d) => onPick(dayPhrase(d, today))}
      />
    </Popover>
  );
}

const REMINDER_PICKS: { token: string; label: string; needsTime?: boolean }[] = [
  { token: '!0mb', label: 'At the time of the task', needsTime: true },
  { token: '!10mb', label: '10 minutes before', needsTime: true },
  { token: '!30mb', label: '30 minutes before', needsTime: true },
  { token: '!1hb', label: '1 hour before', needsTime: true },
  { token: '!later', label: 'Later today' },
  { token: '!tomorrow 9am', label: 'Tomorrow 9 AM' },
];

function ReminderPop({
  anchor,
  hasTime,
  onClose,
  onPick,
}: {
  anchor: Anchor;
  hasTime: boolean;
  onClose: () => void;
  onPick: (token: string) => void;
}) {
  const [typed, setTyped] = useState('');
  return (
    <Popover anchor={anchor} onClose={onClose} label="Reminder">
      <input
        autoFocus={focusPickers()}
        className="schedule-input"
        placeholder="Type a time: fri 8am, 2h…"
        aria-label="Reminder time"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && typed.trim()) {
            e.preventDefault();
            e.stopPropagation();
            onPick(`!${typed.trim()}`);
          }
        }}
      />
      <div className="sched-picks" role="menu">
        {REMINDER_PICKS.filter((r) => !r.needsTime || hasTime).map((r) => (
          <button
            key={r.token}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => onPick(r.token)}
          >
            <Icon name="alarm" size={16} />
            <span className="menu-label">{r.label}</span>
          </button>
        ))}
      </div>
      {!hasTime && <p className="schedule-preview muted">Give the task a time to remind before it.</p>}
    </Popover>
  );
}
