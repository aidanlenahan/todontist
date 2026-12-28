/**
 * Reminders in the task detail: the list (with remove) and an "Add reminder" popover with two tabs,
 * "Date & time" (typed or calendar + time; typed text may repeat: "every day 8:30am") and
 * "Before task" (minutes/hours/days before the task's time).
 */
import { useState } from 'react';
import { dueLocal } from '@todontist/client';
import { makeDue, type CivilDate, type Due, type Reminder, type Task } from '@todontist/core';
import type { Settings } from '@todontist/sync';
import { dueFromText, dueString, run } from '../actions.js';
import { useData, useNow } from '../data.js';
import { formatTimeOfDay, longDate, plural, todayDate } from '../format.js';
import { clockText } from '../repeat.js';
import { MiniCalendar } from '../ui/calendar.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor, type Anchor } from '../ui/popover.js';
import { describeDue } from './Scheduler.js';
import { focusPickers } from '../ui-state.js';

export function describeOffset(m: number): string {
  if (m === 0) return 'At the time of the task';
  if (m % 1440 === 0) return `${plural(m / 1440, 'day')} before`;
  if (m % 60 === 0) return `${plural(m / 60, 'hour')} before`;
  if (m > 60) return `${Math.floor(m / 60)}h ${m % 60}m before`;
  return `${m} min before`;
}

export function describeReminder(r: Reminder, settings: Settings): string {
  if (r.type === 'relative') return describeOffset(r.minuteOffset ?? 0);
  if (!r.due) return 'At a set time';
  return describeDue(r.due, settings);
}

export function Reminders({ task }: { task: Task }) {
  const { state } = useData();
  const add = useAnchor();
  const reminders = Object.values(state.reminders)
    .filter((r) => r.taskId === task.id)
    .sort((a, b) =>
      a.type !== b.type ? (a.type === 'relative' ? -1 : 1) : (a.minuteOffset ?? 0) - (b.minuteOffset ?? 0),
    );
  const hasTime = !!dueLocal(task.due, state.settings.timezone)?.time;
  return (
    <div className="reminders">
      {reminders.length > 0 && (
        <ul>
          {reminders.map((r) => (
            <li key={r.id} className={r.type === 'relative' && !hasTime ? 'muted' : ''}>
              <Icon name={r.due?.isRecurring ? 'repeat' : 'alarm'} size={15} />
              <span>
                {describeReminder(r, state.settings)}
                {r.type === 'relative' && !hasTime && ' (task has no time)'}
              </span>
              <button
                type="button"
                className="chip-x"
                aria-label="Remove reminder"
                onClick={() =>
                  run({ type: 'reminder_delete', args: { id: r.id } }, { toast: 'Reminder removed' })
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={`field-btn ${reminders.length ? '' : 'empty'}`} onClick={add.toggle}>
        <Icon name="plus" size={15} />
        <span>Add reminder</span>
      </button>
      {add.anchor && <ReminderPopover anchor={add.anchor} task={task} onClose={add.close} />}
    </div>
  );
}

const OFFSETS = [0, 5, 10, 15, 30, 60, 120, 180, 1440, 2880];

export function ReminderPopover({
  anchor,
  task,
  onClose,
}: {
  anchor: Anchor;
  task: Task;
  onClose: () => void;
}) {
  const { state } = useData();
  const now = useNow();
  const settings = state.settings;
  const today = todayDate(settings, now);
  const due = dueLocal(task.due, settings.timezone);
  const [tab, setTab] = useState<'time' | 'before'>(due?.time ? 'before' : 'time');
  const [text, setText] = useState('');
  const [date, setDate] = useState<CivilDate>(due?.date ?? today);
  const [time, setTime] = useState(due?.time ? clockText(due.time) : '09:00');
  const [custom, setCustom] = useState({ n: 45, unit: 'minute' as 'minute' | 'hour' | 'day' });

  const addAbsolute = (d: Due) => {
    run(
      { type: 'reminder_add', args: { taskId: task.id, type: 'absolute', due: d } },
      { toast: 'Reminder added' },
    );
    onClose();
  };
  const addRelative = (minuteOffset: number) => {
    run(
      { type: 'reminder_add', args: { taskId: task.id, type: 'relative', minuteOffset } },
      { toast: 'Reminder added' },
    );
    onClose();
  };

  const typed = text.trim() ? dueFromText(text) : null;
  const typedDue = typed && typed !== 'clear' ? typed : null;
  const typedOk = !!typedDue && !!dueLocal(typedDue, settings.timezone)?.time;
  const preview = !text.trim()
    ? null
    : typedDue
      ? typedOk
        ? describeDue(typedDue, settings)
        : 'Add a time, like “fri 9am”'
      : 'Not a date I understand';

  const pickedTime = /^(\d{2}):(\d{2})$/.exec(time);
  const pickedAt = pickedTime
    ? { date, time: { h: Number(pickedTime[1]), mi: Number(pickedTime[2]) } }
    : null;

  return (
    <Popover anchor={anchor} onClose={onClose} label="Add reminder" className="schedule-pop reminder-pop">
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'time'}
          className="tab"
          onClick={() => setTab('time')}
        >
          Date &amp; time
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'before'}
          className="tab"
          onClick={() => setTab('before')}
        >
          Before task
        </button>
      </div>

      {tab === 'time' ? (
        <div role="tabpanel" className="sched-panel">
          <input
            autoFocus={focusPickers()}
            className="schedule-input"
            placeholder="Type: tomorrow 9am, every day 8:30am…"
            aria-label="Reminder date and time"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && typedOk) {
                e.preventDefault();
                addAbsolute(typedDue!);
              }
            }}
          />
          {preview && <p className={`schedule-preview ${typedOk ? '' : 'muted'}`}>{preview}</p>}
          {!text.trim() && (
            <>
              <MiniCalendar
                value={date}
                today={today}
                startDay={settings.startDay}
                dateFormat={settings.dateFormat}
                onPick={setDate}
                min={today}
              />
              <div className="sched-row">
                <span>{longDate(date, settings.dateFormat, today.y)}</span>
                <input
                  type="time"
                  step={300}
                  className="schedule-input reminder-time"
                  aria-label="Time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
              <div className="sched-actions">
                <span className="spacer" />
                <button
                  type="button"
                  className="btn small btn-primary"
                  disabled={!pickedAt}
                  onClick={() => pickedAt && addAbsolute(makeDue(pickedAt, dueString(pickedAt), false))}
                >
                  Add reminder
                </button>
              </div>
            </>
          )}
          {text.trim() && (
            <div className="sched-actions">
              <span className="spacer" />
              <button
                type="button"
                className="btn small btn-primary"
                disabled={!typedOk}
                onClick={() => typedDue && addAbsolute(typedDue)}
              >
                {typedDue?.isRecurring ? 'Add repeating reminder' : 'Add reminder'}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div role="tabpanel" className="sched-panel">
          {!due?.time ? (
            <p className="muted small">
              “Before task” reminders need the task to have a time. Give it one in the date picker, or use
              “Date &amp; time”.
            </p>
          ) : (
            <p className="muted small">
              Task is at {formatTimeOfDay(due.time, settings.timeFormat)} ·{' '}
              {longDate(due.date, settings.dateFormat, today.y)}
            </p>
          )}
          <div className="menu" role="menu">
            {OFFSETS.map((m) => (
              <button
                key={m}
                type="button"
                role="menuitem"
                className="menu-item"
                disabled={!due?.time}
                onClick={() => addRelative(m)}
              >
                <Icon name="alarm" size={16} />
                <span className="menu-label">{describeOffset(m)}</span>
              </button>
            ))}
          </div>
          <form
            className="sched-row"
            onSubmit={(e) => {
              e.preventDefault();
              const mult = custom.unit === 'day' ? 1440 : custom.unit === 'hour' ? 60 : 1;
              addRelative(Math.min(custom.n * mult, 43200));
            }}
          >
            <span>Custom</span>
            <div className="sched-inline">
              <input
                type="number"
                min={1}
                max={999}
                className="schedule-input every-n"
                aria-label="Amount"
                value={custom.n}
                disabled={!due?.time}
                onChange={(e) => setCustom((c) => ({ ...c, n: Math.max(1, Number(e.target.value) || 1) }))}
              />
              <select
                className="schedule-input"
                aria-label="Unit"
                value={custom.unit}
                disabled={!due?.time}
                onChange={(e) => setCustom((c) => ({ ...c, unit: e.target.value as typeof c.unit }))}
              >
                <option value="minute">min</option>
                <option value="hour">hours</option>
                <option value="day">days</option>
              </select>
              <button type="submit" className="btn small" disabled={!due?.time}>
                Add
              </button>
            </div>
          </form>
        </div>
      )}
    </Popover>
  );
}
