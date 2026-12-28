import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against E2E_BASE_URL (run.sh starts a throwaway server there). Tests share one server and
 * wipe its data first, so they run one at a time.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3100',
    timezoneId: 'America/New_York',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1360, height: 860 } },
      grepInvert: /@mobile|@perf/,
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
    // The iPhone's engine. Runs in CI and in e2e/run.sh.
    { name: 'mobile-webkit', use: { ...devices['iPhone 15'] }, grep: /@mobile/ },
    // Only when asked: e2e/run.sh --project perf
    {
      name: 'perf',
      // No trace: snapshotting thousands of rows at every step would be what gets measured.
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1360, height: 860 },
        trace: 'off',
        screenshot: 'off',
      },
      grep: /@perf/,
      timeout: 600_000,
    },
  ],
});
