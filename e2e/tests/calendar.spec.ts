import { expect, test } from '@playwright/test';
import { day, freshStart, sync, watchErrors } from './helpers.js';

test('calendar shows dated tasks on their days and opens them', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'p', args: { name: 'Plans', viewStyle: 'calendar' } },
    { type: 'task_add', args: { content: 'Standup', projectId: 'p', due: { date: `${day(0)}T09:30:00` } } },
    { type: 'task_add', args: { content: 'Groceries', projectId: 'p', due: { date: day(0) } } },
    { type: 'task_add', args: { content: 'Someday', projectId: 'p' } },
  ]);
  await sync(page, [
    { type: 'view_options_set', args: { viewKey: `project:${ids.p}`, options: { calRange: 'week' } } },
  ]);
  await page.goto(`/app/project/${ids.p}`);
  await expect(page.locator('.cal-title')).toBeVisible();
  const standup = page.getByRole('button', { name: /Standup/ });
  await expect(standup).toBeVisible();
  await expect(page.getByRole('button', { name: /Groceries/ })).toBeVisible();
  // Undated tasks aren't on the calendar.
  await expect(page.locator('.cal-main').getByText('Someday')).toHaveCount(0);

  await standup.click();
  await expect(page.locator('dialog.task-modal[open]')).toContainText('Standup');
  errors.check();
});
