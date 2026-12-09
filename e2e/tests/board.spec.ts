import { expect, test } from '@playwright/test';
import { freshStart, serverState, sync, watchErrors } from './helpers.js';

test('board: sections are columns, and dragging a card moves it', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'p', args: { name: 'Launch', viewStyle: 'board' } },
    { type: 'section_add', tempId: 'todo', args: { name: 'To do', projectId: 'p' } },
    { type: 'section_add', tempId: 'doing', args: { name: 'Doing', projectId: 'p' } },
    { type: 'task_add', args: { content: 'Write copy', projectId: 'p', sectionId: 'todo' } },
    { type: 'task_add', args: { content: 'Pick colors', projectId: 'p', sectionId: 'todo' } },
  ]);
  await page.goto(`/app/project/${ids.p}`);

  const col = (name: string) =>
    page.locator('.board-col', { has: page.locator('.board-col-head', { hasText: name }) });
  await expect(col('To do').locator('.board-card-li')).toHaveCount(2);
  await expect(col('Doing').locator('.board-card-li')).toHaveCount(0);

  const card = col('To do').locator('.board-card-li', { hasText: 'Write copy' });
  const a = (await card.boundingBox())!;
  const b = (await col('Doing').locator('.board-col-body').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 15, a.y + a.height / 2, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + 30, { steps: 15 });
  await page.waitForTimeout(150);
  await page.mouse.up();

  await expect(col('Doing').locator('.board-card-li')).toHaveText([/Write copy/]);
  await expect
    .poll(async () => (await serverState(page)).tasks.find((t) => t.content === 'Write copy')?.sectionId)
    .toBe(ids.doing);
  errors.check();
});
