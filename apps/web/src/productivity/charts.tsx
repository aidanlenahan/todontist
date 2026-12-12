/**
 * Small SVG charts for the productivity panel: stacked bars by project and a karma line, plus the
 * progress ring. Bars take each project's own color (the person chose it); beyond the five busiest
 * projects the rest fold into a grey "Other". Every chart has a hover tooltip and a hidden table.
 */
import { useState, type ReactNode } from 'react';

export interface Series {
  id: string;
  name: string;
  color: string;
}

export interface Column {
  key: string;
  label: string;
  /** Tooltip heading. */
  title: string;
  total: number;
  byProject: Record<string, number>;
  current?: boolean;
}

export const OTHER = '__other';
const MAX_SERIES = 5;

/** The busiest projects (fixed by total, so a project keeps its place), the rest as "Other". */
export function pickSeries(
  columns: Column[],
  project: (id: string) => { name: string; color: string } | null,
): Series[] {
  const totals = new Map<string, number>();
  for (const c of columns)
    for (const [p, n] of Object.entries(c.byProject)) totals.set(p, (totals.get(p) ?? 0) + n);
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const named = ranked.filter(([id]) => project(id)).slice(0, MAX_SERIES);
  const out: Series[] = named.map(([id]) => ({ id, ...project(id)! }));
  if (ranked.length > out.length) out.push({ id: OTHER, name: 'Other', color: 'var(--chart-other)' });
  return out;
}

/** byProject with everything outside `series` added up under OTHER. */
function fold(byProject: Record<string, number>, series: Series[]): Record<string, number> {
  const known = new Set(series.map((s) => s.id));
  const out: Record<string, number> = {};
  for (const [p, n] of Object.entries(byProject)) {
    const k = known.has(p) ? p : OTHER;
    out[k] = (out[k] ?? 0) + n;
  }
  return out;
}

/** A rect with only its top corners rounded (the data end; the baseline end stays square). */
function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

const W = 300;
const H = 120;
const PAD = { top: 10, right: 6, bottom: 20, left: 6 };

export function StackedBars({
  columns,
  series,
  goal,
  label,
}: {
  columns: Column[];
  series: Series[];
  /** Dashed reference line (the daily or weekly goal). */
  goal?: number;
  label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, goal ?? 0, ...columns.map((c) => c.total));
  const plotH = H - PAD.top - PAD.bottom;
  const slot = (W - PAD.left - PAD.right) / columns.length;
  const barW = Math.min(28, slot * 0.6);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const GAP = 2;

  const hovered = hover === null ? null : columns[hover]!;
  return (
    <div className="chart" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="chart-svg">
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="chart-axis" />
        {goal !== undefined && goal > 0 && (
          <g>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(goal)} y2={y(goal)} className="chart-goal" />
            <text x={W - PAD.right} y={y(goal) - 3} textAnchor="end" className="chart-note">
              goal {goal}
            </text>
          </g>
        )}
        {columns.map((c, i) => {
          const x = PAD.left + slot * i + (slot - barW) / 2;
          const parts = fold(c.byProject, series);
          const segs = series.filter((s) => parts[s.id]);
          let base = 0;
          return (
            <g key={c.key}>
              {segs.map((s, j) => {
                const v = parts[s.id]!;
                const top = y(base + v);
                const bottom = y(base);
                base += v;
                // 2px surface gap between stacked segments.
                const h = Math.max(1, bottom - top - (j > 0 ? GAP : 0));
                const isTop = j === segs.length - 1;
                return isTop ? (
                  <path key={s.id} d={topRounded(x, top, barW, h, 4)} fill={s.color} />
                ) : (
                  <rect key={s.id} x={x} y={top} width={barW} height={h} fill={s.color} />
                );
              })}
              {c.total === 0 && <rect x={x} y={y(0) - 2} width={barW} height={2} className="chart-zero" />}
              <text
                x={x + barW / 2}
                y={H - 6}
                textAnchor="middle"
                className={`chart-tick ${c.current ? 'current' : ''}`}
              >
                {c.label}
              </text>
              {/* Hit target: the whole column. */}
              <rect
                x={PAD.left + slot * i}
                y={0}
                width={slot}
                height={H}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${c.title}: ${c.total}`}
              />
            </g>
          );
        })}
      </svg>
      {hovered && (
        <Tooltip left={((PAD.left + slot * (hover! + 0.5)) / W) * 100}>
          <strong>{hovered.title}</strong>
          <span className="tip-total">{hovered.total} completed</span>
          {series
            .map((s) => [s, fold(hovered.byProject, series)[s.id] ?? 0] as const)
            .filter(([, n]) => n > 0)
            .map(([s, n]) => (
              <span key={s.id} className="tip-row">
                <span className="legend-swatch" style={{ background: s.color }} />
                {s.name}
                <span className="tip-num">{n}</span>
              </span>
            ))}
        </Tooltip>
      )}
      {series.length >= 2 && (
        <ul className="chart-legend">
          {series.map((s) => (
            <li key={s.id}>
              <span className="legend-swatch" style={{ background: s.color }} />
              {s.name}
            </li>
          ))}
        </ul>
      )}
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th>Period</th>
            <th>Completed</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((c) => (
            <tr key={c.key}>
              <td>{c.title}</td>
              <td>{c.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tooltip({ left, children }: { left: number; children: ReactNode }) {
  return (
    <div className="chart-tip" style={{ left: `${Math.min(80, Math.max(20, left))}%` }} role="status">
      {children}
    </div>
  );
}

export function KarmaLine({
  points,
  label,
  title,
  width = 300,
  height = 90,
}: {
  points: { date: string; points: number; change: number }[];
  label: string;
  title: (date: string) => string;
  /** Drawing size in SVG units (see Bars). */
  width?: number;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = width;
  const h = height;
  const pad = { top: 8, bottom: 8, x: 4 };
  const vals = points.map((p) => p.points);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const x = (i: number) => pad.x + (i / Math.max(1, points.length - 1)) * (W - pad.x * 2);
  const y = (v: number) => pad.top + (1 - (v - lo) / span) * (h - pad.top - pad.bottom);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.points).toFixed(1)}`).join('');
  const hp = hover === null ? null : points[hover]!;
  return (
    <div className="chart" onMouseLeave={() => setHover(null)}>
      <svg
        viewBox={`0 0 ${W} ${h}`}
        role="img"
        aria-label={label}
        className="chart-svg"
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const rel = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((rel - pad.x) / (W - pad.x * 2)) * (points.length - 1));
          setHover(Math.max(0, Math.min(points.length - 1, i)));
        }}
      >
        <line x1={0} x2={W} y1={h - pad.bottom} y2={h - pad.bottom} className="chart-axis" />
        <path d={d} className="chart-line" />
        {hp && (
          <>
            <line
              x1={x(hover!)}
              x2={x(hover!)}
              y1={pad.top}
              y2={h - pad.bottom}
              className="chart-crosshair"
            />
            <circle cx={x(hover!)} cy={y(hp.points)} r={4} className="chart-dot" />
          </>
        )}
        {!hp && points.length > 0 && (
          <circle cx={x(points.length - 1)} cy={y(points.at(-1)!.points)} r={4} className="chart-dot" />
        )}
      </svg>
      {hp && (
        <Tooltip left={(x(hover!) / W) * 100}>
          <strong>{title(hp.date)}</strong>
          <span className="tip-total">{hp.points} karma</span>
          <span className="tip-row">{hp.change > 0 ? `+${hp.change}` : hp.change} that day</span>
        </Tooltip>
      )}
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <td>{p.date}</td>
              <td>{p.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Today's (or this week's) progress: an accent arc over a faint track; a check once reached. */
export function Ring({
  value,
  goal,
  size = 22,
  stroke = 3,
  children,
}: {
  value: number;
  goal: number;
  size?: number;
  stroke?: number;
  children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const frac = goal > 0 ? Math.min(1, value / goal) : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="ring" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-track" strokeWidth={stroke} />
      {frac > 0 && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          className={`ring-fill ${frac >= 1 ? 'done' : ''}`}
          strokeWidth={stroke}
          strokeDasharray={`${c * frac} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
      {children}
    </svg>
  );
}

export interface Bar {
  key: string;
  /** Axis label; empty to skip (only some ticks are labelled on long ranges). */
  label: string;
  /** Tooltip heading. */
  title: string;
  value: number;
}

/** One series of bars in the accent color, with a hover tooltip and a hidden table. */
export function Bars({
  bars,
  label,
  unit,
  width = W,
  height = H,
}: {
  bars: Bar[];
  label: string;
  unit: (n: number) => string;
  /** Drawing size in SVG units; wider for full-page charts so text stays its normal size. */
  width?: number;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...bars.map((b) => b.value));
  const plotH = height - PAD.top - PAD.bottom;
  const slot = (width - PAD.left - PAD.right) / Math.max(1, bars.length);
  const barW = Math.max(1, Math.min(28, slot - 2));
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const hb = hover === null ? null : bars[hover]!;
  return (
    <div className="chart" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="chart-svg">
        <line x1={PAD.left} x2={width - PAD.right} y1={y(0)} y2={y(0)} className="chart-axis" />
        <text x={PAD.left} y={PAD.top - 2} className="chart-note">
          {max}
        </text>
        {bars.map((b, i) => {
          const x = PAD.left + slot * i + (slot - barW) / 2;
          const h = y(0) - y(b.value);
          return (
            <g key={b.key}>
              {b.value > 0 ? (
                <path
                  d={topRounded(x, y(b.value), barW, h, Math.min(4, barW / 2))}
                  className={`chart-bar ${hover === i ? 'on' : ''}`}
                />
              ) : (
                <rect x={x} y={y(0) - 2} width={barW} height={2} className="chart-zero" />
              )}
              {b.label && (
                <text x={x + barW / 2} y={height - 6} textAnchor="middle" className="chart-tick">
                  {b.label}
                </text>
              )}
              <rect
                x={PAD.left + slot * i}
                y={0}
                width={slot}
                height={height}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              />
            </g>
          );
        })}
      </svg>
      {hb && (
        <Tooltip left={((PAD.left + slot * (hover! + 0.5)) / width) * 100}>
          <strong>{hb.title}</strong>
          <span className="tip-total">{unit(hb.value)}</span>
        </Tooltip>
      )}
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {bars.map((b) => (
            <tr key={b.key}>
              <td>{b.title}</td>
              <td>{b.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
