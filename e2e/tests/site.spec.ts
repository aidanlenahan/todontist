import { expect, test } from '@playwright/test';

test('the site at / is public and leads to the app', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.locator('h1')).toContainText('A calm to-do list');
  // the service worker must not hand the app shell out at /
  await expect(page.locator('.sync-status')).toHaveCount(0);
  await page.getByRole('link', { name: 'Open the app' }).first().click();
  await expect(page).toHaveURL(/\/app\/?/);
  await expect(page.locator('.sync-status')).toBeVisible();
  // back to / after the service worker is installed: still the site
  await page.goto('/');
  await expect(page.locator('h1')).toContainText('A calm to-do list');
  expect(errors).toEqual([]);
});

test('unknown pages get the 404 page', async ({ page }) => {
  const res = await page.goto('/no-such-page');
  expect(res?.status()).toBe(404);
  await expect(page.locator('h1')).toContainText('Nothing to do here');
});
