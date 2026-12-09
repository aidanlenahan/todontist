import { describe, expect, it } from 'vitest';
import { applySettingsPatch, DEFAULT_SETTINGS, settingsPatchSchema, settingsSchema } from './settings.js';

describe('settings', () => {
  it('fills every default, nested groups included', () => {
    const s = settingsSchema.parse({});
    expect(s.timezone).toBe('UTC');
    expect(s.notifications.ntfy).toBe('fallback');
    expect(s.quickAdd.chips).toContain('date');
    expect(s.sidebar.showTaskCounts).toBe(true);
  });

  it('a patch changes only what it names', () => {
    const current = applySettingsPatch(DEFAULT_SETTINGS, {
      timeFormat: '24h',
      dailyGoal: 9,
      notifications: { ntfy: 'always', emailReminders: true },
    });
    const patch = settingsPatchSchema.parse({ notifications: { push: false } });
    expect(patch).toEqual({ notifications: { push: false } });
    const next = applySettingsPatch(current, patch);
    expect(next.timeFormat).toBe('24h');
    expect(next.dailyGoal).toBe(9);
    expect(next.notifications).toMatchObject({ push: false, ntfy: 'always', emailReminders: true });
  });

  it('rejects unknown keys', () => {
    expect(settingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ sidebar: { nope: 1 } }).success).toBe(false);
  });
});
