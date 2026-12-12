/**
 * Productivity: a progress ring in the top bar (today's completions against the daily goal) that
 * opens a panel with Today / This week / Karma, and a short celebration when a goal is reached.
 */
import { useEffect, useState } from 'react';
import { useData } from '../data.js';
import { colorHex, longDate, monthShort, plural, WEEKDAYS_SHORT } from '../format.js';
import { navigate } from '../router.js';
import { openSettings } from '../settings/Settings.js';
import { Icon } from '../ui/icons.js';
import { Popover, useAnchor } from '../ui/popover.js';
import { showToast } from '../ui/toast.js';
import { KarmaLine, pickSeries, Ring, StackedBars, type Column } from './charts.js';
import { onCelebrate, sourceName, useProductivity, type Productivity } from './store.js';

const civil = (day: string) => ({ y: +day.slice(0, 4), m: +day.slice(5, 7), d: +day.slice(8, 10) });
const weekdayOf = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
const short = (day: string) => `${monthShort(+day.slice(5, 7))} ${+day.slice(8, 10)}`;

export function ProductivityButton() {
  const p = useProductivity();
  const { state } = useData();
  const menu = useAnchor();
  if (!p) return null;
  const { today, week } = p;
  // On a day off (or with no daily goal) the ring shows the week instead.
  const useWeek = today.dayOff || today.goal === 0;
  const value = useWeek ? week.count : today.count;
  const goal = useWeek ? week.goal : today.goal;
  const label = p.vacation
    ? 'Productivity: on vacation'
    : `Productivity: ${value} of ${goal} ${useWeek ? 'this week' : 'today'}`;
  return (
    <>
      <button
        type="button"
        className={`icon-btn prod-btn ${!p.vacation && goal > 0 && value >= goal ? 'done' : ''}`}
        aria-label={label}
        title={label}
        onClick={menu.toggle}
      >
        {p.vacation ? (
          <Icon name="sun" />
        ) : (
          <>
            <Ring value={value} goal={goal} />
            <span className="prod-count">{value}</span>
          </>
        )}
      </button>
      {menu.anchor && (
        <Popover
          anchor={menu.anchor}
          onClose={menu.close}
          placement="bottom-end"
          label="Productivity"
          className="prod-pop"
        >
          <Panel p={p} projects={state.projects} dateFormat={state.settings.dateFormat} close={menu.close} />
        </Popover>
      )}
    </>
  );
}

type Tab = 'today' | 'week' | 'karma';

function Panel({
  p,
  projects,
  dateFormat,
  close,
}: {
  p: Productivity;
  projects: Record<string, { name: string; color: string; isInbox: boolean; deletedAt: string | null }>;
  dateFormat: 'MDY' | 'DMY' | 'YMD';
  close: () => void;
}) {
  const [tab, setTab] = useState<Tab>(p.today.dayOff ? 'week' : 'today');
  const project = (id: string) => {
    const x = projects[id];
    return x && !x.deletedAt ? { name: x.isInbox ? 'Inbox' : x.name, color: colorHex(x.color) } : null;
  };

  const dayCols: Column[] = p.days.map((d, i) => ({
    key: d.date,
    label: i === p.days.length - 1 ? 'Today' : WEEKDAYS_SHORT[weekdayOf(d.date)]!.slice(0, 2),
    title: longDate(civil(d.date), dateFormat),
    total: d.total,
    byProject: d.byProject,
    current: i === p.days.length - 1,
  }));
  const weekCols: Column[] = p.weeks.map((w, i) => ({
    key: w.start,
    label: i === p.weeks.length - 1 ? 'This week' : short(w.start),
    title: `Week of ${short(w.start)}`,
    total: w.total,
    byProject: w.byProject,
    current: i === p.weeks.length - 1,
  }));
  const tabs: { id: Tab; label: string }[] = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This week' },
    ...(p.karma ? [{ id: 'karma' as const, label: 'Karma' }] : []),
  ];

  return (
    <div className="prod-panel">
      <div className="segmented prod-tabs" role="tablist" aria-label="Productivity">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {p.vacation && (
        <p className="prod-note">
          <Icon name="sun" size={15} /> You’re on vacation: goals are paused.
        </p>
      )}

      {tab === 'today' && (
        <>
          <Headline
            value={p.today.count}
            goal={p.today.goal}
            unit="today"
            note={
              p.vacation
                ? null
                : p.today.dayOff
                  ? 'Day off. Anything you finish is a bonus.'
                  : p.today.goal === 0
                    ? 'No daily goal set.'
                    : p.today.reached
                      ? 'Daily goal reached.'
                      : `${plural(p.today.goal - p.today.count, 'more task')} to reach your goal.`
            }
          />
          <StackedBars
            columns={dayCols}
            series={pickSeries(dayCols, project)}
            goal={p.today.goal || undefined}
            label="Tasks completed each of the last 7 days, by project"
          />
        </>
      )}

      {tab === 'week' && (
        <>
          <Headline
            value={p.week.count}
            goal={p.week.goal}
            unit="this week"
            note={
              p.vacation
                ? null
                : p.week.goal === 0
                  ? 'No weekly goal set.'
                  : p.week.reached
                    ? 'Weekly goal reached.'
                    : `${plural(p.week.goal - p.week.count, 'more task')} to reach your goal.`
            }
          />
          <StackedBars
            columns={weekCols}
            series={pickSeries(weekCols, project)}
            goal={p.week.goal || undefined}
            label="Tasks completed each of the last 4 weeks, by project"
          />
        </>
      )}

      {tab === 'karma' && p.karma && <Karma k={p.karma} dateFormat={dateFormat} />}

      <div className="prod-foot">
        <button
          type="button"
          className="link"
          onClick={() => {
            close();
            navigate({ name: 'completed' });
          }}
        >
          {plural(p.totalCompleted, 'task')} completed in all
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            close();
            navigate(tab === 'karma' ? { name: 'karma' } : { name: 'stats' });
          }}
        >
          {tab === 'karma' ? 'Karma details' : 'Stats & reports'}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            close();
            openSettings('productivity');
          }}
        >
          Goals & settings
        </button>
      </div>
    </div>
  );
}

function Headline({
  value,
  goal,
  unit,
  note,
}: {
  value: number;
  goal: number;
  unit: string;
  note: string | null;
}) {
  return (
    <div className="prod-head">
      <Ring value={value} goal={goal} size={56} stroke={6} />
      <div>
        <p className="prod-big">
          {value}
          {goal > 0 && <span className="prod-of"> / {goal}</span>}
          <span className="prod-unit"> {unit}</span>
        </p>
        {note && <p className="prod-note">{note}</p>}
      </div>
    </div>
  );
}

function Karma({
  k,
  dateFormat,
}: {
  k: NonNullable<Productivity['karma']>;
  dateFormat: 'MDY' | 'DMY' | 'YMD';
}) {
  const next = k.level.next;
  const frac = next ? (k.points - k.level.min) / (next.min - k.level.min) : 1;
  const month = k.trend.reduce((n, t) => n + t.change, 0);
  return (
    <>
      <div className="prod-head">
        <div>
          <p className="prod-big">
            {k.points.toLocaleString()}
            <span className="prod-unit"> karma</span>
          </p>
          <p className="prod-note">
            {k.level.name}
            {next ? ` · ${(next.min - k.points).toLocaleString()} to ${next.name}` : ' · the top level'}
          </p>
        </div>
      </div>
      <div
        className="karma-bar"
        role="progressbar"
        aria-valuenow={Math.round(frac * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Progress to ${next?.name ?? 'the top'}`}
      >
        <span style={{ width: `${Math.round(frac * 100)}%` }} />
      </div>
      <p className="prod-sub">
        Last 30 days: {month >= 0 ? '+' : ''}
        {month}
      </p>
      <KarmaLine
        points={k.trend}
        label="Karma over the last 30 days"
        title={(d) => longDate(civil(d), dateFormat)}
      />
      <details className="karma-rules">
        <summary>How karma works</summary>
        <ul>
          <li>+2 for each task you complete, +1 more when it’s done by its date</li>
          <li>+1 for each task you add (up to 10 a day)</li>
          <li>+5 for reaching your daily goal on a working day, +20 for your weekly goal</li>
          <li>−2 for each task left 5 days past its date (paused on vacation)</li>
          {k.carriedOver && (
            <li>
              Includes {k.carriedOver.points.toLocaleString()} carried over from{' '}
              {sourceName(k.carriedOver.source)} on {longDate(civil(k.carriedOver.date), dateFormat)}; only
              what happened after that is added
            </li>
          )}
        </ul>
      </details>
    </>
  );
}

/** Confetti and a toast when a goal is reached (Settings › Productivity can turn it off). */
export function CelebrationHost() {
  const [burst, setBurst] = useState(0);
  useEffect(
    () =>
      onCelebrate((kind) => {
        setBurst((b) => b + 1);
        showToast({
          message: kind === 'daily' ? 'Daily goal reached. Nice work!' : 'Weekly goal reached. Nice work!',
        });
      }),
    [],
  );
  useEffect(() => {
    if (!burst) return;
    const t = setTimeout(() => setBurst(0), 1800);
    return () => clearTimeout(t);
  }, [burst]);
  if (!burst || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  return (
    <div className="confetti" aria-hidden="true" key={burst}>
      {Array.from({ length: 28 }, (_, i) => (
        <span
          key={i}
          style={{
            left: `${(i * 37) % 100}%`,
            animationDelay: `${(i % 7) * 60}ms`,
            background: `var(--confetti-${i % 4})`,
            transform: `rotate(${(i * 47) % 360}deg)`,
          }}
        />
      ))}
    </div>
  );
}
