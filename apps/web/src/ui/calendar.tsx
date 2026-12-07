/**
 * Mini month calendar for the scheduler, deadline and reminder pickers. Weeks start on the user's
 * start day; each day can show a small load bar (one segment per project color, up to 4).
 * Arrow keys move by day/week, PageUp/PageDown by month, Enter/Space picks.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  addDays,
  addMonths,
  compareDates,
  formatDate,
  isoWeekday,
  sameDate,
  startOfWeek,
  type CivilDate,
} from '@todontist/core';
import { longDate, WEEKDAYS_SHORT, type DateFormat } from '../format.js';
import { Icon } from './icons.js';

const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export interface DayLoad {
  count: number;
  /** One entry per task, project color hex. */
  colors: string[];
}

export function MiniCalendar({
  value,
  today,
  startDay,
  dateFormat,
  onPick,
  loads,
  min,
}: {
  value: CivilDate | null;
  today: CivilDate;
  startDay: number;
  dateFormat: DateFormat;
  onPick: (d: CivilDate) => void;
  /** Tasks per day, keyed "YYYY-MM-DD". */
  loads?: Map<string, DayLoad>;
  /** Days before this are dimmed (still pickable). */
  min?: CivilDate;
}) {
  const [focus, setFocus] = useState<CivilDate>(value ?? today);
  const [month, setMonth] = useState({ y: (value ?? today).y, m: (value ?? today).m });
  const grid = useRef<HTMLDivElement>(null);
  const keyed = useRef(false);

  useEffect(() => {
    if (focus.y !== month.y || focus.m !== month.m) setMonth({ y: focus.y, m: focus.m });
    if (keyed.current) {
      grid.current?.querySelector<HTMLElement>(`[data-date="${formatDate(focus)}"]`)?.focus();
      keyed.current = false;
    }
  }, [focus, month.y, month.m]);

  const first: CivilDate = { y: month.y, m: month.m, d: 1 };
  const gridStart = startOfWeek(first, startDay);
  const weeks = Math.ceil(compareDates(addMonths(first, 1), gridStart) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(gridStart, i));
  const heads = Array.from({ length: 7 }, (_, i) => WEEKDAYS_SHORT[(startDay - 1 + i) % 7]!.slice(0, 2));

  const shiftMonth = (n: number) => {
    const d = addMonths(first, n);
    setMonth({ y: d.y, m: d.m });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step: Record<string, () => CivilDate> = {
      ArrowLeft: () => addDays(focus, -1),
      ArrowRight: () => addDays(focus, 1),
      ArrowUp: () => addDays(focus, -7),
      ArrowDown: () => addDays(focus, 7),
      PageUp: () => addMonths(focus, -1),
      PageDown: () => addMonths(focus, 1),
      Home: () => startOfWeek(focus, startDay),
      End: () => addDays(startOfWeek(focus, startDay), 6),
    };
    const fn = step[e.key];
    if (!fn) return;
    e.preventDefault();
    e.stopPropagation();
    keyed.current = true;
    setFocus(fn());
  };
  const focusInMonth = focus.y === month.y && focus.m === month.m;

  return (
    <div className="mini-cal">
      <div className="mini-cal-head">
        <span className="mini-cal-title">
          {FULL_MONTHS[month.m - 1]} {month.y !== today.y ? month.y : ''}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous month"
          disabled={month.y === today.y && month.m === today.m}
          onClick={() => shiftMonth(-1)}
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <button
          type="button"
          className="icon-btn mini-cal-today"
          aria-label="This month"
          title="Back to today"
          onClick={() => {
            setMonth({ y: today.y, m: today.m });
            setFocus(today);
          }}
        >
          <span className="mini-cal-dot" />
        </button>
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => shiftMonth(1)}>
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      <div className="mini-cal-grid" role="grid" ref={grid} onKeyDown={onKeyDown}>
        {heads.map((h, i) => (
          <span key={i} className="mini-cal-wd" role="columnheader">
            {h}
          </span>
        ))}
        {days.map((d) => {
          const key = formatDate(d);
          const out = d.m !== month.m;
          const sel = value && sameDate(d, value);
          const isToday = sameDate(d, today);
          const past = min && compareDates(d, min) < 0;
          const load = loads?.get(key);
          const tabbable = focusInMonth ? sameDate(d, focus) : d.d === 1 && !out;
          return (
            <button
              key={key}
              type="button"
              role="gridcell"
              data-date={key}
              tabIndex={tabbable ? 0 : -1}
              aria-selected={!!sel}
              aria-label={`${longDate(d, dateFormat)}${load ? `, ${load.count} task${load.count === 1 ? '' : 's'}` : ''}`}
              className={[
                'mini-cal-day',
                out && 'out',
                sel && 'selected',
                isToday && 'today',
                past && 'past',
                isoWeekday(d) >= 6 && 'weekend',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => onPick(d)}
              onFocus={() => setFocus(d)}
              title={load ? `${load.count} task${load.count === 1 ? '' : 's'}` : undefined}
            >
              <span className="mini-cal-num">{d.d}</span>
              {load && (
                <span className="mini-cal-load" aria-hidden="true">
                  {load.colors.slice(0, 4).map((c, i) => (
                    <span key={i} style={{ background: c }} />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
