import { expect, test } from '@playwright/test';
import { day, freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

test('Quick Add reads dates, project, priority and labels from the text', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await sync(page, [
    { type: 'project_add', tempId: 'home', args: { name: 'Home' } },
    { type: 'label_add', args: { name: 'bills' } },
  ]);
  await page.reload();
  await expect(page.locator('.sync-status')).toContainText('Synced');

  await page.locator('#main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('q');
  const dialog = page.locator('.quick-add-modal[open]');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Task name').pressSequentially('Pay rent tomorrow 5pm #Home p1 @bills');
  // The recognised parts become chips before saving.
  await expect(dialog.locator('.qa-chip', { hasText: '5 PM' })).toBeVisible();
  await expect(dialog.locator('.qa-chip', { hasText: 'P1' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Add task' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await expect.poll(async () => (await serverState(page)).tasks.length).toBe(1);
  const s = await serverState(page);
  const t = s.tasks[0]!;
  expect(t.content).toBe('Pay rent');
  expect(t.due?.date).toBe(`${day(1)}T17:00:00`);
  expect(s.projects.find((p) => p.id === t.projectId)?.name).toBe('Home');
  expect(t).toMatchObject({ priority: 1, labels: ['bills'] });

  // It shows up in the project, not the Inbox.
  await expect(taskNames(page)).toHaveCount(0);
  await page.locator('.sidebar').getByText('Home', { exact: true }).click();
  await expect(taskNames(page)).toHaveText(['Pay rent']);
  errors.check();
});
