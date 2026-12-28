/**
 * Theme = mode (auto/light/dark) + accent. Stored in settings.theme as "mode" or "mode:accent" so it
 * follows you across devices; mirrored in localStorage so the first paint already has the right colors.
 */
import { useEffect } from 'react';

export type ThemeMode = 'auto' | 'light' | 'dark';

export const ACCENTS = [
  { id: 'teal', name: 'Teal' },
  { id: 'blue', name: 'Blue' },
  { id: 'indigo', name: 'Indigo' },
  { id: 'violet', name: 'Violet' },
  { id: 'rose', name: 'Rose' },
  { id: 'amber', name: 'Amber' },
  { id: 'green', name: 'Green' },
  { id: 'graphite', name: 'Graphite' },
] as const;

export type Accent = (typeof ACCENTS)[number]['id'];

export interface Theme {
  mode: ThemeMode;
  accent: Accent;
}

const STORAGE_KEY = 'todontist.theme';

export function parseTheme(value: string | null | undefined): Theme {
  const [rawMode, rawAccent] = (value ?? '').split(':');
  const mode: ThemeMode = rawMode === 'light' || rawMode === 'dark' ? rawMode : 'auto';
  const accent = (ACCENTS.find((a) => a.id === rawAccent)?.id ?? 'teal') as Accent;
  return { mode, accent };
}

export const formatTheme = (t: Theme) => `${t.mode === 'auto' ? 'system' : t.mode}:${t.accent}`;

export function applyTheme(t: Theme): void {
  const root = document.documentElement;
  root.dataset.mode = t.mode;
  root.dataset.accent = t.accent;
  const dark = t.mode === 'dark' || (t.mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.style.colorScheme = dark ? 'dark' : 'light';
  const bar = getComputedStyle(root).getPropertyValue('--surface').trim();
  for (const m of document.querySelectorAll('meta[name="theme-color"]'))
    m.setAttribute('content', bar || '#ffffff');
  try {
    localStorage.setItem(STORAGE_KEY, formatTheme(t));
  } catch {
    // private mode: ignore
  }
}

/** Applies the cached theme before React renders (called from main.tsx). */
export function applyCachedTheme(): void {
  let cached: string | null = null;
  try {
    cached = localStorage.getItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  applyTheme(parseTheme(cached));
}

/** Keeps the document in step with the theme setting (and the OS scheme in auto mode). */
export function useThemeSetting(value: string): void {
  useEffect(() => {
    const t = parseTheme(value);
    applyTheme(t);
    if (t.mode !== 'auto') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme(t);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [value]);
}
