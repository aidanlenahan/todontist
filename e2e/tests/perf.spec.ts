/**
 * 10,000 tasks (run on its own: e2e/run.sh --project perf). Prints timings and fails only past
 * generous budgets, so it catches big regressions rather than noise.
 */
import { expect, test, type Page } from '@playwright/test';
import { day, freshStart, sync, type Command } from './helpers.js';

const N = 10_000;

async function seed(page: Page) {
  const projects: Command[] = [];
  for (let p = 0; p < 40; p++)
    projects.push({ type: 'project_add', tempId: `p${p}`, args: { name: `Project ${p}` } });
  const ids = await sync(page, projects);
  const big = ids.p0!;
  let batch: Command[] = [];
  for (let i = 0; i < N; i++) {
    // 250 per project (the limit is 300 open tasks); 40% undated, the rest spread over a year.
    const projectId = ids[`p${i % 40}`]!;
    const dated = i % 5 > 1;
    batch.push({
      type: 'task_add',
      args: {
        content: `Task ${i} ${['invoice', 'dentist', 'report', 'groceries', 'call'][i % 5]}`,
        projectId,
        priority: (i % 4) + 1,
        ...(dated ? { due: { date: day((i % 365) - 3) } } : {}),
      },
    });
    if (batch.length === 100) {
      await sync(page, batch);
      batch = [];
    }
  }
  if (batch.length) await sync(page, batch);
  return big;
}

async function time(label: string, fn: () => Promise<unknown>): Promise<number> {
  const t0 = Date.now();
  await fn();
  const ms = Date.now() - t0;
  console.log(`${label.padEnd(42)} ${String(ms).padStart(6)} ms`);
  return ms;
}

test('@perf 10,000 tasks', async ({ page }) => {
  await freshStart(page);
  // Seed with the app closed (it would otherwise follow along with 100 small syncs). /healthz is on
  // the app's origin, so its storage can still be cleared below, but runs none of the app.
  await page.goto('/healthz');
  const big = await seed(page);

  // A new device: full sync of everything, then Today.
  await page.context().clearCookies();
  await page.evaluate(async () => {
    for (const db of await indexedDB.databases()) if (db.name) indexedDB.deleteDatabase(db.name);
    localStorage.clear();
  });
  const firstLoad = await time('first load (full sync) to Today', async () => {
    await page.goto('/app/today');
    await expect(page.locator('.sync-status')).toContainText('Synced', { timeout: 60_000 });
    await expect(page.locator('#main .task-row').first()).toBeVisible({ timeout: 60_000 });
  });
  const saved = await time('…then saving it on the device', () =>
    page.evaluate(
      () =>
        new Promise((res) => {
          // A read transaction queues behind the app's write, so this resolves once it's saved.
          const r = indexedDB.open('todontist');
          r.onsuccess = () => {
            const tx = r.result.transaction(['tasks'], 'readonly');
            tx.objectStore('tasks').count();
            tx.oncomplete = () => res(null);
          };
        }),
    ),
  );
  let fullResync = false;
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/sync') && (r.postData() ?? '').includes('"syncToken":"*"'))
      fullResync = true;
  });
  const reload = await time('reload (from device storage) to Today', async () => {
    await page.reload();
    await expect(page.locator('#main .task-row').first()).toBeVisible({ timeout: 30_000 });
  });
  const project = await time('open a project with 250 tasks', async () => {
    await page.goto(`/app/project/${big}`);
    await expect(page.locator('#main .task-row').first()).toBeVisible({ timeout: 30_000 });
  });
  const upcoming = await time('open Upcoming', async () => {
    await page.locator('.sidebar').getByText('Upcoming', { exact: true }).click();
    await expect(page.locator('#main .task-row').first()).toBeVisible({ timeout: 30_000 });
  });
  const search = await time('search "dentist" (results shown)', async () => {
    await page.locator('#global-search').fill('dentist');
    await page.keyboard.press('Enter');
    await expect(page.locator('#main .task-content', { hasText: 'dentist' }).first()).toBeVisible({
      timeout: 30_000,
    });
  });
  await page.goto(`/app/project/${big}`);
  await expect(page.locator('#main .task-row').first()).toBeVisible({ timeout: 30_000 });
  const first = page.locator('#main .task-row').first();
  const name = (await first.locator('.task-content').textContent())!;
  const complete = await time('complete a task in the big project', async () => {
    await first.locator('.task-check').click();
    await expect(page.locator('#main .task-content', { hasText: new RegExp(`^${name}$`) })).toHaveCount(0, {
      timeout: 30_000,
    });
  });

  // Typing must stay responsive: time from key press to the next frame.
  await page.keyboard.press('q');
  const typing = await page.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('.quick-add-modal [aria-label="Task name"]')!;
    el.focus();
    const lags: number[] = [];
    for (const ch of 'Typing latency check') {
      const t0 = performance.now();
      document.execCommand('insertText', false, ch);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      lags.push(performance.now() - t0);
    }
    lags.sort((a, b) => a - b);
    return Math.round(lags[Math.floor(lags.length * 0.9)]!);
  });
  console.log(`${'Quick Add typing, 90th percentile per key'.padEnd(42)} ${String(typing).padStart(6)} ms`);

  expect(firstLoad).toBeLessThan(20_000);
  expect(saved).toBeLessThan(15_000);
  expect(fullResync).toBe(false);
  expect(reload).toBeLessThan(6_000);
  expect(project).toBeLessThan(4_000);
  expect(upcoming).toBeLessThan(4_000);
  expect(search).toBeLessThan(4_000);
  expect(complete).toBeLessThan(3_000);
  expect(typing).toBeLessThan(100);
});
