/**
 * The scheduler popover: typed date with live preview, quick picks, a month calendar with per-day
 * load, time + duration, and repeat (presets and a custom builder). `mode="deadline"` reuses it
 * as a date-only deadline picker.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { activeTasks, dateContext, dueLocal, type NewCommand } from '@todontist/client';
import {
  addDays,
  compareDates,
  formatDate,
  isoWeekday,
  nextOccurrence,
  parseDueDate,
  parseRecurrence,
  type CivilDate,
  type CivilTime,
  type Due,
  type Duration,
  type Id,
  type Task,
} from '@todontist/core';
import type { Settings } from '@todontist/sync';
import {
  dueFromText,
  dueOnDate,
  quickDate,
  run,
  scheduleTasks,
  setDeadline,
  setTaskRepeat,
  setTaskTime,
  state as currentState,
  type QuickDate,
} from '../actions.js';
import { useData, useNow } from '../data.js';
import {
  colorHex,
  durationLabel,
  formatTimeOfDay,
  longDate,
  shortDate,
  todayDate,
  weekdayName,
  WEEKDAYS_SHORT,
} from '../format.js';
import {
  clockText,
  monthModes,
  nthOfMonth,
  ordinal,
  presetSpec,
  repeatString,
  specFromRule,
  type MonthMode,
  type PresetId,
  type RepeatSpec,
  type RepeatUnit,
} from '../repeat.js';
import { MiniCalendar, type DayLoad } from '../ui/calendar.js';
import { Icon, type IconName } from '../ui/icons.js';
import { Popover, type Anchor } from '../ui/popover.js';
import { focusPickers } from '../ui-state.js';

type Panel = 'main' | 'time' | 'repeat' | 'custom';

const PICKS: { pick: QuickDate; label: string; icon: IconName }[] = [
  { pick: 'today', label: 'Today', icon: 'today' },
  { pick: 'tomorrow', label: 'Tomorrow', icon: 'sun' },
  { pick: 'weekend', label: 'This weekend', icon: 'calendar' },
  { pick: 'next-week', label: 'Next week', icon: 'upcoming' },
  { pick: 'postpone', label: 'Postpone', icon: 'chevronRight' },
  { pick: 'none', label: 'No date', icon: 'close' },
];

export const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

/** "Fri, Dec 11 9:00 AM · every fri" for previews. */
export function describeDue(due: Due, settings: Settings): string {
  const l = dueLocal(due, settings.timezone);
  if (!l) return due.string;
  const time = l.time ? ` ${formatTimeOfDay(l.time, settings.timeFormat)}` : '';
  const base = longDate(l.date, settings.dateFormat, new Date().getFullYear());
  return due.isRecurring ? `${base}${time} · ${due.string}` : `${base}${time}`;
}

/** Tasks per day for the calendar's load bars. */
export function useDayLoads(): Map<string, DayLoad> {
  const { state } = useData();
  return useMemo(() => {
    const m = new Map<string, DayLoad>();
    for (const t of activeTasks(state)) {
      const l = dueLocal(t.due, state.settings.timezone);
      if (!l) continue;
      const key = formatDate(l.date);
      const e = m.get(key) ?? { count: 0, colors: [] };
      e.count++;
      e.colors.push(colorHex(state.projects[t.projectId]?.color));
      m.set(key, e);
    }
    return m;
  }, [state]);
}

const maxDate = (a: CivilDate, b: CivilDate) => (compareDates(a, b) >= 0 ? a : b);

function PanelHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="sched-head">
      <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
        <Icon name="chevronLeft" size={16} />
      </button>
      <span>{title}</span>
    </div>
  );
}

export function SchedulePopover({
  anchor,
  ids,
  onClose,
  mode = 'due',
}: {
  anchor: Anchor;
  ids: Id[];
  onClose: () => void;
  mode?: 'due' | 'deadline';
}) {
  const { state: s } = useData();
  const now = useNow();
  const loads = useDayLoads();
  const [panel, setPanel] = useState<Panel>('main');
  const [text, setText] = useState('');
  const settings = s.settings;
  const today = todayDate(settings, now);
  const tasks = ids.map((id) => s.tasks[id]).filter((t): t is Task => !!t);
  const first = tasks[0] ?? null;
  const firstLocal = dueLocal(first?.due ?? null, settings.timezone);
  const deadline = mode === 'deadline';
  const current: CivilDate | null = deadline
    ? first?.deadline
      ? (parseDueDate(first.deadline.date)?.local.date ?? null)
      : null
    : (firstLocal?.date ?? null);

  const typed = text.trim() ? dueFromText(text) : null;
  const typedDate = typed && typed !== 'clear' ? dueLocal(typed, settings.timezone)?.date : null;
  let preview: string | null = null;
  if (typed === 'clear') preview = deadline ? 'No deadline' : 'No date';
  else if (typed && deadline)
    preview = typed.isRecurring ? 'Deadlines can’t repeat' : longDate(typedDate!, settings.dateFormat);
  else if (typed) preview = describeDue(typed, settings);
  else if (text.trim()) preview = 'Not a date I understand';

  const applyTyped = () => {
    if (!typed) return;
    if (deadline) {
      if (typed !== 'clear' && typed.isRecurring) return;
      setDeadline(ids, typed === 'clear' ? null : typedDate!);
    } else scheduleTasks(ids, typed === 'clear' ? null : typed);
    onClose();
  };
  const pickDay = (d: CivilDate) => {
    if (deadline) setDeadline(ids, d);
    else
      run(
        tasks.map((t): NewCommand => ({ type: 'task_update', args: { id: t.id, due: dueOnDate(t, d) } })),
        { toast: 'Rescheduled' },
      );
    onClose();
  };
  const choosePick = (p: QuickDate) => {
    if (deadline) {
      const d = quickDate(p, null, now);
      setDeadline(ids, d ? (dueLocal(d, settings.timezone)?.date ?? null) : null);
    } else scheduleTasks(ids, p);
    onClose();
  };
  const pickHint = (p: QuickDate) => {
    const d = quickDate(p, deadline ? null : first, now);
    const l = d ? dueLocal(d, settings.timezone) : null;
    return l ? weekdayName(l.date).slice(0, 3) : '';
  };

  const picks = PICKS.filter((p) => !deadline || p.pick !== 'postpone').map((p) =>
    deadline && p.pick === 'none' ? { ...p, label: 'No deadline' } : p,
  );

  let body: ReactNode;
  if (panel === 'time')
    body = <TimePanel tasks={tasks} settings={settings} onBack={() => setPanel('main')} onDone={onClose} />;
  else if (panel === 'repeat')
    body = (
      <RepeatPanel
        tasks={tasks}
        today={today}
        settings={settings}
        onBack={() => setPanel('main')}
        onCustom={() => setPanel('custom')}
        onDone={onClose}
      />
    );
  else if (panel === 'custom')
    body = (
      <RepeatBuilder
        tasks={tasks}
        today={today}
        settings={settings}
        onBack={() => setPanel('repeat')}
        onDone={onClose}
      />
    );
  else
    body = (
      <>
        <input
          autoFocus={focusPickers()}
          className="schedule-input"
          placeholder={deadline ? 'Type a deadline: fri, dec 20…' : 'Type a date: fri 5pm, every mon…'}
          aria-label={deadline ? 'Deadline' : 'Date'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed) {
              e.preventDefault();
              applyTyped();
            }
          }}
        />
        {preview && (
          <p
            className={`schedule-preview ${typed && !(deadline && typed !== 'clear' && typed.isRecurring) ? '' : 'muted'}`}
          >
            {preview}
          </p>
        )}
        {!text && !deadline && first?.due && (
          <p className="schedule-preview muted">{describeDue(first.due, settings)}</p>
        )}
        <div className="sched-picks" role="menu">
          {picks.map((p) => (
            <button
              key={p.pick}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => choosePick(p.pick)}
            >
              <Icon name={p.icon} size={16} />
              <span className="menu-label">{p.label}</span>
              <span className="menu-hint">{pickHint(p.pick)}</span>
            </button>
          ))}
        </div>
        <MiniCalendar
          value={current}
          today={today}
          startDay={settings.startDay}
          dateFormat={settings.dateFormat}
          onPick={pickDay}
          loads={loads}
          min={today}
        />
        {!deadline && (
          <div className="sched-foot">
            <button type="button" className="btn small" onClick={() => setPanel('time')}>
              <Icon name="clock" size={15} />
              {firstLocal?.time ? formatTimeOfDay(firstLocal.time, settings.timeFormat) : 'Time'}
              {first?.duration && firstLocal?.time && (
                <span className="muted"> · {durationLabel(first.duration)}</span>
              )}
            </button>
            <button
              type="button"
              className={`btn small ${first?.due?.isRecurring ? 'on' : ''}`}
              onClick={() => setPanel('repeat')}
            >
              <Icon name="repeat" size={15} />
              {first?.due?.isRecurring ? 'Repeats' : 'Repeat'}
            </button>
          </div>
        )}
      </>
    );

  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      label={deadline ? 'Deadline' : 'Schedule'}
      className="schedule-pop"
    >
      {body}
    </Popover>
  );
}

// ── Time ───────────────────────────────────────────────────────────────────

function TimePanel({
  tasks,
  settings,
  onBack,
  onDone,
}: {
  tasks: Task[];
  settings: Settings;
  onBack: () => void;
  onDone: () => void;
}) {
  const first = tasks[0];
  const cur = dueLocal(first?.due ?? null, settings.timezone)?.time ?? null;
  const [value, setValue] = useState(cur ? clockText(cur) : '09:00');
  const [dur, setDur] = useState<string>(
    first?.duration?.unit === 'minute' ? String(first.duration.amount) : first?.duration ? 'keep' : '',
  );
  const parsed = (): CivilTime | null => {
    const m = /^(\d{2}):(\d{2})$/.exec(value);
    return m ? { h: Number(m[1]), mi: Number(m[2]) } : null;
  };
  const save = () => {
    const t = parsed();
    if (!t) return;
    const duration: Duration | null | undefined =
      dur === 'keep' ? undefined : dur ? { amount: Number(dur), unit: 'minute' } : null;
    setTaskTime(
      tasks.map((x) => x.id),
      t,
      duration,
    );
    onDone();
  };
  return (
    <form
      className="sched-panel"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <PanelHead title="Time" onBack={onBack} />
      <label className="sched-row">
        <span>Time</span>
        <input
          type="time"
          step={300}
          autoFocus={focusPickers()}
          className="schedule-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <label className="sched-row">
        <span>Duration</span>
        <select className="schedule-input" value={dur} onChange={(e) => setDur(e.target.value)}>
          <option value="">No duration</option>
          {dur === 'keep' && <option value="keep">{durationLabel(first!.duration)}</option>}
          {first?.duration?.unit === 'minute' && !DURATIONS.includes(first.duration.amount) && (
            <option value={first.duration.amount}>{durationLabel(first.duration)}</option>
          )}
          {DURATIONS.map((m) => (
            <option key={m} value={m}>
              {durationLabel({ amount: m, unit: 'minute' })}
            </option>
          ))}
        </select>
      </label>
      <div className="sched-actions">
        {cur && (
          <button
            type="button"
            className="btn small"
            onClick={() => {
              setTaskTime(
                tasks.map((x) => x.id),
                null,
                null,
              );
              onDone();
            }}
          >
            No time
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="btn small" onClick={onBack}>
          Cancel
        </button>
        <button type="submit" className="btn small btn-primary" disabled={!parsed()}>
          Save
        </button>
      </div>
    </form>
  );
}

// ── Repeat ─────────────────────────────────────────────────────────────────

/** The date a repeat starts from for a task: its date, but not in the past. */
function startFor(t: Task | undefined, settings: Settings, today: CivilDate): CivilDate {
  const d = dueLocal(t?.due ?? null, settings.timezone)?.date;
  return d ? maxDate(d, today) : today;
}
const timeFor = (t: Task | undefined, settings: Settings) =>
  dueLocal(t?.due ?? null, settings.timezone)?.time ?? null;

function presetLabel(id: PresetId, d: CivilDate, settings: Settings): string {
  const { daysOff } = settings;
  switch (id) {
    case 'day':
      return 'Every day';
    case 'week':
      return `Every week on ${weekdayName(d)}`;
    case 'workday': {
      const work = [1, 2, 3, 4, 5, 6, 7].filter((x) => !daysOff.includes(x));
      const contiguous = work.every((x, i) => i === 0 || x === work[i - 1]! + 1);
      return contiguous && work.length > 1
        ? `Every workday (${WEEKDAYS_SHORT[work[0]! - 1]}–${WEEKDAYS_SHORT[work[work.length - 1]! - 1]})`
        : 'Every workday';
    }
    case 'month':
      return `Every month on the ${ordinal(d.d)}`;
    case 'year':
      return `Every year on ${shortDate(d, settings.dateFormat)}`;
  }
}

function RepeatPanel({
  tasks,
  today,
  settings,
  onBack,
  onCustom,
  onDone,
}: {
  tasks: Task[];
  today: CivilDate;
  settings: Settings;
  onBack: () => void;
  onCustom: () => void;
  onDone: () => void;
}) {
  const ids = tasks.map((t) => t.id);
  const start = startFor(tasks[0], settings, today);
  const current = tasks[0]?.due?.isRecurring ? tasks[0].due.string : null;
  const apply = (id: PresetId) => {
    const ok = setTaskRepeat(ids, (t) =>
      repeatString(presetSpec(id, startFor(t, settings, today), timeFor(t, settings)), today),
    );
    if (ok) onDone();
  };
  return (
    <div className="sched-panel">
      <PanelHead title="Repeat" onBack={onBack} />
      {current && <p className="schedule-preview">Now: {current}</p>}
      <div className="menu" role="menu">
        {(['day', 'week', 'workday', 'month', 'year'] as PresetId[]).map((id) => (
          <button key={id} type="button" role="menuitem" className="menu-item" onClick={() => apply(id)}>
            <Icon name="repeat" size={16} />
            <span className="menu-label">{presetLabel(id, start, settings)}</span>
          </button>
        ))}
        <button type="button" role="menuitem" className="menu-item" onClick={onCustom}>
          <Icon name="settings" size={16} />
          <span className="menu-label">Custom…</span>
        </button>
        {tasks.some((t) => t.due?.isRecurring) && (
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setTaskRepeat(ids, null);
              onDone();
            }}
          >
            <Icon name="close" size={16} />
            <span className="menu-label">Doesn’t repeat</span>
          </button>
        )}
      </div>
    </div>
  );
}

const UNIT_LABELS: Record<RepeatUnit, [string, string]> = {
  day: ['day', 'days'],
  workday: ['workday', 'workdays'],
  week: ['week', 'weeks'],
  month: ['month', 'months'],
  year: ['year', 'years'],
};

function monthModeLabel(m: MonthMode, start: CivilDate): string {
  const wd = weekdayName(start);
  switch (m) {
    case 'date':
      return `On the ${ordinal(start.d)}`;
    case 'weekday':
      return `On the ${ordinal(nthOfMonth(start))} ${wd}`;
    case 'lastWeekday':
      return `On the last ${wd}`;
    case 'last':
      return 'On the last day';
  }
}

function initialSpec(t: Task | undefined, settings: Settings, today: CivilDate): RepeatSpec {
  const start = startFor(t, settings, today);
  const time = timeFor(t, settings);
  if (t?.due?.isRecurring) {
    const ctx = dateContext(settings, new Date());
    const r = parseRecurrence(t.due.string, ctx);
    const spec = r ? specFromRule(r.rule, r.rule.start ?? start, time, settings.daysOff) : null;
    if (spec) return { ...spec, start: maxDate(spec.start, today) };
  }
  return { ...presetSpec('week', start, time), weekdays: [isoWeekday(start)] };
}

const parseCivil = (v: string): CivilDate | null => parseDueDate(v)?.local.date ?? null;

function RepeatBuilder({
  tasks,
  today,
  settings,
  onBack,
  onDone,
}: {
  tasks: Task[];
  today: CivilDate;
  settings: Settings;
  onBack: () => void;
  onDone: () => void;
}) {
  const [spec, setSpec] = useState<RepeatSpec>(() => initialSpec(tasks[0], settings, today));
  const set = (p: Partial<RepeatSpec>) => setSpec((s) => ({ ...s, ...p }));
  const text = repeatString(spec, today);
  const ctx = dateContext(currentState().settings, new Date());
  const parsed = parseRecurrence(text, ctx);
  const next: CivilDate[] = [];
  if (parsed?.first) {
    let cur = parsed.first;
    next.push(cur.date);
    const o = { daysOff: settings.daysOff, startDay: settings.startDay };
    for (let i = 0; i < 3; i++) {
      const n = nextOccurrence(parsed.rule, cur, cur, o);
      if (!n) break;
      next.push(n.date);
      cur = n;
    }
  }
  const modes = monthModes(spec.every, spec.start);
  const days = Array.from({ length: 7 }, (_, i) => ((settings.startDay - 1 + i) % 7) + 1);
  const save = () => {
    if (!parsed?.first) return;
    if (
      setTaskRepeat(
        tasks.map((t) => t.id),
        () => text,
      )
    )
      onDone();
  };

  return (
    <form
      className="sched-panel repeat-builder"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <PanelHead title="Custom repeat" onBack={onBack} />
      <div className="sched-row">
        <span>Every</span>
        <div className="sched-inline">
          <input
            type="number"
            min={1}
            max={99}
            className="schedule-input every-n"
            aria-label="Interval"
            value={spec.every}
            onChange={(e) => {
              const every = Math.max(1, Math.min(99, Number(e.target.value) || 1));
              setSpec((s) => ({
                ...s,
                every,
                monthMode: monthModes(every, s.start).includes(s.monthMode) ? s.monthMode : 'date',
              }));
            }}
          />
          <select
            className="schedule-input"
            aria-label="Unit"
            value={spec.unit}
            onChange={(e) => {
              const unit = e.target.value as RepeatUnit;
              set({
                unit,
                weekdays: unit === 'week' && !spec.weekdays.length ? [isoWeekday(spec.start)] : spec.weekdays,
              });
            }}
          >
            {(Object.keys(UNIT_LABELS) as RepeatUnit[]).map((u) => (
              <option key={u} value={u}>
                {UNIT_LABELS[u][spec.every === 1 ? 0 : 1]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {spec.unit === 'week' && (
        <div className="sched-row">
          <span>On</span>
          <div className="weekday-toggles" role="group" aria-label="Days of the week">
            {days.map((d) => {
              const on = spec.weekdays.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  aria-label={weekdayName({ y: 2024, m: 1, d })}
                  className={`wd-toggle ${on ? 'on' : ''}`}
                  onClick={() => {
                    const wds = on ? spec.weekdays.filter((x) => x !== d) : [...spec.weekdays, d];
                    if (wds.length) set({ weekdays: wds });
                  }}
                >
                  {WEEKDAYS_SHORT[d - 1]!.slice(0, 2)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {spec.unit === 'month' && modes.length > 1 && (
        <label className="sched-row">
          <span>On</span>
          <select
            className="schedule-input"
            value={spec.monthMode}
            onChange={(e) => set({ monthMode: e.target.value as MonthMode })}
          >
            {modes.map((m) => (
              <option key={m} value={m}>
                {monthModeLabel(m, spec.start)}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="sched-row">
        <span>Starts</span>
        <input
          type="date"
          className="schedule-input"
          value={formatDate(spec.start)}
          min={formatDate(today)}
          onChange={(e) => {
            const d = parseCivil(e.target.value);
            if (!d) return;
            setSpec((s) => ({
              ...s,
              start: d,
              weekdays: s.unit === 'week' && s.weekdays.length <= 1 ? [isoWeekday(d)] : s.weekdays,
              monthMode: monthModes(s.every, d).includes(s.monthMode) ? s.monthMode : 'date',
            }));
          }}
        />
      </label>

      <div className="sched-row">
        <span>Time</span>
        <div className="sched-inline">
          <input
            type="time"
            step={300}
            className="schedule-input"
            aria-label="Time"
            value={spec.time ? clockText(spec.time) : ''}
            onChange={(e) => {
              const m = /^(\d{2}):(\d{2})$/.exec(e.target.value);
              set({ time: m ? { h: Number(m[1]), mi: Number(m[2]) } : null });
            }}
          />
          {spec.time && (
            <button
              type="button"
              className="icon-btn"
              aria-label="No time"
              onClick={() => set({ time: null })}
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="sched-row">
        <span>Ends</span>
        <div className="sched-inline">
          <select
            className="schedule-input"
            aria-label="Ends"
            value={spec.end ? 'on' : 'never'}
            onChange={(e) =>
              set({
                end: e.target.value === 'on' ? addDays(spec.start, spec.unit === 'year' ? 730 : 90) : null,
              })
            }
          >
            <option value="never">Never</option>
            <option value="on">On date</option>
          </select>
          {spec.end && (
            <input
              type="date"
              className="schedule-input"
              aria-label="End date"
              min={formatDate(spec.start)}
              value={formatDate(spec.end)}
              onChange={(e) => {
                const d = parseCivil(e.target.value);
                if (d) set({ end: d });
              }}
            />
          )}
        </div>
      </div>

      <label className="sched-row">
        <span>Next date from</span>
        <select
          className="schedule-input"
          value={spec.fromCompletion ? 'done' : 'due'}
          onChange={(e) => set({ fromCompletion: e.target.value === 'done' })}
        >
          <option value="due">Scheduled date</option>
          <option value="done">Completion date</option>
        </select>
      </label>

      <div className="repeat-preview" aria-live="polite">
        <code>{text}</code>
        {next.length ? (
          <span className="muted small">
            {spec.fromCompletion ? 'First: ' : 'Next: '}
            {(spec.fromCompletion ? next.slice(0, 1) : next)
              .map((d) => longDate(d, settings.dateFormat, today.y))
              .join(', ')}
            {!spec.fromCompletion && next.length === 4 ? '…' : ''}
          </span>
        ) : (
          <span className="small tone-overdue">No dates in that range</span>
        )}
      </div>

      <div className="sched-actions">
        <span className="spacer" />
        <button type="button" className="btn small" onClick={onBack}>
          Cancel
        </button>
        <button type="submit" className="btn small btn-primary" disabled={!parsed?.first}>
          Save
        </button>
      </div>
    </form>
  );
}
