import { instantToLocal, isValidTimeZone, type CivilDate, type CivilTime } from './civil.js';

/** User settings and "now" that natural-language dates are interpreted against. */
export interface DateContext {
  now: Date | string | number;
  /** IANA zone; invalid zones fall back to UTC. */
  timezone: string;
  /** Decides D/M vs M/D for numeric dates like 3/4. */
  dateFormat?: 'MDY' | 'DMY' | 'YMD';
  /** ISO weekday "next week" lands on (default Monday). */
  nextWeekDay?: number;
  /** ISO weekday "this weekend" lands on (default Saturday). */
  weekendDay?: number;
  /** First day of the week (default Monday). */
  startDay?: number;
  /** ISO weekdays that are not workdays (default Sat, Sun). */
  daysOff?: number[];
}

export interface ResolvedContext {
  nowMs: number;
  timezone: string;
  today: CivilDate;
  nowTime: CivilTime;
  dateFormat: 'MDY' | 'DMY' | 'YMD';
  nextWeekDay: number;
  weekendDay: number;
  startDay: number;
  daysOff: number[];
}

export function resolveContext(ctx: DateContext): ResolvedContext {
  const nowMs = ctx.now instanceof Date ? ctx.now.getTime() : new Date(ctx.now).getTime();
  const timezone = isValidTimeZone(ctx.timezone) ? ctx.timezone : 'UTC';
  const local = instantToLocal(nowMs, timezone);
  return {
    nowMs,
    timezone,
    today: local.date,
    nowTime: local.time!,
    dateFormat: ctx.dateFormat ?? 'MDY',
    nextWeekDay: ctx.nextWeekDay ?? 1,
    weekendDay: ctx.weekendDay ?? 6,
    startDay: ctx.startDay ?? 1,
    daysOff: ctx.daysOff ?? [6, 7],
  };
}
