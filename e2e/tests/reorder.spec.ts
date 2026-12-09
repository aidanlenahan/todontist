import { expect, test, type Locator, type Page } from '@playwright/test';
import { freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

/** A real pointer drag (dnd-kit needs a few moves past its activation distance). */
async function drag(page: Page, from: Locator, to: Locator, where: 'above' | 'below' = 'above') {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 12, { steps: 4 });
  const y = where === 'above' ? b.y + 3 : b.y + b.height - 3;
  await page.mouse.move(b.x + b.width / 2, y, { steps: 12 });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

test('dragging reorders tasks and the order is saved', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  await sync(
    page,
    ['Alpha', 'Bravo', 'Charlie'].map((content) => ({ type: 'task_add', args: { content } })),
  );
  await page.reload();
  await expect(taskNames(page)).toHaveText(['Alpha', 'Bravo', 'Charlie']);

  const row = (name: string) => page.locator('#main .task-row', { hasText: name });
  await drag(page, row('Charlie'), row('Alpha'), 'above');
  await expect(taskNames(page)).toHaveText(['Charlie', 'Alpha', 'Bravo']);

  await expect
    .poll(async () =>
      (await serverState(page)).tasks
        .sort((x, y) => (x.orderKey < y.orderKey ? -1 : 1))
        .map((t) => t.content),
    )
    .toEqual(['Charlie', 'Alpha', 'Bravo']);
  await page.reload();
  await expect(taskNames(page)).toHaveText(['Charlie', 'Alpha', 'Bravo']);
  errors.check();
});

test('the keyboard can reorder too (Shift+Space, arrows, Space)', async ({ page }) => {
  await freshStart(page);
  await sync(
    page,
    ['One', 'Two', 'Three'].map((content) => ({ type: 'task_add', args: { content } })),
  );
  await page.reload();
  await expect(taskNames(page)).toHaveText(['One', 'Two', 'Three']);
  await page.locator('#main .task-row', { hasText: 'One' }).locator('.task-main').focus();
  await page.keyboard.press('Shift+Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(taskNames(page)).toHaveText(['Two', 'Three', 'One']);
});
