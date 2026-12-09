import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, splashGone, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Board 1 of the design review ("les pieces"), its five code blocks, in the
 * real app: what a keyboard and a screen reader meet. The unit suite proves
 * each primitive (__tests__/components/field-names, disabled-reachable,
 * listbox-focus, menu-keys); this spec proves the app wires them.
 *
 * The real app, a sandbox with no agent and no project:
 * 1. the sidebar's New chat, which cannot act with no orchestrator, is found
 *    by Tab after Add a project, says it is unavailable and why, and Enter on
 *    it goes nowhere;
 * 2. More, opened from the keyboard, takes the focus on Projects, its arrows
 *    go round, End and Home reach its ends, and Escape gives the focus back
 *    to More;
 * 3. in Settings, General, Terminal, the font size picker opened from the
 *    keyboard takes the focus into its list, which names its highlighted row
 *    (aria-activedescendant), the current size first; Down names the next;
 *    Escape gives the focus back to the trigger with no change;
 * 4. every switch of the Settings sections that hold one has a name;
 * 5. in Settings, Integrations, Slack, the Channel field is named by its row's
 *    label and described by its hint, where its placeholder named it.
 *
 * And board 2 ("coquille et navigation"), its code, in the same sandbox, which
 * has never opened What's New and holds a chats.json of a newer Tars:
 * 6. More's name says What's New has something new, as its dot does, and so
 *    does What's New's row; the menu comes after More in the document;
 * 7. "/" puts the focus in Search chats, which says its shortcut, and its box
 *    takes the accent border, transparent at rest, without moving;
 * 8. the chats file Tars could not read is read out (role alert) in the main
 *    process's sentence, and drawn nowhere.
 *
 * Seen red on the build before the change (QA: run it on feat/b-chat at
 * 3690e9d3ed, the base of this PR): 1 (the disabled attribute takes New chat
 * out of the Tab order), 2 (the focus stays on More), 3 (the focus stays on
 * the trigger and nothing names a row), 4 (24 switches had no name), 5 (the
 * field's name is "not connected yet"), 6 (More is only "More", and its menu
 * comes before it), 7 (the box keeps no border), 8 (no alert).
 *
 * The artefact: a screenshot per state and values.json with what each read.
 */

const SECTIONS_WITH_SWITCHES: Array<[group: string, child: string]> = [
  ['General', 'Notifications'],
  ['General', 'System'],
  ['AI & Providers', 'Providers'],
  ['Integrations', 'Slack'],
  ['Integrations', 'Discord'],
  ['Integrations', 'X (Twitter)'],
  ['Integrations', 'Google Workspace'],
  ['Extensions', 'Tasmania'],
  ['Workspace', 'Git'],
  ['Workspace', 'Memory Backends'],
];

test('the pieces from the keyboard: New chat found and explained, More and a picker take the focus, every switch and the Channel field named, the search focus drawn, More and a chats problem said', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-a11y-pieces-'));
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), '[]');
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  // A newer Tars's chats file: left as it is, and reported as useChats' problem (electron/services/chats.ts).
  fs.writeFileSync(path.join(dir, 'chats.json'), JSON.stringify({ version: 999 }));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31446), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/chats`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar.getByRole('navigation', { name: 'Main menu' })).toBeVisible({ timeout: 90_000 });

    // 1. New chat: found by Tab, unavailable, and why.
    const newChat = sidebar.getByRole('button', { name: 'New chat' });
    await expect(newChat).toBeDisabled();
    await expect(newChat).toHaveAttribute('aria-disabled', 'true');
    expect(await newChat.evaluate(el => el.hasAttribute('disabled'))).toBe(false);
    await expect(newChat).toHaveAccessibleDescription('A chat is with the orchestrator of a project, and no project has one yet.');
    await sidebar.getByRole('button', { name: 'Add a project' }).focus();
    await page.keyboard.press('Tab');
    await expect(newChat).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/chats\/?$/);
    seen.newChat = {
      ariaDisabled: await newChat.getAttribute('aria-disabled'),
      describedBy: await newChat.getAttribute('aria-describedby'),
      focusedByTab: true,
      urlAfterEnter: page.url().replace(DEV_URL, ''),
    };
    await stepShot(page, '01-new-chat-focused');

    // 8. The chats file Tars could not read, read out and drawn nowhere.
    const alert = sidebar.getByRole('alert');
    await expect(alert).toHaveText(/^chats\.json was written by a newer Tars \(version 999\)/, { timeout: 30_000 });
    const alertBox = await alert.boundingBox();
    expect(alertBox && alertBox.width <= 1 && alertBox.height <= 1, 'the alert takes no room on the page').toBe(true);
    seen.chatsProblemAlert = await alert.innerText();

    // 6. More's name says what its dot says, and its menu comes after it.
    const moreButton = sidebar.getByRole('button', { name: 'More' });
    await expect(moreButton).toHaveAccessibleName("More, What's New has something new");
    seen.moreName = await moreButton.getAttribute('aria-label');

    // 2. More from the keyboard.
    await moreButton.focus();
    await page.keyboard.press('Enter');
    const more = page.getByRole('menu', { name: 'More' });
    await expect(more).toBeVisible();
    seen.menuAfterButton = await moreButton.evaluate(button => {
      const menu = document.querySelector('[role="menu"][aria-label="More"]');
      return !!menu && !!(button.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(seen.menuAfterButton, 'the menu comes after More in the document').toBe(true);
    const item = (name: string) => more.getByRole('menuitem', { name, exact: true });
    await expect(item("What's New, something new")).toBeVisible();
    await expect(item('Projects')).toBeFocused();
    const walk: string[] = [];
    const focusedText = async () => ((await page.evaluate(() => document.activeElement?.textContent ?? '')) || '').trim();
    walk.push(await focusedText());
    await page.keyboard.press('ArrowDown');
    await expect(item('Agents')).toBeFocused();
    walk.push(await focusedText());
    await page.keyboard.press('End');
    await expect(item("What's New, something new")).toBeFocused();
    walk.push(await focusedText());
    await page.keyboard.press('ArrowDown');
    await expect(item('Projects')).toBeFocused();
    walk.push(await focusedText());
    await page.keyboard.press('ArrowUp');
    await expect(item("What's New, something new")).toBeFocused();
    await page.keyboard.press('Home');
    await expect(item('Projects')).toBeFocused();
    await stepShot(page, '02-more-from-the-keyboard');
    await page.keyboard.press('Escape');
    await expect(more).toHaveCount(0);
    await expect(moreButton).toBeFocused();
    seen.moreWalk = walk;

    // 7. "/" into Search chats: its shortcut said, its focus drawn, nothing moved.
    const search = sidebar.getByRole('searchbox', { name: 'Search chats' });
    await expect(search).toHaveAttribute('aria-keyshortcuts', '/');
    const searchBox = search.locator('xpath=ancestor::label[1]');
    const look = () => searchBox.evaluate(el => {
      const r = el.getBoundingClientRect();
      const field = (el.querySelector('input') as HTMLElement).getBoundingClientRect();
      return { border: getComputedStyle(el).borderTopColor, box: [r.x, r.y, r.width, r.height], field: [field.x, field.y, field.width, field.height] };
    });
    const atRest = await look();
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    const focused = await look();
    seen.search = { atRest, focused };
    expect(atRest.border, 'no border at rest').toBe('rgba(0, 0, 0, 0)');
    expect(focused.border, 'the accent border on focus').not.toBe(atRest.border);
    expect(focused.box, 'the box does not move').toEqual(atRest.box);
    expect(focused.field, 'the field does not move').toEqual(atRest.field);
    await stepShot(page, '02b-search-focused');
    await page.keyboard.press('Escape');

    // 3. A picker in Settings, from the keyboard.
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    const nav = page.getByTestId('settings-nav');
    const openSection = async (group: string, child: string) => {
      for (const text of [group, child]) {
        const target = nav.getByText(text, { exact: true }).first();
        await target.waitFor({ state: 'visible', timeout: 30_000 });
        await target.click();
      }
      await page.waitForTimeout(400);
    };
    await openSection('General', 'Terminal');
    const fontSize = page.getByRole('button', { name: 'Terminal font size' });
    await expect(fontSize).toBeVisible({ timeout: 30_000 });
    const before = (await fontSize.innerText()).trim();
    await fontSize.focus();
    await page.keyboard.press('Enter');
    const list = page.getByRole('listbox', { name: 'Terminal font size' });
    await expect(list).toBeFocused();
    await expect(fontSize).toHaveAttribute('aria-expanded', 'true');
    const named = async () => {
      const id = await list.getAttribute('aria-activedescendant');
      expect(id, 'the list names its highlighted row').toBeTruthy();
      const row = page.locator(`[id="${id}"]`);
      await expect(row).toHaveAttribute('role', 'option');
      return (await row.innerText()).trim();
    };
    const first = await named();
    expect(first).toBe(before);
    await page.keyboard.press('ArrowDown');
    const second = await named();
    expect(Number(second)).toBe(Number(first) + 1);
    await stepShot(page, '03-font-size-list-focused');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(fontSize).toBeFocused();
    expect((await fontSize.innerText()).trim()).toBe(before);
    seen.fontSize = { current: before, namedOnOpen: first, namedAfterDown: second };

    // 4. Every switch has a name.
    const switches: Record<string, string[]> = {};
    const unnamed: string[] = [];
    for (const [group, child] of SECTIONS_WITH_SWITCHES) {
      await openSection(group, child);
      const lines = (await page.locator('body').ariaSnapshot()).split('\n').filter(l => /- switch\b/.test(l));
      switches[`${group} > ${child}`] = lines.map(l => l.trim());
      for (const line of lines) if (!/- switch "[^"]+"/.test(line)) unnamed.push(`${group} > ${child}: ${line.trim()}`);
    }
    seen.switches = switches;
    seen.unnamedSwitches = unnamed;
    const total = Object.values(switches).reduce((n, l) => n + l.length, 0);
    seen.switchCount = total;
    expect(total, 'switches read across the sections').toBeGreaterThanOrEqual(15);
    expect(unnamed, 'every switch has a name').toEqual([]);

    // 5. A field named by its row.
    await openSection('Integrations', 'Slack');
    const channel = page.getByRole('textbox', { name: 'Channel', exact: true });
    await expect(channel).toBeVisible();
    await expect(channel).toHaveAccessibleDescription('Auto-detected when you mention the bot or DM it.');
    seen.channel = { labelledBy: await channel.getAttribute('aria-labelledby'), describedBy: await channel.getAttribute('aria-describedby') };
    await stepShot(page, '04-slack-channel-named');

    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  }
});
