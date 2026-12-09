import { expect, test } from '@playwright/test';
import { day, freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

test('completing a repeating task moves it to its next date', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page, '/app/today');
  await sync(page, [
    {
      type: 'task_add',
      args: { content: 'Water plants', due: { date: day(0), string: 'every day', isRecurring: true } },
    },
    { type: 'task_add', args: { content: 'One-off', due: { date: day(0) } } },
  ]);
  await page.reload();
  await expect(taskNames(page)).toHaveText(['Water plants', 'One-off']);

  await page.locator('#main .task-row', { hasText: 'Water plants' }).locator('.task-check').click();
  await expect(taskNames(page)).toHaveText(['One-off']);

  await expect
    .poll(async () => (await serverState(page)).tasks.find((t) => t.content === 'Water plants')?.due?.date)
    .toBe(day(1));
  const t = (await serverState(page)).tasks.find((x) => x.content === 'Water plants')!;
  expect(t.checked).toBe(false);

  // Each occurrence counts as one completion.
  const stats = (await (await page.request.get('/api/v1/productivity')).json()) as {
    today: { count: number };
  };
  expect(stats.today.count).toBe(1);
  errors.check();
});
