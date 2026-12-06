import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A project's page and where its links lead (board 20 of the design review,
 * gaps 4 and 8). Two projects with an agent each; lantern has a chat, harbor
 * none. lantern sorts second, so a link that leads to the Workspace as it
 * opens by itself lands on harbor, not on lantern.
 *
 * How it can fail, written before the code:
 * 1. "Open terminals" (in the head) or "Open the Workspace" (in its panel)
 *    leads to /, the Workspace on whatever tab it opens on, not on this
 *    project's terminals: the active tab is not lantern's, or harbor's agent
 *    shows instead of lantern's;
 * 2. "Open the room" leads to /chat on Hermes, the room of every project, not
 *    on lantern's room;
 * 3. the links are not links (a screen reader is not told where they go), or
 *    are hand-made boxes of their own height: "Open terminals" is not the
 *    height of "New chat in" beside it, which is ui's Button;
 * 4. a project with no chat says "0 open, 0 snoozed, 0 settled"; or a
 *    project with chats no longer counts them;
 * 5. a page error on the way;
 * 6. the ask stays in the address once read: a reload, or Back to it, opens
 *    the asked project again over the tab the user chose since;
 * 7. an asked room that is not among the rooms at their first read stays
 *    asked, and the Chat page jumps to it whenever it appears later.
 * The artefact: values.json (each link's href, the URL and the tab or room it
 * opened on, the heights, the counts) and a screenshot at each step.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const TABS_KEY = 'terminals-tab-manager';

test('a project\'s page opens its own terminals and room, with ui\'s links, and counts no chats as nothing', async () => {
  test.setTimeout(300_000);
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-project-links-'));
  const home = process.platform === 'win32' ? fs.realpathSync(made) : made;
  const harbor = path.join(home, 'projects', 'harbor');
  const lantern = path.join(home, 'projects', 'lantern');
  fs.mkdirSync(harbor, { recursive: true });
  fs.mkdirSync(lantern, { recursive: true });
  const agent = (id: string, name: string, projectPath: string) => ({
    id, name, character: 'robot', provider: 'claude', model: 'claude-sonnet-5', status: 'stopped', role: 'worker',
    projectPath, skills: [], lastActivity: '2026-12-01T10:00:00.000Z',
  });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('hb1', 'Dockhand', harbor), agent('ln1', 'Wickkeeper', lantern)]));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([harbor, lantern]));
  const at = '2026-12-01T10:00:00.000Z';
  fs.writeFileSync(path.join(dir, 'chats.json'), JSON.stringify({ version: 1, numbers: { [lantern]: 1 }, chats: [{
    id: '1a7e2b00-0000-4000-8000-000000000001', projectPath: lantern, number: 1, title: 'Trim the wicks', titleSource: 'user',
    runnerId: 'ln1', sessionIds: [], pinned: false, snoozedUntil: null, settledAt: null, inbox: false,
    createdAt: at, updatedAt: at, lastActivityAt: at,
  }] }));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = {};
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31595), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    const projectPage = async (p: string) => {
      await page.goto(`${DEV_URL}/project?path=${encodeURIComponent(p)}`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 90_000 });
      await expect(page.getByRole('heading', { name: path.basename(p), exact: true })).toBeVisible({ timeout: 60_000 });
    };
    const counts = page.getByText(/\d+ open, \d+ snoozed, \d+ settled/);

    // 4: harbor has no chat, and says no count.
    await projectPage(harbor);
    await expect(page.getByText('No open chat in harbor.')).toBeVisible();
    await expect(counts).toHaveCount(0);
    seen.harborCounts = await counts.count();
    await stepShot(page, '01-harbor-no-chat');

    // 4: lantern has one, and counts it.
    await projectPage(lantern);
    await expect(counts).toHaveText('1 open, 0 snoozed, 0 settled', { timeout: 30_000 });
    seen.lanternCounts = await counts.textContent();

    // 3: links, the height of ui's Button beside them.
    const terminals = page.getByRole('link', { name: 'Open terminals' });
    const workspace = page.getByRole('link', { name: 'Open the Workspace' });
    const room = page.getByRole('link', { name: 'Open the room' });
    seen.hrefs = {
      terminals: await terminals.getAttribute('href'),
      workspace: await workspace.getAttribute('href'),
      room: await room.getAttribute('href'),
    };
    const height = async (l: import('@playwright/test').Locator) => (await l.boundingBox())?.height ?? null;
    seen.heights = {
      terminals: await height(terminals),
      newChat: await height(page.getByRole('button', { name: /^New chat in lantern/ })),
    };
    const heights = seen.heights as { terminals: number; newChat: number };
    expect(heights.terminals).toBe(heights.newChat);
    await stepShot(page, '02-lantern');

    // 1: each terminals link opens the Workspace on lantern's tab, by the keyboard.
    const activeTab = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null')?.activeTab ?? null, TABS_KEY);
    const opened: Record<string, unknown> = {};
    for (const [label, link] of [['terminals', terminals], ['workspace', workspace]] as const) {
      await projectPage(lantern);
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toBeVisible({ timeout: 60_000 });
      await expect.poll(activeTab, { timeout: 30_000 }).toEqual({ type: 'project', projectPath: lantern });
      await expect(page.getByText('Wickkeeper').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('Dockhand')).toHaveCount(0);
      // 6. Read once, the ask leaves the address.
      await expect.poll(() => new URL(page.url()).search, { timeout: 30_000 }).toBe('');
      opened[label] = { url: page.url(), tab: await activeTab() };
      if (label === 'terminals') await stepShot(page, '03-workspace-on-lantern');
      // Leave the Workspace on harbor, so the next link must move it.
      await page.evaluate(({ key, p }) => {
        const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
        localStorage.setItem(key, JSON.stringify({ ...saved, activeTab: { type: 'project', projectPath: p } }));
      }, { key: TABS_KEY, p: harbor });
    }
    seen.opened = opened;

    // 6. The tab is harbor's now, the user's choice: a reload keeps it.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Workspace', exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Dockhand').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Wickkeeper')).toHaveCount(0);
    seen.afterReload = { url: page.url(), tab: await activeTab() };
    expect(seen.afterReload).toEqual({ url: expect.not.stringContaining('project='), tab: { type: 'project', projectPath: harbor } });

    // 2: the room link opens the Chat page on lantern's room.
    await projectPage(lantern);
    await room.focus();
    await page.keyboard.press('Enter');
    const current = page.locator('[aria-current="true"]').filter({ hasText: 'lantern' });
    // The room of every project is the Hermes row (chat/page.tsx, hermesItem).
    const hermesCurrent = page.locator('[aria-current="true"]').filter({ hasText: /^\s*Hermes/ });
    await expect(current).toHaveCount(1, { timeout: 60_000 });
    await expect(hermesCurrent).toHaveCount(0);
    // 6. And the room's ask leaves the address once read.
    await expect.poll(() => new URL(page.url()).search, { timeout: 30_000 }).toBe('');
    seen.room = { url: page.url(), current: (await current.textContent())?.trim().slice(0, 60) };
    await stepShot(page, '04-room-lantern');

    // 7. A room that is not one at the first read of the rooms: dropped, the address bare, Hermes kept.
    const nowhere = path.join(home, 'projects', 'nowhere');
    await page.goto(`${DEV_URL}/chat?room=${encodeURIComponent(`project:${nowhere}`)}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 90_000 });
    await expect(hermesCurrent).toHaveCount(1, { timeout: 60_000 });
    await expect.poll(() => new URL(page.url()).search, { timeout: 30_000 }).toBe('');
    seen.absentRoom = { url: page.url() };

    // 5.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
