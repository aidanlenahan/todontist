import { expect, test } from '@playwright/test';
import { freshStart, serverState, taskNames, watchErrors } from './helpers.js';

test('changes made offline are kept and sent once back online', async ({ page, context }) => {
  const errors = watchErrors(page);
  await freshStart(page);

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.locator('.sync-status')).toContainText('Offline');

  await page.locator('#main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('q');
  const dialog = page.locator('.quick-add-modal[open]');
  await dialog.getByLabel('Task name').pressSequentially('Written on the train');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(taskNames(page)).toHaveText(['Written on the train']);
  await expect(page.locator('.sync-status')).toContainText(/\d+ to send/);

  // Still there after a reload while offline (kept on the device).
  await page.reload().catch(() => {});
  await expect(taskNames(page)).toHaveText(['Written on the train']);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.sync-status')).toContainText('Synced', { timeout: 20_000 });
  await expect
    .poll(async () => (await serverState(page)).tasks.map((t) => t.content))
    .toEqual(['Written on the train']);
  errors.check();
});
