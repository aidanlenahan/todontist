/**
 * Calendar layout: month, week or 3 days. Week and 3-day views have an all-day lane and a time grid:
 * drag a task to another day or time, drag its bottom edge to change the duration, click an empty
 * slot to add a 30-minute task there. Month cells take drops too. The Plan sidebar lists overdue and
 * unscheduled tasks to drag in (or drop a task there to take its date off). Dragging a selected task
 * moves the whole selection by the same amount.
 *
 * Dragging uses pointer events directly (the grid maps a pointer position to a date and minute);
 * every action is also available from the task's menu and keyboard shortcuts.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
} from 'react';
import {
  addDays,
  compareDates,
  dayNumber,
  formatDate,
  instantToLocal,
  minutesOf,
  parseDueDate,
  type CivilDate,
  type Id,
  type Task,
} from '@todontist/core';
import { dueLocal, type NewCommand } from '@todontist/client';
import type { Settings } from '@todontist/sync';
import { dueAt, run, state } from '../actions.js';
import { useData, useNow } from '../data.js';
import { colorHex, formatTimeOfDay, monthShort, todayDate, WEEKDAYS_SHORT, weekdayName } from '../format.js';
import { plainText } from '../markdown.js';
import { openTask } from '../router.js';
import { focusTask, getSelection, toggleSelect, useSelection } from '../selection.js';
import { useShortcuts } from '../keymap.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor } from '../ui/popover.js';
import { openQuickAdd, useMobile, type QuickAddDefaults } from '../ui-state.js';
import { menuTargets, openTaskPopover } from '../tasks/TaskMenu.js';
import {
  calendarItems,
  DEFAULT_MIN,
  HOUR_PX,
  layoutLanes,
  MONTHS_LONG,
  PX_PER_MIN,
  SNAP,
  visibleDays,
  type CalItem,
} from './calmath.js';
import type { CalRange, ViewOpts } from './options.js';
import { setViewOptions } from './view-options.js';

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const snap = (m: number) => Math.round(m / SNAP) * SNAP;
const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const civil = (key: string) => parseDueDate(key)!.local.date;

function itemColor(t: Task, by: ViewOpts['calColor']): string {
  const s = state();
  if (by === 'priority') return `var(--p${t.priority})`;
  if (by === 'label') {
    const name = t.labels[0]?.toLowerCase();
    const l = name ? Object.values(s.labels).find((x) => x.name.toLowerCase() === name) : null;
    return l ? colorHex(l.color) : 'var(--fg-3)';
  }
  if (by === 'project') {
    const p = s.projects[t.projectId];
    return p && !p.isInbox ? colorHex(p.color) : 'var(--accent)';
  }
  return 'var(--accent)';
}

// ── Dragging ──────────────────────────────────────────────────────────────

type Target =
  | { kind: 'slot'; date: string; minute: number }
  | { kind: 'day'; date: string; allDay: boolean }
  | { kind: 'plan' };

/** Pointer-up after a drag also fires a click on whatever is underneath; ignore that one. */
let draggedAt = 0;
const justDragged = () => Date.now() - draggedAt < 400;

interface DragOp {
  kind: 'move' | 'resize';
  task: Task;
  item: CalItem | null; // null: dragged in from the Plan sidebar
  x: number;
  y: number;
  /** Minutes between the item's start and where it was grabbed. */
  grab: number;
  moved: boolean;
  pointerId: number;
}

function targetAt(x: number, y: number, op: DragOp): Target | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  if (el.closest('[data-cal-plan]')) return { kind: 'plan' };
  const col = el.closest<HTMLElement>('[data-cal-col]');
  if (col) {
    const r = col.getBoundingClientRect();
    const raw = (y - r.top) / PX_PER_MIN - op.grab;
    const dur = op.item?.duration ?? DEFAULT_MIN;
    return {
      kind: 'slot',
      date: col.dataset.calCol!,
      minute: clamp(snap(raw), 0, 1440 - Math.min(dur, 1440 - SNAP)),
    };
  }
  const day = el.closest<HTMLElement>('[data-cal-day]');
  if (day) return { kind: 'day', date: day.dataset.calDay!, allDay: day.hasAttribute('data-cal-allday') };
  return null;
}

function applyMove(op: DragOp, t: Target) {
  const s = state();
  const sel = getSelection().selected;
  const ids: Id[] = sel.has(op.task.id) && sel.size > 1 ? [...sel] : [op.task.id];
  const tz = s.settings.timezone;
  const origin = op.item ? civil(op.item.date) : null;
  const cmds: NewCommand[] = [];
  for (const id of ids) {
    const task = s.tasks[id];
    if (!task) continue;
    if (t.kind === 'plan') {
      if (task.due) cmds.push({ type: 'task_update', args: { id, due: null } });
      continue;
    }
    const cur = dueLocal(task.due, tz);
    const target = civil(t.date);
    // The grabbed task goes exactly where dropped; the rest of the selection shifts by as much.
    const delta = origin ? dayNumber(target) - dayNumber(origin) : 0;
    const date = id === op.task.id || !cur ? target : addDays(cur.date, delta);
    let time = cur?.time ?? null;
    if (t.kind === 'slot') {
      if (id === op.task.id || !cur?.time || op.item?.start == null)
        time = { h: Math.floor(t.minute / 60), mi: t.minute % 60 };
      else {
        const m = clamp(minutesOf(cur.time) + (t.minute - op.item.start), 0, 1440 - SNAP);
        time = { h: Math.floor(m / 60), mi: m % 60 };
      }
    } else if (t.allDay) {
      // The all-day lane takes the time off; month cells keep it.
      time = null;
    }
    cmds.push({ type: 'task_update', args: { id, due: dueAt(task, date, time) } });
  }
  if (cmds.length)
    run(cmds, {
      toast:
        t.kind === 'plan'
          ? 'Date removed'
          : ids.length > 1
            ? `${ids.length} tasks rescheduled`
            : 'Rescheduled',
    });
}

// ── Component ─────────────────────────────────────────────────────────────

export function CalendarLayout({
  viewKey,
  opts,
  tasks,
  addDefaults,
}: {
  viewKey: string;
  opts: ViewOpts;
  tasks: Task[];
  addDefaults?: QuickAddDefaults;
}) {
  const { state: s } = useData();
  const now = useNow();
  const today = todayDate(s.settings, now);
  const [anchor, setAnchor] = useState<CivilDate>(today);
  const mobile = useMobile();
  const plan = useAnchor();
  const range: CalRange = mobile && opts.calRange === 'week' ? '3day' : opts.calRange;
  const days = useMemo(
    () => visibleDays(range, anchor, s.settings.startDay),
    [range, anchor, s.settings.startDay],
  );
  const from = days[0]!;
  const to = days.at(-1)!;
  const items = useMemo(
    () => calendarItems(tasks, s.settings, from, to, opts.occurrences, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, s.settings, formatDate(from), formatDate(to), opts.occurrences, now.getHours()],
  );
  const deadlines = useMemo(() => {
    const out = new Map<string, Task[]>();
    for (const t of tasks) {
      if (!t.deadline) continue;
      const d = t.deadline.date;
      if (d >= formatDate(from) && d <= formatDate(to)) out.set(d, [...(out.get(d) ?? []), t]);
    }
    return out;
  }, [tasks, from, to]);

  // Drag state.
  const opRef = useRef<DragOp | null>(null);
  const [preview, setPreview] = useState<{ target: Target; duration: number; key: string } | null>(null);
  const [resize, setResize] = useState<{ key: string; duration: number } | null>(null);

  const onPointerMove = (e: PointerEvent) => {
    const op = opRef.current;
    if (!op || e.pointerId !== op.pointerId) return;
    // Fingers scroll (the browser then cancels the pointer) or tap; only mouse and pen drag.
    if (e.pointerType === 'touch') return;
    if (!op.moved && Math.hypot(e.clientX - op.x, e.clientY - op.y) < 5) return;
    op.moved = true;
    document.body.classList.add('cal-dragging');
    if (op.kind === 'resize' && op.item?.start != null) {
      const col = document.querySelector<HTMLElement>(`[data-cal-col="${op.item.date}"]`);
      if (!col) return;
      const r = col.getBoundingClientRect();
      const end = clamp(snap((e.clientY - r.top) / PX_PER_MIN), op.item.start + SNAP, 1440);
      setResize({ key: op.item.key, duration: end - op.item.start });
      return;
    }
    const t = targetAt(e.clientX, e.clientY, op);
    setPreview(
      t ? { target: t, duration: op.item?.duration ?? DEFAULT_MIN, key: op.item?.key ?? op.task.id } : null,
    );
  };
  const end = (e: PointerEvent, cancel = false) => {
    const op = opRef.current;
    if (!op || e.pointerId !== op.pointerId) return;
    opRef.current = null;
    document.body.classList.remove('cal-dragging');
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    setPreview(null);
    setResize(null);
    if (op.moved) draggedAt = Date.now();
    if (cancel) return;
    if (!op.moved) {
      // A click: select with Ctrl/Cmd, otherwise open.
      if (e.ctrlKey || e.metaKey) toggleSelect(op.task.id);
      else {
        focusTask(op.task.id);
        openTask(op.task.id);
      }
      return;
    }
    if (op.kind === 'resize' && op.item?.start != null) {
      const col = document.querySelector<HTMLElement>(`[data-cal-col="${op.item.date}"]`);
      if (!col) return;
      const r = col.getBoundingClientRect();
      const endMin = clamp(snap((e.clientY - r.top) / PX_PER_MIN), op.item.start + SNAP, 1440);
      run(
        {
          type: 'task_update',
          args: { id: op.task.id, duration: { amount: endMin - op.item.start, unit: 'minute' } },
        },
        { toast: 'Duration changed' },
      );
      return;
    }
    const t = targetAt(e.clientX, e.clientY, op);
    if (t) applyMove(op, t);
  };
  const onUp = (e: PointerEvent) => end(e);
  const onCancel = (e: PointerEvent) => end(e, true);
  useEffect(
    () => () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.classList.remove('cal-dragging');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const startDrag = (e: RPointerEvent, task: Task, item: CalItem | null, kind: 'move' | 'resize') => {
    if (e.button !== 0 || item?.occurrence) return;
    e.stopPropagation();
    let grab = 0;
    if (item?.start != null && kind === 'move') {
      const col = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-cal-col]');
      if (col) grab = (e.clientY - col.getBoundingClientRect().top) / PX_PER_MIN - item.start;
    }
    opRef.current = {
      kind,
      task,
      item,
      x: e.clientX,
      y: e.clientY,
      grab,
      moved: false,
      pointerId: e.pointerId,
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const step = (dir: number) =>
    setAnchor((a) =>
      range === 'month'
        ? {
            y: a.m + dir > 12 ? a.y + 1 : a.m + dir < 1 ? a.y - 1 : a.y,
            m: ((a.m - 1 + dir + 12) % 12) + 1,
            d: 1,
          }
        : addDays(a, dir * (range === 'week' ? 7 : 3)),
    );
  useShortcuts({
    'period-today': () => setAnchor(today),
    'period-prev': () => step(-1),
    'period-next': () => step(1),
  });
  const title =
    range === 'month'
      ? `${MONTHS_LONG[anchor.m - 1]} ${anchor.y}`
      : from.m === to.m
        ? `${MONTHS_LONG[from.m - 1]} ${from.y}`
        : `${monthShort(from.m)} – ${monthShort(to.m)} ${to.y}`;

  const add = (date: string, minute: number | null) =>
    openQuickAdd({
      ...addDefaults,
      dueDate: date,
      ...(minute !== null ? { dueTime: hhmm(minute), duration: 30 } : {}),
    });

  const evProps = { opts, startDrag, preview, resize };

  return (
    <div className={`cal cal-${range}`}>
      <div className="cal-toolbar">
        <div className="segmented" role="radiogroup" aria-label="Calendar range">
          {(['month', 'week', '3day'] as CalRange[]).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={range === r}
              className={range === r ? 'on' : ''}
              onClick={() => setViewOptions(viewKey, { calRange: r })}
            >
              {r === 'month' ? 'Month' : r === 'week' ? 'Week' : '3 days'}
            </button>
          ))}
        </div>
        <div className="week-nav">
          <button type="button" className="icon-btn" aria-label="Previous" onClick={() => step(-1)}>
            <Icon name="chevronLeft" />
          </button>
          <button type="button" className="btn small" onClick={() => setAnchor(today)}>
            Today
          </button>
          <button type="button" className="icon-btn" aria-label="Next" onClick={() => step(1)}>
            <Icon name="chevronRight" />
          </button>
        </div>
        <h2 className="cal-title">{title}</h2>
        <button
          type="button"
          className={`btn small ${opts.planOpen ? 'on' : ''}`}
          aria-pressed={mobile ? undefined : opts.planOpen}
          onClick={mobile ? plan.toggle : () => setViewOptions(viewKey, { planOpen: !opts.planOpen })}
        >
          Plan
        </button>
      </div>
      {plan.anchor && (
        <Popover anchor={plan.anchor} onClose={plan.close} label="Plan" className="plan-sheet">
          <PlanSidebar
            tasks={tasks}
            today={today}
            startDrag={startDrag}
            dropping={false}
            onPick={(t) => {
              plan.close();
              openTaskPopover('schedule', plan.anchor!, [t.id]);
            }}
          />
        </Popover>
      )}
      <div className="cal-body">
        <div className="cal-main">
          {range === 'month' ? (
            <MonthGrid
              days={days}
              anchor={anchor}
              today={today}
              items={items}
              deadlines={deadlines}
              startDay={s.settings.startDay}
              onAdd={(d) => add(d, null)}
              onMore={(d) => {
                setAnchor(civil(d));
                setViewOptions(viewKey, { calRange: '3day' });
              }}
              {...evProps}
            />
          ) : (
            <TimeGrid
              days={days}
              today={today}
              now={now}
              items={items}
              deadlines={deadlines}
              settings={s.settings}
              onAdd={add}
              {...evProps}
            />
          )}
        </div>
        {opts.planOpen && !mobile && (
          <PlanSidebar
            tasks={tasks}
            today={today}
            startDrag={startDrag}
            dropping={preview?.target.kind === 'plan'}
          />
        )}
      </div>
    </div>
  );
}

interface EvProps {
  opts: ViewOpts;
  startDrag: (e: RPointerEvent, task: Task, item: CalItem | null, kind: 'move' | 'resize') => void;
  preview: { target: Target; duration: number; key: string } | null;
  resize: { key: string; duration: number } | null;
}

// ── Event chip ────────────────────────────────────────────────────────────

function EventChip({
  item,
  opts,
  startDrag,
  style,
  timed,
  resizeTo,
}: EvProps & { item: CalItem; style?: React.CSSProperties; timed?: boolean; resizeTo?: number }) {
  const { state: s } = useData();
  const sel = useSelection();
  const t = item.task;
  const color = itemColor(t, opts.calColor);
  const label = plainText(t.content);
  const time =
    item.start !== null
      ? formatTimeOfDay({ h: Math.floor(item.start / 60), mi: item.start % 60 }, s.settings.timeFormat)
      : null;
  const selected = !item.occurrence && sel.selected.has(t.id);
  return (
    <div
      role="button"
      tabIndex={0}
      className={`cal-event ${timed ? 'timed' : ''} ${timed && (resizeTo ?? item.duration) <= 45 ? 'short' : ''} ${item.occurrence ? 'occurrence' : ''} ${selected ? 'selected' : ''} ${sel.focused === t.id && !item.occurrence ? 'focused' : ''}`}
      style={{ ...style, ['--ev' as string]: color, ...(resizeTo ? { height: resizeTo * PX_PER_MIN } : {}) }}
      data-task-id={item.occurrence ? undefined : t.id}
      title={`${time ? `${time} · ` : ''}${label}${item.occurrence ? ' (repeats)' : ''}`}
      aria-label={`${label}${time ? `, ${time}` : ''}`}
      onPointerDown={(e) => startDrag(e, t, item, 'move')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openTask(t.id);
        }
      }}
      onFocus={() => !item.occurrence && focusTask(t.id)}
      onContextMenu={(e) => {
        if (item.occurrence) return;
        e.preventDefault();
        openTaskPopover('menu', { x: e.clientX, y: e.clientY }, menuTargets(t.id));
      }}
    >
      <span className={`cal-check prio-${t.priority} ${t.checked ? 'checked' : ''}`} aria-hidden="true" />
      <span className="cal-event-text">
        {time && <span className="cal-time">{time}</span>}
        {item.occurrence && <Icon name="repeat" size={11} />}
        {label}
      </span>
      {timed && !item.occurrence && (
        <span
          className="cal-resize"
          aria-hidden="true"
          onPointerDown={(e) => startDrag(e, t, item, 'resize')}
        />
      )}
    </div>
  );
}

function DeadlineChip({ task }: { task: Task }) {
  return (
    <button
      type="button"
      className="cal-deadline"
      title={`Deadline: ${plainText(task.content)}`}
      onClick={() => openTask(task.id)}
    >
      <Icon name="deadline" size={11} />
      {plainText(task.content)}
    </button>
  );
}

// ── Month ─────────────────────────────────────────────────────────────────

function MonthGrid({
  days,
  anchor,
  today,
  items,
  deadlines,
  startDay,
  onAdd,
  onMore,
  ...ev
}: EvProps & {
  days: CivilDate[];
  anchor: CivilDate;
  today: CivilDate;
  items: CalItem[];
  deadlines: Map<string, Task[]>;
  startDay: number;
  onAdd: (date: string) => void;
  onMore: (date: string) => void;
}) {
  const byDay = new Map<string, CalItem[]>();
  for (const it of items) byDay.set(it.date, [...(byDay.get(it.date) ?? []), it]);
  const MAX = 4;
  const target = ev.preview?.target;
  return (
    <div className="cal-month" role="grid" aria-label="Month">
      <div className="cal-month-head" role="row">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} role="columnheader" className="cal-wd">
            {WEEKDAYS_SHORT[(startDay - 1 + i) % 7]}
          </div>
        ))}
      </div>
      <div className="cal-month-grid">
        {days.map((d) => {
          const key = formatDate(d);
          const list = byDay.get(key) ?? [];
          const dls = deadlines.get(key) ?? [];
          const shown = list.slice(0, MAX);
          const isToday = key === formatDate(today);
          return (
            <div
              key={key}
              role="gridcell"
              data-cal-day={key}
              className={`cal-cell ${d.m !== anchor.m ? 'other' : ''} ${isToday ? 'today' : ''} ${target?.kind === 'day' && target.date === key ? 'drop' : ''}`}
              onClick={(e) => {
                if (justDragged() || (e.target as HTMLElement).closest('.cal-event, button')) return;
                onAdd(key);
              }}
            >
              <span className="cal-dn" aria-label={`${weekdayName(d)} ${d.d}`}>
                {d.d === 1 ? `${monthShort(d.m)} 1` : d.d}
              </span>
              {dls.map((t) => (
                <DeadlineChip key={`dl:${t.id}`} task={t} />
              ))}
              {shown.map((it) => (
                <EventChip key={it.key} item={it} {...ev} />
              ))}
              {list.length > MAX && (
                <button type="button" className="cal-more link small" onClick={() => onMore(key)}>
                  {list.length - MAX} more
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Week / 3 days ─────────────────────────────────────────────────────────

function TimeGrid({
  days,
  today,
  now,
  items,
  deadlines,
  settings,
  onAdd,
  ...ev
}: EvProps & {
  days: CivilDate[];
  today: CivilDate;
  now: Date;
  items: CalItem[];
  deadlines: Map<string, Task[]>;
  settings: Settings;
  onAdd: (date: string, minute: number | null) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const cols = { gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` };
  const timed = items.filter((i) => i.start !== null);
  const allDay = items.filter((i) => i.start === null);
  const first = timed.length ? Math.min(...timed.map((i) => i.start!)) : 8 * 60;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = Math.max(0, Math.min(first, 8 * 60) - 30) * PX_PER_MIN;
    // Only when the range changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formatDate(days[0]!)]);

  const nowLocal = instantToLocal(now, settings.timezone);
  const nowMin = nowLocal?.time ? minutesOf(nowLocal.time) : null;
  const target = ev.preview?.target;

  return (
    <div className="cal-week">
      <div className="cal-week-head" style={cols}>
        <div />
        {days.map((d) => {
          const key = formatDate(d);
          return (
            <div key={key} className={`cal-day-head ${key === formatDate(today) ? 'today' : ''}`}>
              <span className="wd">{weekdayName(d).slice(0, 3)}</span>
              <span className="dn">{d.d}</span>
            </div>
          );
        })}
      </div>
      <div className="cal-allday" style={cols}>
        <div className="cal-gutter-label">All day</div>
        {days.map((d) => {
          const key = formatDate(d);
          return (
            <div
              key={key}
              data-cal-day={key}
              data-cal-allday=""
              className={`cal-allday-cell ${target?.kind === 'day' && target.date === key ? 'drop' : ''}`}
              onClick={(e) => {
                if (justDragged() || (e.target as HTMLElement).closest('.cal-event, button')) return;
                onAdd(key, null);
              }}
            >
              {(deadlines.get(key) ?? []).map((t) => (
                <DeadlineChip key={`dl:${t.id}`} task={t} />
              ))}
              {allDay
                .filter((i) => i.date === key)
                .map((it) => (
                  <EventChip key={it.key} item={it} {...ev} />
                ))}
            </div>
          );
        })}
      </div>
      <div className="cal-scroll" ref={scroller}>
        <div className="cal-grid" style={{ ...cols, height: 24 * HOUR_PX }}>
          <div className="cal-hours" aria-hidden="true">
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} style={{ top: h * HOUR_PX }}>
                {h ? formatTimeOfDay({ h, mi: 0 }, settings.timeFormat) : ''}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const key = formatDate(d);
            const list = timed.filter((i) => i.date === key);
            const lanes = layoutLanes(list);
            const isToday = key === formatDate(today);
            return (
              <div
                key={key}
                className={`cal-col ${isToday ? 'today' : ''}`}
                data-cal-col={key}
                onClick={(e) => {
                  if (justDragged() || (e.target as HTMLElement).closest('.cal-event')) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  const minute = clamp(Math.floor((e.clientY - r.top) / PX_PER_MIN / 30) * 30, 0, 1440 - 30);
                  onAdd(key, minute);
                }}
              >
                {list.map((it) => {
                  const l = lanes.get(it.key) ?? { lane: 0, lanes: 1 };
                  return (
                    <EventChip
                      key={it.key}
                      item={it}
                      timed
                      resizeTo={ev.resize?.key === it.key ? ev.resize.duration : undefined}
                      style={{
                        top: it.start! * PX_PER_MIN,
                        height: Math.max(it.duration * PX_PER_MIN, 18),
                        left: `calc(${(l.lane / l.lanes) * 100}% + 2px)`,
                        width: `calc(${100 / l.lanes}% - 4px)`,
                      }}
                      {...ev}
                    />
                  );
                })}
                {target?.kind === 'slot' && target.date === key && (
                  <div
                    className="cal-ghost"
                    style={{ top: target.minute * PX_PER_MIN, height: ev.preview!.duration * PX_PER_MIN }}
                  >
                    {formatTimeOfDay(
                      { h: Math.floor(target.minute / 60), mi: target.minute % 60 },
                      settings.timeFormat,
                    )}
                  </div>
                )}
                {isToday && nowMin !== null && (
                  <div className="cal-now" style={{ top: nowMin * PX_PER_MIN }} />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Plan sidebar ──────────────────────────────────────────────────────────

function PlanSidebar({
  tasks,
  today,
  startDrag,
  dropping,
  onPick,
}: {
  tasks: Task[];
  today: CivilDate;
  startDrag: EvProps['startDrag'];
  dropping: boolean;
  /** Phones: tapping a task picks its date (there's no dragging out of a sheet). */
  onPick?: (t: Task) => void;
}) {
  const { state: s } = useData();
  const tz = s.settings.timezone;
  const overdue = tasks.filter((t) => {
    const l = dueLocal(t.due, tz);
    return l && compareDates(l.date, today) < 0;
  });
  const none = tasks.filter((t) => !t.due);
  const row = (t: Task) => (
    <li key={t.id}>
      <div
        role="button"
        tabIndex={0}
        className="plan-item"
        data-task-id={t.id}
        onPointerDown={onPick ? undefined : (e) => startDrag(e, t, null, 'move')}
        onClick={onPick && (() => onPick(t))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (onPick ?? ((x) => openTask(x.id)))(t);
        }}
      >
        <span className={`cal-check prio-${t.priority}`} aria-hidden="true" />
        <span>{plainText(t.content)}</span>
      </div>
    </li>
  );
  return (
    <aside className={`cal-plan ${dropping ? 'drop' : ''}`} data-cal-plan aria-label="Plan">
      <p className="muted small">
        {onPick
          ? 'Tap a task to pick its day and time.'
          : 'Drag tasks onto the calendar. Drop one here to remove its date.'}
      </p>
      {overdue.length > 0 && (
        <>
          <h3>Overdue</h3>
          <ul>{overdue.map(row)}</ul>
        </>
      )}
      <h3>No date</h3>
      {none.length ? <ul>{none.map(row)}</ul> : <p className="muted small">Everything has a date.</p>}
    </aside>
  );
}
