import { expect, test } from '@playwright/test';
import { day, freshStart, sync, taskNames, watchErrors } from './helpers.js';

test('saved filters and label views show the right tasks', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'work', args: { name: 'Work' } },
    { type: 'label_add', args: { name: 'calls' } },
    { type: 'task_add', args: { content: 'Ship release', projectId: 'work', priority: 1 } },
    { type: 'task_add', args: { content: 'Tidy desk', projectId: 'work', priority: 4 } },
    {
      type: 'task_add',
      args: { content: 'Call Sam', priority: 1, labels: ['calls'], due: { date: day(0) } },
    },
    { type: 'filter_add', tempId: 'f1', args: { name: 'Urgent work', query: '#Work & p1' } },
    { type: 'filter_add', tempId: 'f2', args: { name: 'Today calls', query: 'today & @calls' } },
  ]);

  await page.goto(`/app/filter/${ids.f1}`);
  await expect(page.locator('#main h1')).toHaveText('Urgent work');
  await expect(taskNames(page)).toHaveText(['Ship release']);

  await page.goto(`/app/filter/${ids.f2}`);
  await expect(taskNames(page)).toHaveText(['Call Sam']);

  await page.goto('/app/label/calls');
  await expect(taskNames(page)).toHaveText(['Call Sam']);

  // A filter typed into search runs as a query.
  await page.locator('#global-search').fill('#Work & p1');
  await page.keyboard.press('Enter');
  await expect(taskNames(page)).toHaveText(['Ship release']);
  errors.check();
});
