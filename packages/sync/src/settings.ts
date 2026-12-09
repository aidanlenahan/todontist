import { z } from 'zod';

/** ISO weekday: 1 = Monday … 7 = Sunday */
const weekday = z.number().int().min(1).max(7);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');

const notificationsShape = {
  push: z.boolean().default(true),
  /** ntfy.sh: never, only when no push subscription took the message, or always */
  ntfy: z.enum(['off', 'fallback', 'always']).default('fallback'),
  /** Email each reminder to digestEmail (needs SMTP on the server) */
  emailReminders: z.boolean().default(false),
  weeklyDigestEmail: z.boolean().default(true),
  weeklyDigestDay: weekday.default(7),
  dailyDigestEmail: z.boolean().default(false),
  digestEmail: z.string().email().nullable().default(null),
  morningOverviewTime: clock.nullable().default(null),
  eveningReviewTime: clock.nullable().default(null),
};

const sidebarShape = {
  hiddenViews: z.array(z.string()).default([]),
  showTaskCounts: z.boolean().default(true),
};

const quickAddShape = {
  chips: z
    .array(z.string())
    .default(['date', 'deadline', 'priority', 'reminders', 'labels', 'duration', 'attachment']),
  showActionLabels: z.boolean().default(true),
  showDescription: z.boolean().default(false),
};

const scalarShape = {
  timezone: z.string().min(1).default('UTC'),
  language: z.string().default('en'),
  dateFormat: z.enum(['MDY', 'DMY', 'YMD']).default('MDY'),
  timeFormat: z.enum(['12h', '24h']).default('12h'),
  startDay: weekday.default(1),
  nextWeekDay: weekday.default(1),
  weekendDay: weekday.default(6),
  homeView: z.string().default('today'),
  theme: z.string().default('system'),
  smartDateRecognition: z.boolean().default(true),
  /** Minutes before a timed task to remind automatically; null = no automatic reminder */
  autoReminderMinutes: z.number().int().min(0).nullable().default(0),
  dailyGoal: z.number().int().min(0).default(5),
  weeklyGoal: z.number().int().min(0).default(25),
  karmaEnabled: z.boolean().default(true),
  goalCelebrations: z.boolean().default(true),
  daysOff: z.array(weekday).default([6, 7]),
  vacationMode: z.boolean().default(false),
  completionSound: z.boolean().default(true),
  /** Show the Today count (overdue included) on the installed app's icon. */
  appBadge: z.boolean().default(true),
  /** Un-complete a recurring task's sub-tasks each time it advances to its next date. */
  resetSubtasksOnRecur: z.boolean().default(true),
};

export const settingsSchema = z.object({
  ...scalarShape,
  notifications: z.object(notificationsShape).prefault({}),
  sidebar: z.object(sidebarShape).prefault({}),
  quickAdd: z.object(quickAddShape).prefault({}),
});

export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

/**
 * The same fields without their defaults. A patch must leave out what it doesn't change (zod fills
 * defaults even inside optional fields, which would reset every other setting).
 */
type NoDefaults<T> = { [K in keyof T]: T[K] extends z.ZodDefault<infer I> ? I : T[K] };
function withoutDefaults<T extends Record<string, z.ZodType>>(shape: T): NoDefaults<T> {
  return Object.fromEntries(
    Object.entries(shape).map(([k, v]) => [k, v instanceof z.ZodDefault ? v.unwrap() : v]),
  ) as NoDefaults<T>;
}

/** settings_update args: any subset; nested groups are merged key by key. */
export const settingsPatchSchema = z
  .object({
    ...withoutDefaults(scalarShape),
    notifications: z.object(withoutDefaults(notificationsShape)).partial().strict(),
    sidebar: z.object(withoutDefaults(sidebarShape)).partial().strict(),
    quickAdd: z.object(withoutDefaults(quickAddShape)).partial().strict(),
  })
  .partial()
  .strict();

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export function applySettingsPatch(current: Settings, patch: SettingsPatch): Settings {
  const { notifications, sidebar, quickAdd, ...scalars } = patch;
  const defined = Object.fromEntries(Object.entries(scalars).filter(([, v]) => v !== undefined));
  return settingsSchema.parse({
    ...current,
    ...defined,
    notifications: { ...current.notifications, ...stripUndefined(notifications) },
    sidebar: { ...current.sidebar, ...stripUndefined(sidebar) },
    quickAdd: { ...current.quickAdd, ...stripUndefined(quickAdd) },
  });
}

function stripUndefined<T extends object>(o: T | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
