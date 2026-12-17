/**
 * Profile, Stats & reports, and Karma: three pages under /app/profile that share a tab bar. The
 * numbers come from the server (/me, /productivity, /reports, /karma); nothing here is a streak.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from '../api.js';
import { useData } from '../data.js';
import { colorHex, longDate, monthShort, plural, WEEKDAYS_SHORT } from '../format.js';
import { Link, navigate, type Route } from '../router.js';
import { openSettings } from '../settings/Settings.js';
import { Bars, KarmaLine, type Bar } from '../productivity/charts.js';
import { sourceName, useProductivity } from '../productivity/store.js';
import { ViewHeader, useTitle } from '../views/common.js';

// ── shared bits ─────────────────────────────────────────────────────────────

const civil = (day: string) => ({ y: +day.slice(0, 4), m: +day.slice(5, 7), d: +day.slice(8, 10) });
const short = (day: string) => `${monthShort(+day.slice(5, 7))} ${+day.slice(8, 10)}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
/** Today in the person's time zone. */
function useToday(): string {
  const { state } = useData();
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: state.settings.timezone }).format(new Date());
  } catch {
    return iso(new Date());
  }
}

function useApi<T>(path: string | null, deps: unknown[] = []): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setError(null);
    apiFetch<T>(path)
      .then((d) => live && setData(d))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  return { data, error };
}

const TABS: { route: Route; label: string }[] = [
  { route: { name: 'profile' }, label: 'Profile' },
  { route: { name: 'stats' }, label: 'Stats & reports' },
  { route: { name: 'karma' }, label: 'Karma' },
];

function Tabs({ current }: { current: Route['name'] }) {
  return (
    <nav className="segmented profile-tabs" aria-label="Profile pages">
      {TABS.map((t) => (
        <Link
          key={t.route.name}
          to={t.route}
          className={current === t.route.name ? 'on' : ''}
          aria-current={current === t.route.name ? 'page' : undefined}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

function Tile({ value, label, sub }: { value: ReactNode; label: string; sub?: ReactNode }) {
  return (
    <div className="stat-tile">
      <p className="stat-value">{value}</p>
      <p className="stat-label">{label}</p>
      {sub && <p className="stat-sub">{sub}</p>}
    </div>
  );
}

/** Horizontal bars as a list: name, bar, number. Bars use the entity's own color when it has one. */
function BarList({
  rows,
  label,
}: {
  rows: { key: string; name: ReactNode; value: number; color?: string }[];
  label: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="muted small">Nothing in this range.</p>;
  return (
    <ul className="bar-list" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <span className="bar-name">{r.name}</span>
          <span className="bar-track" aria-hidden="true">
            {r.value > 0 && (
              <span style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? 'var(--accent)' }} />
            )}
          </span>
          <span className="bar-num">{r.value.toLocaleString()}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Profile ─────────────────────────────────────────────────────────────────

interface Me {
  identity: { kind: string; email?: string };
}

export function ProfileView() {
  const { state } = useData();
  const p = useProductivity();
  const { data: me } = useApi<Me>('/me');
  useTitle('Profile');
  const fmt = state.settings.dateFormat;
  const email = me?.identity.email;
  const projects = Object.values(state.projects).filter(
    (x) => !x.isInbox && !x.isArchived && !x.deletedAt,
  ).length;
  const open = Object.values(state.tasks).filter((t) => !t.checked && !t.deletedAt).length;
  const labels = Object.keys(state.labels ?? {}).length;
  const snap = p?.imported?.find((x) => typeof x.karma === 'number' || x.completedCount);
  return (
    <>
      <ViewHeader title="Profile" />
      <div className="view-body profile-page">
        <Tabs current="profile" />
        <section className="profile-card">
          <span className="avatar" aria-hidden="true">
            {(email ?? '?').charAt(0).toUpperCase()}
          </span>
          <div>
            <h2>{email ?? 'Signed in'}</h2>
            <p className="muted">Signed in through Cloudflare Access · time zone {state.settings.timezone}</p>
          </div>
        </section>

        <div className="stat-grid">
          <Tile value={(p?.totalCompleted ?? 0).toLocaleString()} label="tasks completed" />
          <Tile value={open.toLocaleString()} label="open tasks" />
          <Tile value={projects.toLocaleString()} label="projects" sub={plural(labels, 'label')} />
          {p?.karma && (
            <Tile
              value={p.karma.points.toLocaleString()}
              label="karma"
              sub={<Link to={{ name: 'karma' }}>{p.karma.level.name}</Link>}
            />
          )}
        </div>

        <section className="profile-section">
          <h2>Goals</h2>
          {p ? (
            <ul className="plain-list">
              <li>
                Daily goal: <strong>{plural(p.today.goal, 'task')}</strong> · {p.today.count} done today
                {p.today.reached ? ' ✓' : ''}
              </li>
              <li>
                Weekly goal: <strong>{plural(p.week.goal, 'task')}</strong> · {p.week.count} done this week
                {p.week.reached ? ' ✓' : ''}
              </li>
              {p.vacation && <li>Vacation mode is on: karma and goals are paused.</li>}
            </ul>
          ) : (
            <p className="muted">Loading…</p>
          )}
          <button type="button" className="btn small" onClick={() => openSettings('productivity')}>
            Change goals
          </button>
        </section>

        {snap && (
          <section className="profile-section">
            <h2>Brought over from {sourceName(snap.source)}</h2>
            <p className="muted">
              A one-off snapshot taken {longDate(civil(snap.takenAt.slice(0, 10)), fmt)}.
            </p>
            <ul className="plain-list">
              {typeof snap.karma === 'number' && (
                <li>
                  Karma: <strong>{snap.karma.toLocaleString()}</strong> (your starting balance here)
                </li>
              )}
              {snap.completedCount !== undefined && (
                <li>
                  Tasks completed there: <strong>{snap.completedCount.toLocaleString()}</strong>
                </li>
              )}
              {snap.dailyGoal !== undefined && (
                <li>
                  Goals there: {snap.dailyGoal} a day, {snap.weeklyGoal} a week
                </li>
              )}
            </ul>
          </section>
        )}

        <section className="profile-links">
          <Link to={{ name: 'stats' }} className="btn">
            Stats & reports
          </Link>
          <Link to={{ name: 'completed' }} className="btn">
            Completed tasks
          </Link>
          <Link to={{ name: 'activity' }} className="btn">
            Activity log
          </Link>
        </section>
      </div>
    </>
  );
}

// ── Stats & reports ─────────────────────────────────────────────────────────

interface Report {
  from: string;
  to: string;
  completed: number;
  added: number;
  activeDays: number;
  bestDay: { date: string; total: number } | null;
  onTime: { withDate: number; byDate: number };
  perDay: { date: string; completed: number; added: number }[];
  byProject: { projectId: string; total: number }[];
  byLabel: { label: string; total: number }[];
  byPriority: Record<'1' | '2' | '3' | '4', number>;
  byWeekday: number[];
  byHour: number[];
}

const PRESETS = [
  { id: '7', label: '7 days', days: 7 },
  { id: '30', label: '30 days', days: 30 },
  { id: '90', label: '90 days', days: 90 },
  { id: '365', label: '12 months', days: 365 },
  { id: 'custom', label: 'Custom', days: 0 },
] as const;

/** Per-day rows grouped into days, weeks or months so a chart never has more than ~60 bars. */
function bucket(perDay: Report['perDay']): { key: string; label: string; title: string; value: number }[] {
  const n = perDay.length;
  if (n <= 62) {
    const every = n <= 14 ? 1 : Math.ceil(n / 7);
    return perDay.map((d, i) => ({
      key: d.date,
      label:
        i % every === 0
          ? n <= 7
            ? WEEKDAYS_SHORT[(new Date(`${d.date}T12:00:00Z`).getUTCDay() + 6) % 7]!
            : short(d.date)
          : '',
      title: short(d.date),
      value: d.completed,
    }));
  }
  const byMonth = n > 400;
  const groups = new Map<string, { from: string; to: string; value: number }>();
  for (const d of perDay) {
    const k = byMonth
      ? d.date.slice(0, 7)
      : addDays(d.date, -((new Date(`${d.date}T12:00:00Z`).getUTCDay() + 6) % 7));
    const g = groups.get(k) ?? { from: d.date, to: d.date, value: 0 };
    g.to = d.date;
    g.value += d.completed;
    groups.set(k, g);
  }
  const list = [...groups.entries()];
  const every = Math.ceil(list.length / 8);
  return list.map(([k, g], i) => ({
    key: k,
    label: i % every === 0 ? (byMonth ? monthShort(+k.slice(5, 7)) : short(g.from)) : '',
    title: byMonth ? `${monthShort(+k.slice(5, 7))} ${k.slice(0, 4)}` : `Week of ${short(g.from)}`,
    value: g.value,
  }));
}

function csv(r: Report): string {
  const rows = [['date', 'completed', 'added'], ...r.perDay.map((d) => [d.date, d.completed, d.added])];
  return rows.map((x) => x.join(',')).join('\n') + '\n';
}

export function StatsView() {
  const { state } = useData();
  const today = useToday();
  const [preset, setPreset] = useState<(typeof PRESETS)[number]['id']>('30');
  const [custom, setCustom] = useState({ from: addDays(today, -29), to: today });
  useTitle('Stats & reports');
  const range = useMemo(() => {
    const p = PRESETS.find((x) => x.id === preset)!;
    return p.days ? { from: addDays(today, -(p.days - 1)), to: today } : custom;
  }, [preset, custom, today]);
  const valid = range.from && range.to && range.from <= range.to;
  const { data: r, error } = useApi<Report>(valid ? `/reports?from=${range.from}&to=${range.to}` : null);
  const fmt = state.settings.dateFormat;
  const project = (id: string) => state.projects[id];
  const onTimePct = r && r.onTime.withDate ? Math.round((r.onTime.byDate / r.onTime.withDate) * 100) : null;
  const days = r ? r.perDay.length : 0;

  const download = () => {
    if (!r) return;
    const url = URL.createObjectURL(new Blob([csv(r)], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: `todontist-${r.from}-to-${r.to}.csv`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <ViewHeader
        title="Stats & reports"
        actions={
          <button type="button" className="btn small" onClick={download} disabled={!r}>
            Export CSV
          </button>
        }
      />
      <div className="view-body profile-page">
        <Tabs current="stats" />
        <div className="report-range">
          <div className="segmented" role="radiogroup" aria-label="Range">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={preset === p.id}
                className={preset === p.id ? 'on' : ''}
                onClick={() => setPreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <span className="range-pick">
              <input
                type="date"
                aria-label="From date"
                value={custom.from}
                max={custom.to}
                onChange={(e) => setCustom({ ...custom, from: e.target.value })}
              />
              <span aria-hidden="true">–</span>
              <input
                type="date"
                aria-label="To date"
                value={custom.to}
                min={custom.from}
                onChange={(e) => setCustom({ ...custom, to: e.target.value })}
              />
            </span>
          )}
        </div>
        {error && <p className="banner">{error}</p>}
        {!r ? (
          !error && <p className="muted">Loading…</p>
        ) : (
          <>
            <div className="stat-grid">
              <Tile
                value={r.completed.toLocaleString()}
                label="completed"
                sub={`${(r.completed / Math.max(1, days)).toFixed(1)} a day`}
              />
              <Tile value={r.added.toLocaleString()} label="added" />
              <Tile value={`${r.activeDays}/${days}`} label="active days" />
              <Tile
                value={onTimePct === null ? '–' : `${onTimePct}%`}
                label="done by their date"
                sub={
                  r.onTime.withDate
                    ? `${r.onTime.byDate} of ${r.onTime.withDate} with a date`
                    : 'no dated tasks'
                }
              />
              <Tile
                value={r.bestDay ? r.bestDay.total : '–'}
                label="best day"
                sub={r.bestDay ? longDate(civil(r.bestDay.date), fmt) : undefined}
              />
            </div>

            <section className="profile-section">
              <h2>Completed</h2>
              <Bars
                bars={bucket(r.perDay) as Bar[]}
                label="Tasks completed over the range"
                width={720}
                height={200}
                unit={(n) => plural(n, 'task')}
              />
            </section>

            <div className="report-grid">
              <section className="profile-section">
                <h2>By project</h2>
                <BarList
                  label="Completed by project"
                  rows={r.byProject.slice(0, 12).map((x) => {
                    const p = project(x.projectId);
                    return {
                      key: x.projectId,
                      name: p ? (p.isInbox ? 'Inbox' : p.name) : 'Deleted project',
                      value: x.total,
                      color: p ? colorHex(p.color) : 'var(--chart-other)',
                    };
                  })}
                />
              </section>
              <section className="profile-section">
                <h2>By label</h2>
                <BarList
                  label="Completed by label"
                  rows={r.byLabel.slice(0, 12).map((x) => ({
                    key: x.label,
                    name: `@${x.label}`,
                    value: x.total,
                    color: colorHex(Object.values(state.labels ?? {}).find((l) => l.name === x.label)?.color),
                  }))}
                />
              </section>
              <section className="profile-section">
                <h2>By priority</h2>
                <BarList
                  label="Completed by priority"
                  rows={(['1', '2', '3', '4'] as const).map((k) => ({
                    key: k,
                    name: `Priority ${k}`,
                    value: r.byPriority[k],
                    color: `var(--p${k})`,
                  }))}
                />
              </section>
              <section className="profile-section">
                <h2>By weekday</h2>
                <Bars
                  label="Completed by weekday"
                  width={340}
                  height={150}
                  unit={(n) => plural(n, 'task')}
                  bars={r.byWeekday.map((v, i) => ({
                    key: String(i),
                    label: WEEKDAYS_SHORT[i]!,
                    title: WEEKDAYS_SHORT[i]!,
                    value: v,
                  }))}
                />
              </section>
            </div>

            <section className="profile-section">
              <h2>By time of day</h2>
              <Bars
                label="Completed by hour of the day"
                width={720}
                height={160}
                unit={(n) => plural(n, 'task')}
                bars={r.byHour.map((v, h) => ({
                  key: String(h),
                  label: h % 3 === 0 ? String(h).padStart(2, '0') : '',
                  title: `${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59`,
                  value: v,
                }))}
              />
            </section>
          </>
        )}
      </div>
    </>
  );
}

// ── Karma ───────────────────────────────────────────────────────────────────

type Reason = 'completed' | 'onTime' | 'added' | 'dailyGoal' | 'weeklyGoal' | 'overdue';
interface KarmaDetail {
  points: number;
  level: { name: string; min: number; next: { name: string; min: number } | null };
  levels: { name: string; min: number }[];
  rules: {
    complete: number;
    onTime: number;
    add: number;
    addCapPerDay: number;
    dailyGoal: number;
    weeklyGoal: number;
    overdue: number;
    overdueDays: number;
  };
  carriedOver: { source: string; points: number; date: string } | null;
  series: { date: string; points: number }[];
  totals: { allTime: Record<Reason, number>; last30: Record<Reason, number> };
  recent: { date: string; change: number; byReason: Partial<Record<Reason, number>> }[];
}

const REASONS: { id: Reason; label: string }[] = [
  { id: 'completed', label: 'Completing tasks' },
  { id: 'onTime', label: 'Done by their date' },
  { id: 'added', label: 'Adding tasks' },
  { id: 'dailyGoal', label: 'Daily goals reached' },
  { id: 'weeklyGoal', label: 'Weekly goals reached' },
  { id: 'overdue', label: 'Left 5+ days overdue' },
];
const signed = (n: number) => (n > 0 ? `+${n.toLocaleString()}` : n.toLocaleString());

const SPANS = [
  { id: '30', label: '30 days', days: 30 },
  { id: '90', label: '90 days', days: 90 },
  { id: '365', label: '1 year', days: 365 },
  { id: 'all', label: 'All', days: 0 },
] as const;

export function KarmaView() {
  const { state } = useData();
  const p = useProductivity();
  const [span, setSpan] = useState<(typeof SPANS)[number]['id']>('90');
  const [missing, setMissing] = useState(false);
  const [k, setK] = useState<KarmaDetail | null>(null);
  useTitle('Karma');
  const fmt = state.settings.dateFormat;
  // Refetch when the productivity numbers change (a task was completed or added).
  const stamp = p ? `${p.karma?.points}-${p.today.count}` : '';
  useEffect(() => {
    let live = true;
    apiFetch<KarmaDetail>('/karma')
      .then((d) => live && (setK(d), setMissing(false)))
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [stamp]);

  const points = useMemo(() => {
    if (!k) return [];
    const s = SPANS.find((x) => x.id === span)!;
    const list = s.days ? k.series.slice(-s.days) : k.series;
    return list.map((x, i) => ({ ...x, change: i ? x.points - list[i - 1]!.points : 0 }));
  }, [k, span]);

  if (missing && !k)
    return (
      <>
        <ViewHeader title="Karma" />
        <div className="view-body profile-page">
          <Tabs current="karma" />
          <p className="muted">Karma is turned off.</p>
          <button type="button" className="btn small" onClick={() => openSettings('productivity')}>
            Productivity settings
          </button>
        </div>
      </>
    );

  const next = k?.level.next;
  const frac = k && next ? (k.points - k.level.min) / (next.min - k.level.min) : 1;
  return (
    <>
      <ViewHeader title="Karma" />
      <div className="view-body profile-page">
        <Tabs current="karma" />
        {!k ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            <section className="karma-hero">
              <p className="prod-big">
                {k.points.toLocaleString()}
                <span className="prod-unit"> karma</span>
              </p>
              <p className="prod-note">
                {k.level.name}
                {next ? ` · ${(next.min - k.points).toLocaleString()} to ${next.name}` : ' · the top level'}
              </p>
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
            </section>

            <section className="profile-section">
              <div className="section-row">
                <h2>History</h2>
                <div className="segmented" role="radiogroup" aria-label="History span">
                  {SPANS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="radio"
                      aria-checked={span === s.id}
                      className={span === s.id ? 'on' : ''}
                      onClick={() => setSpan(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
              {points.length > 1 ? (
                <KarmaLine
                  points={points}
                  label="Karma over time"
                  width={720}
                  height={180}
                  title={(d) => longDate(civil(d), fmt)}
                />
              ) : (
                <p className="muted small">Not enough history yet.</p>
              )}
            </section>

            <div className="report-grid">
              <section className="profile-section">
                <h2>Where it came from</h2>
                <table className="karma-table">
                  <thead>
                    <tr>
                      <th scope="col">Reason</th>
                      <th scope="col">Last 30 days</th>
                      <th scope="col">{k.carriedOver ? 'Since carry-over' : 'All time'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {REASONS.map((r) => (
                      <tr key={r.id}>
                        <th scope="row">{r.label}</th>
                        <td>{signed(k.totals.last30[r.id])}</td>
                        <td>{signed(k.totals.allTime[r.id])}</td>
                      </tr>
                    ))}
                    {k.carriedOver && (
                      <tr>
                        <th scope="row">Carried over from {sourceName(k.carriedOver.source)}</th>
                        <td>–</td>
                        <td>{signed(k.carriedOver.points)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </section>

              <section className="profile-section">
                <h2>Levels</h2>
                <ol className="karma-ladder">
                  {k.levels.map((l) => {
                    const reached = k.points >= l.min;
                    const current = l.name === k.level.name;
                    return (
                      <li key={l.name} className={`${reached ? 'reached' : ''} ${current ? 'current' : ''}`}>
                        <span className="ladder-mark" aria-hidden="true">
                          {reached ? '✓' : ''}
                        </span>
                        <span className="ladder-name">
                          {l.name}
                          {current && <span className="sr-only"> (your level)</span>}
                        </span>
                        <span className="ladder-min">{l.min.toLocaleString()}</span>
                      </li>
                    );
                  })}
                </ol>
              </section>
            </div>

            <section className="profile-section">
              <h2>Recent days</h2>
              {k.recent.length === 0 ? (
                <p className="muted small">No karma changes in the last 60 days.</p>
              ) : (
                <ul className="karma-recent">
                  {k.recent.slice(0, 30).map((d) => (
                    <li key={d.date}>
                      <span className="recent-date">{longDate(civil(d.date), fmt)}</span>
                      <span className={`recent-change ${d.change < 0 ? 'neg' : ''}`}>{signed(d.change)}</span>
                      <span className="recent-why">
                        {REASONS.filter((r) => d.byReason[r.id])
                          .map((r) => `${r.label.toLowerCase()} ${signed(d.byReason[r.id]!)}`)
                          .join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="profile-section">
              <h2>How karma works</h2>
              <ul className="plain-list">
                <li>
                  +{k.rules.complete} for each task you complete, +{k.rules.onTime} more when it’s done by its
                  date
                </li>
                <li>
                  +{k.rules.add} for each task you add (up to {k.rules.addCapPerDay} a day)
                </li>
                <li>
                  +{k.rules.dailyGoal} for reaching your daily goal on a working day, +{k.rules.weeklyGoal}{' '}
                  for your weekly goal
                </li>
                <li>
                  −{Math.abs(k.rules.overdue)} for each task left {k.rules.overdueDays} days past its date
                  (paused on vacation)
                </li>
                <li>Karma never goes below 0. Goal karma follows your current goals.</li>
                {k.carriedOver && (
                  <li>
                    Includes {k.carriedOver.points.toLocaleString()} carried over from{' '}
                    {sourceName(k.carriedOver.source)} on {longDate(civil(k.carriedOver.date), fmt)}; only
                    what happened after that is added
                  </li>
                )}
              </ul>
              <button type="button" className="btn small" onClick={() => navigate({ name: 'stats' })}>
                See stats & reports
              </button>
            </section>
          </>
        )}
      </div>
    </>
  );
}
