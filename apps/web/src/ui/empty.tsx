/** Empty states with small original illustrations (inline SVG, theme-aware through CSS variables). */
import type { ReactNode } from 'react';

type Art = 'today' | 'inbox' | 'upcoming' | 'project' | 'search' | 'done' | 'label';

const A = 'var(--accent)';
const S = 'var(--accent-soft)';
const L = 'var(--line-strong)';
const B = 'var(--surface)';

function Art({ kind }: { kind: Art }) {
  switch (kind) {
    case 'today':
      return (
        <>
          <circle cx="100" cy="62" r="26" fill={S} />
          <circle cx="100" cy="62" r="16" fill={A} opacity=".85" />
          <path d="M30 112c30-22 60-22 90-6s40 10 50 4" stroke={L} strokeWidth="3" fill="none" />
          <path d="M92 62l6 6 12-13" stroke={B} strokeWidth="4" fill="none" strokeLinecap="round" />
        </>
      );
    case 'inbox':
      return (
        <>
          <rect x="45" y="58" width="110" height="56" rx="10" fill={S} />
          <path d="M45 84h30l8 12h34l8-12h30" stroke={A} strokeWidth="3" fill="none" strokeLinejoin="round" />
          <path d="M84 30l40 10-30 8-4 14-6-24z" fill={A} opacity=".9" />
        </>
      );
    case 'upcoming':
      return (
        <>
          <rect x="52" y="40" width="96" height="76" rx="10" fill={S} />
          <path d="M52 60h96" stroke={A} strokeWidth="3" />
          <path d="M76 32v16M124 32v16" stroke={A} strokeWidth="4" strokeLinecap="round" />
          <path
            d="M100 104c0-16 10-26 22-28-2 14-10 24-22 28zM100 104c0-12-8-20-18-21 1 10 8 18 18 21z"
            fill={A}
          />
        </>
      );
    case 'project':
      return (
        <>
          <ellipse cx="100" cy="112" rx="46" ry="8" fill={S} />
          <path d="M100 112V70" stroke={A} strokeWidth="3" />
          <path
            d="M100 80c-18 0-28-10-30-26 18 0 28 10 30 26zM100 72c4-18 16-28 34-28-2 18-14 28-34 28z"
            fill={A}
          />
        </>
      );
    case 'search':
      return (
        <>
          <circle cx="92" cy="70" r="30" fill={S} />
          <circle cx="92" cy="70" r="30" stroke={A} strokeWidth="4" fill="none" />
          <path d="M114 92l22 22" stroke={A} strokeWidth="7" strokeLinecap="round" />
        </>
      );
    case 'label':
      return (
        <>
          <path d="M60 50h50l30 30-30 30H60z" fill={S} />
          <circle cx="78" cy="80" r="7" fill={A} />
        </>
      );
    case 'done':
      return (
        <>
          <circle cx="100" cy="72" r="38" fill={S} />
          <path d="M82 72l13 13 24-26" stroke={A} strokeWidth="6" fill="none" strokeLinecap="round" />
        </>
      );
  }
}

export function EmptyState({ art, title, children }: { art: Art; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="200" height="130" viewBox="0 0 200 130" aria-hidden="true">
        <Art kind={art} />
      </svg>
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}
