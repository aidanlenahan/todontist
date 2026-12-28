import { expect, type Page } from '@playwright/test';

export interface Command {
  type: string;
  args: Record<string, unknown>;
  tempId?: string;
}

/** Sends commands straight to the server (setup that isn't what the test is about). */
export async function sync(page: Page, commands: Command[]): Promise<Record<string, string>> {
  const res = await page.request.post('/api/v1/sync', {
    data: { commands: commands.map((c, i) => ({ uuid: `${Date.now()}-${i}-${Math.random()}`, ...c })) },
  });
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as {
    syncStatus: Record<string, unknown>;
    tempIdMapping: Record<string, string>;
  };
  for (const s of Object.values(body.syncStatus)) expect(s).toBe('ok');
  return body.tempIdMapping;
}

/** The server's view of all data (to check what really got saved). */
export async function serverState(page: Page) {
  const res = await page.request.post('/api/v1/sync', { data: { syncToken: '*', commands: [] } });
  return (await res.json()) as {
    tasks: {
      id: string;
      content: string;
      due: { date: string } | null;
      checked: boolean;
      priority: number;
      labels: string[];
      sectionId: string | null;
      orderKey: string;
      projectId: string;
      parentId: string | null;
    }[];
    projects: { id: string; name: string; isInbox: boolean }[];
    sections: { id: string; name: string; projectId: string }[];
  };
}

/** Wipes all data (an empty Inbox remains) and opens the app. */
export async function freshStart(page: Page, path = '/app/inbox') {
  const res = await page.request.post('/api/v1/data/wipe', { data: { confirm: 'delete everything' } });
  expect(res.ok()).toBe(true);
  await page.goto(path);
  await expect(page.locator('.sync-status')).toBeVisible();
  await expect(page.locator('.sync-status')).toContainText('Synced');
}

export const taskNames = (page: Page) => page.locator('#main .task-content');

/** Local date (YYYY-MM-DD) n days from today in the test's time zone. */
export function day(n = 0): string {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The browser's own notes about requests that failed or were cut off. The last one is what WebKit says
// when a reload interrupts a sync; it reports it as a page error.
const NETWORK_NOISE =
  /Cross-Origin|Origin-Agent|Failed to load resource|ERR_INTERNET_DISCONNECTED|due to access control checks/;

/** Collects page errors; call check() at the end of a test. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  const add = (text: string) => {
    if (!NETWORK_NOISE.test(text)) errors.push(text);
  };
  page.on('pageerror', (e) => add(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') add(m.text());
  });
  return { check: () => expect(errors).toEqual([]) };
}
