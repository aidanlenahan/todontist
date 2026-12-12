import { expect, test } from '@playwright/test';
import { freshStart, sync, watchErrors } from './helpers.js';

test('profile, stats and karma pages show what was done', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'p', args: { name: 'Garden', color: 'green' } },
    { type: 'task_add', tempId: 'a', args: { content: 'Water tomatoes', projectId: 'p', priority: 1 } },
    { type: 'task_add', tempId: 'b', args: { content: 'Buy seeds', projectId: 'p' } },
    { type: 'task_add', args: { content: 'Still open', projectId: 'p' } },
  ]);
  await sync(page, [
    { type: 'task_complete', args: { id: ids.a } },
    { type: 'task_complete', args: { id: ids.b } },
  ]);

  // Gear menu → Profile
  await page.goto('/app/inbox');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Profile & stats' }).click();
  await expect(page).toHaveURL(/\/app\/profile$/);
  await expect(page.locator('h1')).toHaveText('Profile');
  const tile = (label: string) =>
    page.locator('.stat-tile', { has: page.locator('.stat-label', { hasText: label }) });
  await expect(tile('tasks completed').locator('.stat-value')).toHaveText('2');
  await expect(tile('open tasks').locator('.stat-value')).toHaveText('1');
  await page.screenshot({ path: test.info().outputPath('profile.png'), fullPage: true });

  // Stats & reports
  await page.getByRole('link', { name: 'Stats & reports' }).first().click();
  await expect(page).toHaveURL(/\/app\/profile\/stats$/);
  await expect(tile('completed').first().locator('.stat-value')).toHaveText('2');
  await expect(tile('added').locator('.stat-value')).toHaveText('3');
  const byProject = page.getByRole('list', { name: 'Completed by project' });
  await expect(byProject).toContainText('Garden');
  await expect(byProject.locator('.bar-num')).toHaveText(['2']);
  await page.getByRole('radio', { name: '7 days' }).click();
  await expect(tile('active days').locator('.stat-value')).toHaveText('1/7');
  await page.screenshot({ path: test.info().outputPath('stats.png'), fullPage: true });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(
    /^todontist-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
  );

  // Karma
  await page.getByRole('link', { name: 'Karma' }).click();
  await expect(page).toHaveURL(/\/app\/profile\/karma$/);
  // 3 added (+3) and 2 completed (+4)
  await expect(page.locator('.karma-hero .prod-big')).toContainText('7');
  const row = (name: string) =>
    page.locator('.karma-table tr', { has: page.locator('th', { hasText: name }) });
  await expect(row('Completing tasks').locator('td').last()).toHaveText('+4');
  await expect(row('Adding tasks').locator('td').last()).toHaveText('+3');
  await expect(page.locator('.karma-ladder li.current')).toContainText('Getting started');

  await page.screenshot({ path: test.info().outputPath('karma.png'), fullPage: true });
  // Deep links work on reload
  await page.reload();
  await expect(page.locator('h1')).toHaveText('Karma');
  errors.check();
});
