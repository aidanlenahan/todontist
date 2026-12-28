import { expect, test } from '@playwright/test';
import { day, freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

// Phone layout, in Chromium and in WebKit (the iPhone's engine).

test('@mobile Undo can be tapped inside the task sheet', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await sync(page, [{ type: 'task_add', args: { content: 'Pay rent', due: { date: day(0) } } }]);
  await page.goto('/app/today');
  await page.locator('#main .task-row', { hasText: 'Pay rent' }).tap();
  const sheet = page.locator('dialog.task-modal[open]');
  await sheet.locator('.field-row', { hasText: 'Priority' }).locator('.field-btn').first().tap();
  // Pickers are sheets at the bottom of the screen.
  const picker = page.locator('.popover-sheet');
  await expect
    .poll(async () => {
      const b = (await picker.boundingBox())!;
      return Math.round(b.y + b.height);
    })
    .toBe(page.viewportSize()!.height);
  await picker.getByText('Priority 1').tap();
  await expect(sheet.locator('.field-row', { hasText: 'Priority' })).toContainText('Priority 1');
  await sheet.locator('.toast-action').tap();
  await expect(sheet.locator('.field-row', { hasText: 'Priority' })).toContainText('Priority 4');
  await expect.poll(async () => (await serverState(page)).tasks[0]!.priority).toBe(4);
  errors.check();
});

test('@mobile Quick Add shows suggestions above the sheet and keeps typing', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await sync(page, [{ type: 'project_add', args: { name: 'Home' } }]);
  await page.reload();
  await page.locator('.fab').tap();
  const name = page.locator('.quick-add-modal[open]').getByLabel('Task name');
  await expect(name).toBeFocused();
  // Smaller text makes iPhones zoom in.
  expect(await name.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await name.pressSequentially('Fix lamp #Ho');
  const option = page.locator('.suggestions li', { hasText: 'Home' });
  const o = (await option.boundingBox())!;
  const hit = await page.evaluate(
    ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.suggestions'),
    [o.x + 20, o.y + o.height / 2],
  );
  expect(hit).toBe(true);
  await option.tap();
  await expect(name).toHaveValue('Fix lamp #Home ');
  // A tap on the sheet's own edge is not a tap outside it.
  await page.locator('.quick-add-modal .btn-primary').tap();
  await expect.poll(async () => (await serverState(page)).tasks.map((t) => t.content)).toEqual(['Fix lamp']);
  errors.check();
});

test('@mobile settings open as a list, and the text size sticks', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await page.locator('.topbar').getByLabel('Settings', { exact: true }).tap();
  await page.getByText('All settings').tap();
  const dlg = page.locator('dialog.settings-dialog[open]');
  await dlg.getByRole('button', { name: 'Theme & text size' }).tap();
  const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(await size()).toBe(16);
  await dlg.getByRole('radio', { name: 'Largest' }).tap();
  expect(await size()).toBe(20);
  await dlg.getByLabel('Back to all settings').tap();
  await expect(dlg.getByText('Advanced')).toBeVisible();
  await dlg.getByLabel('Close settings').tap();
  await page.reload();
  await expect(page.locator('#view-title')).toBeVisible();
  expect(await size()).toBe(20);
  // Even at the largest size nothing runs off the side.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  errors.check();
});

test('@mobile tabs, titles, and controls that need no hover', async ({ page }) => {
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'p', args: { name: 'Garden' } },
    { type: 'section_add', tempId: 's', args: { name: 'Beds', projectId: 'p' } },
    { type: 'task_add', args: { content: 'Dig', projectId: 'p', sectionId: 's' } },
  ]);
  await page.goto(`/app/project/${ids.p}`);
  await expect(page.locator('.topbar #view-title')).toHaveText('Garden');
  await expect(taskNames(page)).toHaveText(['Dig']);
  await expect(page.locator('.group-menu-btn')).toHaveCSS('opacity', '1');
  await page.getByRole('button', { name: 'Add section' }).tap();
  await page.locator('dialog[open] input').fill('Shed');
  await page.locator('dialog[open] .btn-primary').tap();
  await expect(page.locator('.group-head h2')).toHaveText(['Beds', 'Shed']);
  await page.locator('.mobile-nav').getByText('Search').tap();
  await expect(page.locator('#global-search')).toBeFocused();
  await page.locator('.mobile-nav').getByText('Today').tap();
  await expect(page.locator('.mnav-item.active')).toHaveText('Today');
  await page.locator('.mobile-nav').getByText('Browse').tap();
  await page.locator('.sidebar').getByText('Garden').tap();
  await expect(page.locator('.topbar #view-title')).toHaveText('Garden');
});
