/** Structured JSON logs (pino). LOG_LEVEL=debug|info|warn|error; silent under tests. */
import pino from 'pino';

export const log = pino({
  level: process.env.VITEST ? 'silent' : (process.env.LOG_LEVEL ?? 'info'),
  base: { app: 'todontist' },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
});

/** A path that's safe to log: secret tokens in feed links and email addresses are masked. */
export function safePath(p: string): string {
  return p
    .replace(/\/ical\/[a-z2-7]{24}\.ics$/, '/ical/***.ics')
    .replace(/\/uploads\/[^/]+\//, '/uploads/***/');
}
