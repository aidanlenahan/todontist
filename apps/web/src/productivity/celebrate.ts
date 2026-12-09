import type { Productivity } from './store.js';

/** Only for a goal reached while the app is open (not on first load), once per day / week. */
export function shouldCelebrate(
  prev: Productivity | null,
  next: Productivity,
  done: { daily?: string; weekly?: string },
): ('daily' | 'weekly')[] {
  if (!prev || next.vacation) return [];
  const out: ('daily' | 'weekly')[] = [];
  if (
    next.week.reached &&
    !prev.week.reached &&
    prev.week.start === next.week.start &&
    done.weekly !== next.week.start
  )
    out.push('weekly');
  else if (
    next.today.reached &&
    !prev.today.reached &&
    prev.today.date === next.today.date &&
    !next.today.dayOff &&
    done.daily !== next.today.date
  )
    out.push('daily');
  return out;
}
