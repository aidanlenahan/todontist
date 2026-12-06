import { nextDue, RecurrenceError } from '@todontist/core';
import type { NextOccurrence } from './context.js';
import { SyncError } from './errors.js';

/** The built-in recurrence engine, interpreting dates in the owner's time zone and days off. */
export const nextOccurrenceFromSettings: NextOccurrence = (due, completedAt, settings) => {
  try {
    return nextDue(due, completedAt, {
      now: completedAt,
      timezone: settings.timezone,
      dateFormat: settings.dateFormat,
      nextWeekDay: settings.nextWeekDay,
      weekendDay: settings.weekendDay,
      startDay: settings.startDay,
      daysOff: settings.daysOff,
    });
  } catch (e) {
    if (e instanceof RecurrenceError) throw SyncError.invalid(e.message, { argument: 'due.string' });
    throw e;
  }
};
