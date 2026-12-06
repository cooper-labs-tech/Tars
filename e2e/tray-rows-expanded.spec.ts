import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The tray panel's agent rows, as a screen reader meets them (board 22 of the
 * design review): each row is a button that opens the agent's terminal under
 * it, so it says whether it is open (aria-expanded) and which terminal it
 * opens (aria-controls).
 *
 * How it can fail, written before the code:
 * 1. a row says nothing of its state: no aria-expanded, or "true" while its
 *    terminal is closed, or "false" while it is open;
 * 2. an open row names no terminal, or names an id that is not in the page,
 *    or not the one its terminal is in;
 * 3. a closed row still names a terminal that is no longer in the page;
 * 4. opening a second row leaves the first saying it is open (one opens at a
 *    time);
 * 5. the terminal it names is not named itself, for the reader who lands in it;
 * 6. a page error on the way.
 * The artefact: values.json (each row's aria-expanded and aria-controls after
 * each key, and what the id named) and a screenshot.
 */

test('a tray row says whether its terminal is open and which one it opens', async () => {
  test.setTimeout(240_000);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-tray-rows-')));
  const harbor = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(harbor, { recursive: true });
  const agent = (id: string, name: string) => ({
    id, name, character: 'robot', provider: 'claude', model: 'claude-sonnet-5', status: 'stopped', role: 'worker',
    projectPath: harbor, skills: [], lastActivity: '2026-12-01T10:00:00.000Z',
  });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('ix1', 'Indexer'), agent('rv1', 'Reviewer')]));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([harbor]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = {};
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31601), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 420, height: 720 });
    await page.goto(`${DEV_URL}/tray-panel`, { waitUntil: 'domcontentloaded' });
    const row = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });
    await expect(row('Indexer')).toHaveCount(1, { timeout: 90_000 });
    await expect(row('Reviewer')).toHaveCount(1);

    /** A row's two attributes, and whether the id it names is in the page, with that element's name. */
    const state = (name: string) => row(name).evaluate((el) => {
      const controls = el.getAttribute('aria-controls');
      const target = controls ? document.getElementById(controls) : null;
      return {
        expanded: el.getAttribute('aria-expanded'),
        controls,
        targetInPage: !!target,
        targetName: target?.getAttribute('aria-label') ?? null,
        targetHoldsTerminal: !!target?.querySelector('.xterm, [class*="h-[380px]"]'),
      };
    });

    // 1: closed, each says so.
    seen.closed = { Indexer: await state('Indexer'), Reviewer: await state('Reviewer') };
    expect((seen.closed as Record<string, { expanded: string }>).Indexer.expanded).toBe('false');
    expect((seen.closed as Record<string, { expanded: string }>).Reviewer.expanded).toBe('false');

    // 1, 2, 5: opened by the keyboard, it says open and names its terminal, which is in the page and named.
    await row('Indexer').focus();
    await page.keyboard.press('Enter');
    await expect(row('Indexer')).toHaveAttribute('aria-expanded', 'true');
    const open = await state('Indexer');
    seen.indexerOpen = open;
    expect(open.controls).toBeTruthy();
    expect(open.targetInPage).toBe(true);
    expect(open.targetHoldsTerminal).toBe(true);
    expect(open.targetName).toBe('Indexer\'s terminal');
    await stepShot(page, '01-indexer-open');

    // 4: opening the second closes the first, and both say so.
    await row('Reviewer').focus();
    await page.keyboard.press('Enter');
    await expect(row('Reviewer')).toHaveAttribute('aria-expanded', 'true');
    await expect(row('Indexer')).toHaveAttribute('aria-expanded', 'false');
    seen.reviewerOpen = { Indexer: await state('Indexer'), Reviewer: await state('Reviewer') };
    const both = seen.reviewerOpen as Record<string, { controls: string | null; targetInPage: boolean }>;
    expect(both.Reviewer.targetInPage).toBe(true);
    expect(both.Reviewer.controls).not.toBe(open.controls);

    // 3: closed again, it names nothing that is gone.
    await page.keyboard.press('Enter');
    await expect(row('Reviewer')).toHaveAttribute('aria-expanded', 'false');
    seen.allClosed = { Indexer: await state('Indexer'), Reviewer: await state('Reviewer') };
    for (const s of Object.values(seen.allClosed as Record<string, { controls: string | null; targetInPage: boolean }>)) {
      if (s.controls) expect(s.targetInPage).toBe(true);
    }

    // 6.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
