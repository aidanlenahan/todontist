/**
 * Screenshots for the marketing site, from a throwaway server filled with made-up demo data.
 *
 *   node e2e/site-screenshots.mjs http://127.0.0.1:3102   (a server started with AUTH_MODE=dev)
 *
 * Writes apps/site/public/site/shots/*.jpg. Run it inside the Playwright image (see e2e/run.sh).
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:3102';
const out = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../apps/site/public/site/shots');
mkdirSync(out, { recursive: true });
const tz = 'America/New_York';

const day = (n) => {
  const d = new Date(Date.now() + n * 864e5);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
};
const due = (n, time, string, isRecurring = false) => ({
  date: time ? `${day(n)}T${time}:00` : day(n),
  string: string ?? '',
  isRecurring,
});

let seq = 0;
async function sync(request, commands) {
  const res = await request.post(`${base}/api/v1/sync`, {
    data: { commands: commands.map((c) => ({ uuid: `shot-${Date.now()}-${seq++}`, ...c })) },
  });
  const body = await res.json();
  for (const [k, v] of Object.entries(body.syncStatus))
    if (v !== 'ok') throw new Error(`${k}: ${JSON.stringify(v)}`);
  return body.tempIdMapping;
}

async function seed(request) {
  await request.post(`${base}/api/v1/data/wipe`, { data: { confirm: 'delete everything' } });
  const ids = await sync(request, [
    { type: 'project_add', tempId: 'home', args: { name: 'Home', color: 'teal' } },
    {
      type: 'project_add',
      tempId: 'work',
      args: { name: 'Studio launch', color: 'grape', viewStyle: 'board' },
    },
    { type: 'project_add', tempId: 'garden', args: { name: 'Garden', color: 'lime_green' } },
    { type: 'project_add', tempId: 'trip', args: { name: 'Lisbon trip', color: 'orange' } },
    { type: 'label_add', args: { name: 'errand', color: 'orange' } },
    { type: 'label_add', args: { name: 'deep-work', color: 'violet' } },
    { type: 'label_add', args: { name: 'calls', color: 'sky_blue' } },
    { type: 'settings_update', args: { timezone: tz, dailyGoal: 6 } },
  ]);
  const s = await sync(request, [
    { type: 'section_add', tempId: 'todo', args: { name: 'To do', projectId: ids.work } },
    { type: 'section_add', tempId: 'doing', args: { name: 'In progress', projectId: ids.work } },
    { type: 'section_add', tempId: 'review', args: { name: 'Review', projectId: ids.work } },
    { type: 'section_add', tempId: 'done', args: { name: 'Shipped', projectId: ids.work } },
  ]);
  const t = (content, args = {}) => ({ type: 'task_add', args: { content, ...args } });
  await sync(request, [
    t('Renew passport photos', { projectId: ids.trip, due: due(-1), priority: 2, labels: ['errand'] }),
    t('Water the tomato seedlings', {
      projectId: ids.garden,
      due: due(0, '08:00', 'every day at 8am', true),
    }),
    t('Draft the launch announcement', {
      projectId: ids.work,
      sectionId: s.doing,
      due: due(0, '10:00'),
      priority: 1,
      labels: ['deep-work'],
      duration: { amount: 90, unit: 'minute' },
    }),
    t('Call the landlord about the boiler', {
      projectId: ids.home,
      due: due(0, '13:30'),
      priority: 2,
      labels: ['calls'],
    }),
    t('Pick up dry cleaning', { projectId: ids.home, due: due(0), labels: ['errand'] }),
    t('Book the tram tour', { projectId: ids.trip, due: due(0, '17:00'), priority: 3 }),
    t('Weekly review', { due: due(0, '18:00', 'every fri at 6pm', true), priority: 3 }),
    t('Prune the roses', { projectId: ids.garden, due: due(1) }),
    t('Pay the electricity bill', {
      projectId: ids.home,
      due: due(2),
      priority: 1,
      deadline: { date: day(4) },
    }),
    t('Pack the camera charger', { projectId: ids.trip, due: due(5) }),
    t('Collect three customer quotes', { projectId: ids.work, labels: ['calls'] }),
    t('Sketch the onboarding flow', {
      projectId: ids.work,
      sectionId: s.todo,
      priority: 2,
      labels: ['deep-work'],
    }),
    t('Pick the pricing page photos', { projectId: ids.work, sectionId: s.todo, due: due(3) }),
    t('Write the FAQ', { projectId: ids.work, sectionId: s.todo, due: due(4), priority: 3 }),
    t('Record the demo video', { projectId: ids.work, sectionId: s.doing, due: due(1), priority: 2 }),
    t('Proofread the press kit', { projectId: ids.work, sectionId: s.review, due: due(2) }),
    t('Check the signup emails', { projectId: ids.work, sectionId: s.review, labels: ['calls'] }),
    t('Logo and colours', { projectId: ids.work, sectionId: s.done }),
    t('Landing page copy', { projectId: ids.work, sectionId: s.done }),
  ]);
  return { ...ids, ...s };
}

const browser = await chromium.launch();
async function shot(name, { mode = 'light', viewport, device, path: url, before }) {
  const ctx = await browser.newContext({
    ...(device ?? {}),
    ...(viewport ? { viewport, deviceScaleFactor: 2 } : {}),
    timezoneId: tz,
    colorScheme: mode,
  });
  const page = await ctx.newPage();
  await page.goto(`${base}${url}`);
  await page.locator('.sync-status:has-text("Synced"), .sync-status').first().waitFor();
  await page.waitForTimeout(1500);
  if (before) await before(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 82 });
  await ctx.close();
  console.log('saved', name);
}

const setup = await browser.newContext();
const ids = await seed(setup.request);
await setup.close();

const desk = { width: 1280, height: 800 };
const wide = { width: 1600, height: 900 };
await shot('today-light', { viewport: desk, path: '/app/today' });
await shot('today-dark', { viewport: desk, mode: 'dark', path: '/app/today' });
await shot('board-dark', { viewport: wide, mode: 'dark', path: `/app/project/${ids.work}` });
await shot('board-light', { viewport: wide, path: `/app/project/${ids.work}` });
await shot('quickadd-light', {
  viewport: desk,
  path: '/app/today',
  before: async (page) => {
    await page.keyboard.press('q');
    await page.keyboard.type('Dentist checkup next tue 9am #Home p2 %calls !1hb ', { delay: 15 });
  },
});
await shot('quickadd-dark', {
  viewport: desk,
  mode: 'dark',
  path: '/app/today',
  before: async (page) => {
    await page.keyboard.press('q');
    await page.keyboard.type('Dentist checkup next tue 9am #Home p2 %calls !1hb ', { delay: 15 });
  },
});
await shot('phone-light', { viewport: { width: 390, height: 844 }, path: '/app/today' });
await shot('phone-dark', { viewport: { width: 390, height: 844 }, mode: 'dark', path: '/app/today' });
await shot('upcoming-light', { viewport: desk, path: '/app/upcoming' });
await shot('upcoming-dark', { viewport: desk, mode: 'dark', path: '/app/upcoming' });
await browser.close();
