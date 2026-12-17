import { expect, test } from '@playwright/test';
import { freshStart, serverState, sync, watchErrors } from './helpers.js';

test('inline add takes focus in every section, and Space types a space', async ({ page }) => {
  const errors = watchErrors(page);
  await freshStart(page);
  const ids = await sync(page, [
    { type: 'project_add', tempId: 'p', args: { name: 'Trip' } },
    { type: 'section_add', tempId: 'a', args: { name: 'Packing', projectId: 'p' } },
    { type: 'section_add', tempId: 'b', args: { name: 'Bookings', projectId: 'p' } },
  ]);
  await page.goto(`/app/project/${ids.p}`);

  // Add buttons: the project's own (no section), then Packing, then Bookings.
  const addButtons = page.locator('#main .add-task-btn');
  await expect(addButtons).toHaveCount(3);
  const box = page.locator('#main .inline-add').getByLabel('Task name');

  await addButtons.nth(1).click();
  await expect(box).toBeFocused();
  await page.keyboard.type('Pack towels');
  await expect(box).toHaveValue('Pack towels');
  await page.keyboard.press('Enter');
  // Stays open, empty and focused for the next one.
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');

  // Half-typed, then "Add task" in another section: a fresh, focused box there.
  await page.keyboard.type('Beach towel');
  await addButtons.last().click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
  await page.keyboard.type('Hotel room');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  await expect
    .poll(async () => (await serverState(page)).tasks.map((t) => [t.content, t.sectionId]).sort())
    .toEqual([
      ['Hotel room', ids.b],
      ['Pack towels', ids.a],
    ]);
  errors.check();
});
