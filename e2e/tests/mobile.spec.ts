import { expect, test } from '@playwright/test';
import { freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

test('@mobile add with the + button and complete with a swipe', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await sync(page, [{ type: 'task_add', args: { content: 'Swipe me' } }]);
  await page.reload();
  await expect(taskNames(page)).toHaveText(['Swipe me']);

  await page.locator('.fab').tap();
  const dialog = page.locator('.quick-add-modal[open]');
  await dialog.getByLabel('Task name').pressSequentially('From the phone');
  await dialog.locator('.btn-primary').tap();
  await page.keyboard.press('Escape');
  await expect(taskNames(page)).toContainText(['From the phone']);

  // Swipe right on a row completes it (real touch input through Chrome's DevTools protocol).
  const row = page.locator('#main .task-row', { hasText: 'Swipe me' });
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + x, y }],
    });
  // Start on the name, not the checkbox (touches on buttons aren't swipes).
  await touch('touchStart', 150);
  for (let x = 160; x <= 330; x += 15) await touch('touchMove', x);
  await touch('touchEnd', 330);
  await expect(taskNames(page)).toHaveText(['From the phone']);
  await expect
    .poll(async () => (await serverState(page)).tasks.map((t) => t.content))
    .toEqual(['From the phone']);
  errors.check();
});
