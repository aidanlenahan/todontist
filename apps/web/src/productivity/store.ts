/**
 * Productivity numbers from the server (completion history lives there). Refreshed after every
 * sync that leaves nothing pending, and when the day changes. Fires the goal celebration once per
 * day / week when a goal is newly reached.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiFetch } from '../api.js';
import { client } from '../data.js';
import { shouldCelebrate } from './celebrate.js';

export interface DayStat {
  date: string;
  total: number;
  byProject: Record<string, number>;
}

export interface Productivity {
  today: { date: string; count: number; goal: number; dayOff: boolean; reached: boolean };
  week: { start: string; count: number; goal: number; reached: boolean };
  vacation: boolean;
  days: DayStat[];
  weeks: (DayStat & { start: string })[];
  totalCompleted: number;
  karma: {
    points: number;
    level: { name: string; min: number; next: { name: string; min: number } | null };
    trend: { date: string; points: number; change: number }[];
    /** Karma brought over from another app: the starting balance on that day. */
    carriedOver?: { source: string; points: number; date: string } | null;
  } | null;
  /** Snapshots of stats from apps you moved from. */
  imported?: ImportedStats[];
}

export interface ImportedStats {
  source: string;
  takenAt: string;
  karma?: number;
  karmaHistory?: { date: string; points: number }[];
  completedCount?: number;
  dailyGoal?: number;
  weeklyGoal?: number;
  days?: { date: string; total: number }[];
  weeks?: { from: string; to: string; total: number }[];
}

/** "todoist" → "Todoist" (snapshot sources are lower-case ids). */
export const sourceName = (s: string) =>
  s === 'todoist' ? 'Todoist' : s.charAt(0).toUpperCase() + s.slice(1);

let current: Productivity | null = null;
const listeners = new Set<() => void>();
let inflight = false;
let again = false;
const celebrateListeners = new Set<(kind: 'daily' | 'weekly') => void>();

async function refresh(): Promise<void> {
  if (inflight) {
    again = true;
    return;
  }
  inflight = true;
  try {
    const next = await apiFetch<Productivity>('/productivity');
    const prev = current;
    current = next;
    listeners.forEach((l) => l());
    maybeCelebrate(prev, next);
  } catch {
    // offline: keep the last numbers
  } finally {
    inflight = false;
    if (again) {
      again = false;
      void refresh();
    }
  }
}

const CELEBRATED = 'todontist:celebrated';
function celebrated(): { daily?: string; weekly?: string } {
  try {
    return JSON.parse(localStorage.getItem(CELEBRATED) ?? '{}') as { daily?: string; weekly?: string };
  } catch {
    return {};
  }
}

function maybeCelebrate(prev: Productivity | null, next: Productivity): void {
  const settings = client.getSnapshot().state.settings;
  if (!settings.goalCelebrations) return;
  const done = celebrated();
  for (const kind of shouldCelebrate(prev, next, done)) {
    if (kind === 'daily') done.daily = next.today.date;
    else done.weekly = next.week.start;
    celebrateListeners.forEach((l) => l(kind));
  }
  try {
    localStorage.setItem(CELEBRATED, JSON.stringify(done));
  } catch {
    // ignore
  }
}

export function onCelebrate(fn: (kind: 'daily' | 'weekly') => void): () => void {
  celebrateListeners.add(fn);
  return () => celebrateListeners.delete(fn);
}

let started = false;
/** Starts refreshing (once): after syncs that leave nothing pending, and every few minutes. */
export function startProductivity(): void {
  if (started) return;
  started = true;
  let lastSync: string | null = null;
  client.subscribe(() => {
    const s = client.getSnapshot();
    if (s.pendingCount === 0 && s.lastSyncAt && s.lastSyncAt !== lastSync) {
      lastSync = s.lastSyncAt;
      void refresh();
    }
  });
  setInterval(() => void refresh(), 5 * 60_000);
  void refresh();
}

export function useProductivity(): Productivity | null {
  useEffect(startProductivity, []);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}
