import { expect, test, type Locator, type Page } from '@playwright/test';
import { day, freshStart, serverState, sync, taskNames, watchErrors } from './helpers.js';

const REAL_TOUCH = 'real touch input goes through Chrome’s DevTools protocol';

test('@mobile add with the + button and complete with a swipe', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', REAL_TOUCH);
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

/** Real touch input (through Chrome's DevTools protocol): rest, then slide by dx/dy. */
async function slide(page: Page, target: Locator, rest: number, dx: number, dy: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + Math.min(box.width / 2, 150);
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await page.waitForTimeout(rest);
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + (dx * i) / 12, y: y + (dy * i) / 12 }],
    });
    await page.waitForTimeout(16);
  }
  const dragging = await page.locator('.drag-ghost, .cal-ghost').count();
  // Dragging a task down from the top of a list must not also pull to sync.
  if (dragging) await expect(page.locator('.pull-indicator')).toHaveCount(0);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return dragging > 0;
}

test('@mobile sliding a list scrolls it, even after a short rest; holding drags', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', REAL_TOUCH);
  await freshStart(page);
  await sync(
    page,
    Array.from({ length: 30 }, (_, i) => ({ type: 'task_add', args: { content: `Task ${i}.` } })),
  );
  await page.reload();
  const row = page.locator('#main .task-row', { hasText: 'Task 9.' });
  await expect(row).toBeVisible();
  const top = () => page.locator('#main').evaluate((el) => el.scrollTop);

  expect(await slide(page, row, 300, 0, -240)).toBe(false);
  expect(await top()).toBeGreaterThan(100);

  await page.reload();
  await expect(row).toBeVisible();
  expect(await slide(page, row, 800, 0, -120)).toBe(true);
  await expect
    .poll(async () => {
      const tasks = (await serverState(page)).tasks.sort((a, b) => (a.orderKey < b.orderKey ? -1 : 1));
      return tasks.findIndex((t) => t.content === 'Task 9.');
    })
    .toBeLessThan(9);

  const first = page.locator('#main .task-row').first();
  expect(await slide(page, first, 800, 0, 150)).toBe(true);
});

test('@mobile boards and calendars scroll when the finger starts on a task', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', REAL_TOUCH);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'b', args: { name: 'Board', viewStyle: 'board' } },
    { type: 'project_add', tempId: 'c', args: { name: 'Plans', viewStyle: 'calendar' } },
    { type: 'section_add', tempId: 's', args: { name: 'One', projectId: 'b' } },
    { type: 'section_add', args: { name: 'Two', projectId: 'b' } },
    { type: 'section_add', args: { name: 'Three', projectId: 'b' } },
    { type: 'task_add', args: { content: 'Card', projectId: 'b', sectionId: 's' } },
    { type: 'task_add', args: { content: 'Event', projectId: 'c', due: { date: `${day(0)}T12:00:00` } } },
  ]);
  await sync(page, [
    { type: 'view_options_set', args: { viewKey: `project:${ids.c}`, options: { calRange: 'week' } } },
  ]);

  await page.goto(`/app/project/${ids.b}`);
  const card = page.locator('.board-card');
  await card.scrollIntoViewIfNeeded();
  const left = () => page.locator('.board').evaluate((el) => el.scrollLeft);
  const before = await left();
  expect(await slide(page, card, 0, -200, 0)).toBe(false);
  await expect.poll(left).toBeGreaterThan(before + 50);

  await page.goto(`/app/project/${ids.c}`);
  const event = page.locator('.cal-event', { hasText: 'Event' });
  await event.scrollIntoViewIfNeeded();
  const top = () => page.locator('.cal-scroll').evaluate((el) => el.scrollTop);
  const topBefore = await top();
  expect(await slide(page, event, 0, 0, -150)).toBe(false);
  await expect.poll(top).toBeGreaterThan(topBefore + 50);
  const due = (await serverState(page)).tasks.find((t) => t.content === 'Event')!.due!.date;
  expect(due).toBe(`${day(0)}T12:00:00`);

  await event.tap();
  await expect(page.locator('dialog.task-modal[open]')).toContainText('Event');
});
