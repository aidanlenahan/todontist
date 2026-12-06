import { describe, expect, it } from 'vitest';
import { parseQuickAdd, type QuickAddContext } from './quick-add.js';

// Wednesday 2026-12-09, 10:30 in New York
const ctx: QuickAddContext = {
  now: '2026-12-09T15:30:00Z',
  timezone: 'America/New_York',
  projects: [
    { id: 'p-inbox', name: 'Inbox' },
    { id: 'p-work', name: 'Work' },
    { id: 'p-home', name: 'Home' },
    { id: 'p-side', name: 'Side Project' },
  ],
  sections: [
    { id: 's-meet', name: 'Meetings', projectId: 'p-work' },
    { id: 's-admin', name: 'Admin', projectId: 'p-work' },
    { id: 's-err', name: 'Errands', projectId: 'p-home' },
  ],
  labels: ['errand', 'deep work', 'phone'],
};

const q = (text: string, extra: Partial<QuickAddContext> = {}) => parseQuickAdd(text, { ...ctx, ...extra });

describe('parseQuickAdd', () => {
  it('extracts date, project, label and priority', () => {
    const r = q('Buy milk tomorrow #Home %errand p1');
    expect(r.content).toBe('Buy milk');
    expect(r.due?.date).toBe('2026-12-10');
    expect(r.due?.string).toBe('tomorrow');
    expect(r.project).toEqual({ id: 'p-home', name: 'Home' });
    expect(r.labels).toEqual(['errand']);
    expect(r.priority).toBe(1);
    expect(r.highlights.map((h) => [h.type, h.text])).toEqual([
      ['date', 'tomorrow'],
      ['project', '#Home'],
      ['label', '%errand'],
      ['priority', 'p1'],
    ]);
  });

  it('matches multi-word project, section and label names (case-insensitive)', () => {
    const r = q('Write report #side project /ideas @Deep Work');
    expect(r.project).toEqual({ id: 'p-side', name: 'Side Project' });
    expect(r.section).toEqual({ id: null, name: 'ideas', projectId: null });
    expect(r.labels).toEqual(['deep work']);
    expect(r.content).toBe('Write report');
  });

  it('resolves sections within the chosen project', () => {
    expect(q('Sync #Work /Meetings').section).toEqual({
      id: 's-meet',
      name: 'Meetings',
      projectId: 'p-work',
    });
    expect(q('Sync #Home /Meetings').section?.id).toBeNull();
    expect(q('Groceries /Errands').section).toEqual({ id: 's-err', name: 'Errands', projectId: 'p-home' });
  });

  it('reports new projects and labels with a null id', () => {
    const r = q('Task #NewProj %urgent @later-ish');
    expect(r.project).toEqual({ id: null, name: 'NewProj' });
    expect(r.labels).toEqual(['urgent', 'later-ish']);
    expect(r.content).toBe('Task');
  });

  it('keeps labels in the middle of the text out of the content', () => {
    expect(q('Call @phone mom').content).toBe('Call mom');
    expect(q('Call @phone mom').labels).toEqual(['phone']);
  });

  it('handles recurring dates', () => {
    const r = q('Pay rent every 1st #Home');
    expect(r.content).toBe('Pay rent');
    expect(r.due).toMatchObject({ date: '2027-01-01', string: 'every 1st', isRecurring: true });
  });

  it('parses {deadline} separately from the due date', () => {
    const r = q('Submit taxes {apr 15} p2 fri');
    expect(r.deadline).toBe('2027-04-15');
    expect(r.due?.date).toBe('2026-12-11');
    expect(r.priority).toBe(2);
    expect(r.content).toBe('Submit taxes');
  });

  it('parses durations', () => {
    const r = q('Gym for 1h tomorrow 7am');
    expect(r.duration).toEqual({ amount: 60, unit: 'minute' });
    expect(r.due?.date).toBe('2026-12-10T07:00:00');
    expect(r.content).toBe('Gym');
    expect(q('Deep work for 1h 30m').duration).toEqual({ amount: 90, unit: 'minute' });
    expect(q('Call for 45 min').duration).toEqual({ amount: 45, unit: 'minute' });
    expect(q('Trip for 3 days next week').duration).toEqual({ amount: 3, unit: 'day' });
    expect(q('Trip for 3 days next week').due?.date).toBe('2026-12-14');
  });

  it('turns a time range into a start time plus a duration', () => {
    const r = q('Meeting 9:30-10:00 fri');
    expect(r.duration).toEqual({ amount: 30, unit: 'minute' });
    expect(r.due?.date).toBe('2026-12-11T09:30:00');
    expect(r.content).toBe('Meeting');
    const s = q('Standup from 9am to 9:15am');
    expect(s.duration).toEqual({ amount: 15, unit: 'minute' });
    expect(s.due?.date).toBe('2026-12-10T09:00:00');
    expect(q('Lunch 12-1pm').due?.date).toBe('2026-12-09T12:00:00');
    expect(q('Version 9-10 notes').duration).toBeNull();
  });

  it('leaves URLs, code spans, links and emails alone', () => {
    const r = q('Read https://example.com/tomorrow/#Work p1');
    expect(r.content).toBe('Read https://example.com/tomorrow/#Work');
    expect(r.project).toBeNull();
    expect(r.due).toBeNull();
    expect(r.priority).toBe(1);
    expect(q('Fix `today` bug').due).toBeNull();
    expect(q('See [notes for tomorrow](https://x.y/z) now').due).toBeNull();
    const e = q('Email a@b.com about p3 stuff');
    expect(e.labels).toEqual([]);
    expect(e.content).toBe('Email a@b.com about stuff');
  });

  it('respects ranges the user un-highlighted', () => {
    const text = 'Watch The Day After Tomorrow';
    expect(q(text).due?.date).toBe('2026-12-11');
    const r = q(text, { ignore: [{ start: 10, end: text.length }] });
    expect(r.due).toBeNull();
    expect(r.content).toBe(text);
  });

  it('can turn smart date recognition off', () => {
    const r = q('Buy milk tomorrow p2', { smartDates: false });
    expect(r.due).toBeNull();
    expect(r.content).toBe('Buy milk tomorrow');
    expect(r.priority).toBe(2);
  });

  it('flags uncompletable tasks', () => {
    const r = q('* Flight check-in tomorrow');
    expect(r.content).toBe('* Flight check-in');
    expect(r.uncompletable).toBe(true);
  });

  it('understands "no date"', () => {
    const r = q('Ship it no date');
    expect(r.dueCleared).toBe(true);
    expect(r.due).toBeNull();
    expect(r.content).toBe('Ship it');
  });

  it('ignores lookalikes', () => {
    expect(q('p5 test').priority).toBeNull();
    expect(q('and/or test').section).toBeNull();
    expect(q('Hello! world').reminders).toEqual([]);
    expect(q('Price # 5').project).toBeNull();
  });

  it('parses reminders', () => {
    const r = q('Call dentist tomorrow 3pm !1hb !30m');
    expect(r.content).toBe('Call dentist');
    expect(r.due?.date).toBe('2026-12-10T15:00:00');
    expect(r.reminders).toEqual([
      { type: 'relative', minuteOffset: 60 },
      { type: 'absolute', due: expect.objectContaining({ date: '2026-12-09T11:00:00' }) },
    ]);
    const due = (text: string) => {
      const rem = q(`Task ${text}`).reminders[0];
      return rem?.type === 'absolute' ? [rem.due.date, rem.due.isRecurring] : rem;
    };
    expect(due('!0mb')).toEqual({ type: 'relative', minuteOffset: 0 });
    expect(due('!2h30m')).toEqual(['2026-12-09T13:00:00', false]);
    expect(due('!1h before')).toEqual({ type: 'relative', minuteOffset: 60 });
    expect(due('!later')).toEqual(['2026-12-09T14:00:00', false]);
    expect(due('!6pm')).toEqual(['2026-12-09T18:00:00', false]);
    expect(due('!tmr 3pm')).toEqual(['2026-12-10T15:00:00', false]);
    expect(due('!tomorrow')).toEqual(['2026-12-10T09:00:00', false]);
    expect(due('!Mon 9am')).toEqual(['2026-12-14T09:00:00', false]);
    expect(due('!every sat 9am')).toEqual(['2026-12-12T09:00:00', true]);
    expect(due('!every 5pm')).toEqual(['2026-12-09T17:00:00', true]);
    expect(due('!every 2 hours')).toEqual(['2026-12-09T11:00:00', true]);
    expect(due('!every mon')).toEqual(['2026-12-14T09:00:00', true]);
    expect(q('Task !11am !1hb !3hb').reminders).toHaveLength(3);
  });

  it('does not take the reminder date as the due date', () => {
    const r = q('Pack !tmr 9am');
    expect(r.due).toBeNull();
    expect(r.content).toBe('Pack');
  });
});
