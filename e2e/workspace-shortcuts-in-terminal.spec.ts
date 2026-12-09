import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, seedSandbox, splashGone, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The Workspace's shortcuts, pressed in a working terminal (board 7 of the design review, `7-le-workspace.html`,
 * piece 1). The Workspace listens on window (TerminalsView/hooks/useTerminalKeyboard.ts), after xterm, and xterm 5.3
 * turned Ctrl+3 into Escape and Ctrl+Tab into a Tab, sent them to the CLI and stopped the event: Claude Code's turn
 * was interrupted, and no panel or tab moved. The terminal's key handler (src/lib/terminal-keys.ts,
 * workspaceShortcut) now hands them to the window.
 *
 * The real app on a sandbox HOME, its Dashboard with two tabs of the Workspace seeded the way it keeps them
 * (localStorage `terminals-tab-manager`): Main with Atlas, Birch and Cedar, Second with Birch again (the launch's
 * auto start runs the tab on screen only, so Second holds an agent already running). Each agent's CLI is a recorder:
 * raw mode, no echo, every byte it receives appended to its own file.
 *   1. the focus in Atlas's terminal, the key of panel 3 (Ctrl+3 on macOS and Linux, Alt+3 on Windows): Cedar's
 *      terminal takes the focus, and Atlas's CLI receives nothing;
 *   2. the focus in Atlas's terminal again, Ctrl+Tab: the Workspace shows Second, and Atlas's CLI receives nothing;
 *   3. the control: Escape in Birch's terminal, on Second, reaches Birch's CLI, so the keys still go to the program
 *      and "nothing" above means something (Escape stays the program's, the owner's decision 2 on board 5);
 *   4. no uncaught page error.
 *
 * Red on 58f2863b44 (main, before the change) at step 1 on macOS and Linux: Atlas's CLI receives Escape (0x1b) and the
 * focus stays; and at step 2 on every platform: Atlas's CLI receives a Tab and the tab stays Main.
 *
 * The artefact: a screenshot per step and values.json (the bytes each CLI received at each step, the tab, where the
 * focus was). Re-run:
 *   npx tsc -p electron/tsconfig.json && npx playwright test e2e/workspace-shortcuts-in-terminal.spec.ts
 */

const AGENTS = [
  { id: 'ws-atlas', name: 'Atlas' },
  { id: 'ws-birch', name: 'Birch' },
  { id: 'ws-cedar', name: 'Cedar' },
];
const TABS = {
  customTabs: [
    { id: 'ws-tab-main', name: 'Main', agentIds: ['ws-atlas', 'ws-birch', 'ws-cedar'], layout: '2x2' },
    { id: 'ws-tab-second', name: 'Second', agentIds: ['ws-birch'], layout: '2x2' },
  ],
  activeTab: { type: 'custom', tabId: 'ws-tab-main' },
};

/** Raw mode, no echo, every byte received appended to `<dir>/<agent id>.bin`. */
function recorder(dir: string): string {
  return `const fs = require('fs');
const id = process.env.CLAUDE_AGENT_ID || 'unknown';
const log = require('path').join(${JSON.stringify(dir)}, id + '.bin');
fs.appendFileSync(log, '');
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', chunk => fs.appendFileSync(log, chunk));
process.stdout.write('recorder ready for ' + id + '\\r\\n');
`;
}

const onWindows = process.platform === 'win32';
/** The key of panel `digit` on this platform: Ctrl on macOS and Linux, Alt on Windows (Ctrl+digit is a page there). */
const panelKey = (digit: string) => `${onWindows ? 'Alt' : 'Control'}+${digit}`;

test('the workspace\'s shortcuts act from inside a working terminal, and its cli receives none of them', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-ws-keys-'));
  seedSandbox(home);
  const project = path.join(home, 'projects', 'tars');
  const received = path.join(home, 'received');
  fs.mkdirSync(received, { recursive: true });
  const cli = writeNodeCli(path.join(home, 'recorder.cjs'), recorder(received));
  // Idle and without a terminal: the board's auto start runs each through its own CLI path when its panel mounts.
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), JSON.stringify(AGENTS.map(a => ({
    id: a.id, name: a.name, character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: cli,
    createdAt: '2026-12-06T08:00:00.000Z', lastActivity: '2026-12-06T08:00:00.000Z',
  })), null, 2));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31539), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = { platform: process.platform, panelKey: panelKey('3') };
  const logOf = (id: string) => path.join(received, `${id}.bin`);
  const bytes = (id: string) => (fs.existsSync(logOf(id)) ? fs.readFileSync(logOf(id)) : Buffer.alloc(0));
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    // The two tabs, written while no Workspace is mounted to write its own over them.
    await page.goto(`${DEV_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    await page.evaluate(tabs => localStorage.setItem('terminals-tab-manager', JSON.stringify(tabs)), TABS);
    await page.goto(`${DEV_URL}/`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);

    const atlas = await screenOf(page, 'Atlas');
    for (const a of AGENTS) {
      await expect((await screenOf(page, a.name)).locator('.xterm-rows')).toContainText(`recorder ready for ${a.id}`, { timeout: 60_000 });
    }

    /** What `id`'s CLI receives during `gesture`: the bytes that came, or none within two seconds. */
    const receivedDuring = async (id: string, gesture: () => Promise<void>) => {
      const before = bytes(id).length;
      await gesture();
      const until = Date.now() + 2_000;
      while (bytes(id).length === before && Date.now() < until) await page.waitForTimeout(50);
      for (let last = -1; bytes(id).length !== last;) {
        last = bytes(id).length;
        await page.waitForTimeout(300);
      }
      return bytes(id).subarray(before).toString('latin1');
    };

    /** `read` once it answers `want`, or what it answers after ten seconds: a red build is read to its end. */
    const settled = async <T,>(read: () => Promise<T>, want: T) => {
      const until = Date.now() + 10_000;
      let value = await read();
      while (value !== want && Date.now() < until) {
        await page.waitForTimeout(100);
        value = await read();
      }
      return value;
    };
    const activeTab = () => page.evaluate(() => JSON.parse(localStorage.getItem('terminals-tab-manager') ?? '{}').activeTab?.tabId ?? null);

    // 1. The key of panel 3, from inside Atlas's terminal. Soft from here: a red build reports every step.
    await atlas.click();
    await expect.poll(() => focusedTerminal(page), { timeout: 10_000 }).toBe(await indexOf(page, 'Atlas'));
    await stepShot(page, '01-focus-in-atlas');
    const toPanel3 = await receivedDuring('ws-atlas', () => page.keyboard.press(panelKey('3')));
    const cedar = await indexOf(page, 'Cedar');
    const focusAfterPanel3 = await settled(() => focusedTerminal(page), cedar);
    seen.panel3 = { atlasReceived: JSON.stringify(toPanel3), focus: focusAfterPanel3, cedar, atlas: await indexOf(page, 'Atlas') };
    recordValues(seen);
    expect.soft(toPanel3, 'Atlas\'s CLI receives nothing for the panel key').toBe('');
    expect.soft(focusAfterPanel3, 'the focus in Cedar\'s terminal').toBe(cedar);
    await stepShot(page, '02-panel-3-focused');

    // 2. Ctrl+Tab, from inside Atlas's terminal.
    await atlas.click();
    await expect.poll(() => focusedTerminal(page), { timeout: 10_000 }).toBe(await indexOf(page, 'Atlas'));
    const toNextTab = await receivedDuring('ws-atlas', () => page.keyboard.press('Control+Tab'));
    const tabAfter = await settled(activeTab, 'ws-tab-second');
    seen.nextTab = { atlasReceived: JSON.stringify(toNextTab), activeTab: tabAfter };
    recordValues(seen);
    expect.soft(toNextTab, 'Atlas\'s CLI receives nothing for Ctrl+Tab').toBe('');
    expect.soft(tabAfter, 'the Workspace on Second').toBe('ws-tab-second');
    // Main's panels gone (on Second, Atlas has none), then Birch's terminal mounted again, handed its screen.
    if (tabAfter === 'ws-tab-second') await expect.poll(() => indexOf(page, 'Atlas'), { timeout: 15_000 }).toBe(-1);
    const birch = await screenOf(page, 'Birch');
    await expect(birch.locator('.xterm-rows')).toContainText('recorder ready for ws-birch', { timeout: 60_000 });
    await stepShot(page, '03-second-tab');

    // 3. The control: Escape is the program's.
    await birch.click();
    await expect.poll(() => focusedTerminal(page), { timeout: 10_000 }).toBe(await indexOf(page, 'Birch'));
    const escape = await receivedDuring('ws-birch', () => page.keyboard.press('Escape'));
    seen.escape = { birchReceived: JSON.stringify(escape) };
    recordValues(seen);
    expect(escape, 'Escape reaches Birch\'s CLI').toBe('\x1b');

    // 4. No page error.
    seen.pageErrors = pageErrors;
    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});

/** The index among the page's terminals of the one whose panel shows `agentName`, or -1. */
async function indexOf(page: Page, agentName: string): Promise<number> {
  return page.locator('.xterm').evaluateAll((terminals, name) => terminals.findIndex(terminal => {
    let panel = terminal.parentElement;
    while (panel && !panel.querySelector('button[aria-label="Panel actions"]')) panel = panel.parentElement;
    return !!panel && (panel.textContent ?? '').includes(name);
  }), agentName);
}

async function screenOf(page: Page, agentName: string): Promise<Locator> {
  await expect.poll(() => indexOf(page, agentName), { timeout: 60_000, message: `the panel of ${agentName}` }).toBeGreaterThanOrEqual(0);
  return page.locator('.xterm').nth(await indexOf(page, agentName)).locator('.xterm-screen');
}

/** The index among the page's terminals of the one that holds the focus, or -1. */
function focusedTerminal(page: Page): Promise<number> {
  return page.evaluate(() => {
    const terminal = document.activeElement?.closest('.xterm');
    return terminal ? [...document.querySelectorAll('.xterm')].indexOf(terminal) : -1;
  });
}
