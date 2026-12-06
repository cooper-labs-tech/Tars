import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The Logs search and its agent list, as a screen reader and the keyboard meet
 * them (board 19 of the design review, gaps 2, 3 and 5):
 *
 * How it can fail, written before the code:
 * 1. the search field has no name, only a placeholder: no textbox is found
 *    by the name "Search the logs";
 * 2. the placeholder is still an example that reads like a typed search;
 * 3. the field drops its focus mark: focused, its border is the same as at
 *    rest, or not the accent every other field takes (it was the accent at
 *    40 %, with the outline removed);
 * 4. a query of the regex shape that is not a valid regex (`/[/`) is searched
 *    as text without a word: nothing with the status role says "Not a valid
 *    regex, searched as text.";
 * 5. that sentence stays once the query is a valid regex, or shows for a
 *    plain query, or the valid regex finds nothing in what the agent wrote;
 * 6. the chosen agent is marked by its colour only: no aria-pressed, or both
 *    agents read as pressed, or the one chosen does not;
 * 7. a page error on the way.
 * The artefact: values.json (the field's border at rest, focused, and the
 * accent's; the status text after each query; the pressed state of each
 * agent) and a screenshot at each step.
 */

const SPLASH = 'div.fixed.inset-0.z-\\[200\\]';
const NOTICE = 'Not a valid regex, searched as text.';

/** Claude Code's folder name for a path, written out here rather than imported from the app. */
const claudeFolder = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

/** A Claude Code transcript of one assistant answer, which the Logs search reads. */
function writeTranscript(home: string, project: string, sessionId: string, text: string) {
  const dir = path.join(home, '.claude', 'projects', claudeFolder(project));
  fs.mkdirSync(dir, { recursive: true });
  const at = '2026-12-01T10:00:00.000Z';
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), [
    { type: 'user', sessionId, cwd: project, timestamp: at, uuid: `${sessionId}-u`, message: { role: 'user', content: 'seed the database' } },
    { type: 'assistant', sessionId, cwd: project, timestamp: at, uuid: `${sessionId}-a`, message: { role: 'assistant', content: [{ type: 'text', text }] } },
  ].map(line => JSON.stringify(line)).join('\n') + '\n');
}

test('the Logs search has a name and a visible focus, says when a regex is searched as text, and marks the chosen agent', async () => {
  test.setTimeout(300_000);
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-logs-search-'));
  const home = process.platform === 'win32' ? fs.realpathSync(made) : made;
  const harbor = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(harbor, { recursive: true });
  const indexer = '5b2e8c41-0d7a-4f3e-9c16-2a8f4e7d1b90';
  const reviewer = '8e7d3a12-4c5b-4e69-b0f1-7c2d9a6e3f45';
  writeTranscript(home, harbor, indexer, 'The seed failed: ECONNREFUSED 127.0.0.1:5432 while the database was starting.');
  writeTranscript(home, harbor, reviewer, 'Read the diff of the migration; nothing to change.');
  const agent = (id: string, name: string, session: string) => ({
    id, name, character: 'robot', provider: 'claude', model: 'claude-sonnet-5', status: 'stopped', role: 'worker',
    projectPath: harbor, skills: [], resumableSessionId: session, lastActivity: '2026-12-01T10:00:00.000Z',
  });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('ix1', 'Indexer', indexer), agent('rv1', 'Reviewer', reviewer)]));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([harbor]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const seen: Record<string, unknown> = {};
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31593), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/logs`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 90_000 });
    // An agent of the list, not a result row: its name ends on its chunk count.
    const pick = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}.* chunks$`) });
    await expect(pick('Indexer')).toHaveCount(1, { timeout: 60_000 });
    await expect(pick('Reviewer')).toHaveCount(1);

    // 1, 2: a name, and a short placeholder.
    const field = page.getByRole('textbox', { name: 'Search the logs' });
    await expect(field).toHaveCount(1);
    seen.placeholder = await field.getAttribute('placeholder');
    expect(seen.placeholder).toBe('Search every agent\'s output');

    // 3: focused, the field takes the accent border every field takes.
    const border = () => field.evaluate(el => getComputedStyle(el).borderTopColor);
    seen.borderAtRest = await border();
    await field.focus();
    await expect.poll(async () => field.evaluate(el => el === document.activeElement)).toBe(true);
    // The transition is the field's own; read once it has settled.
    await page.waitForTimeout(400);
    seen.borderFocused = await border();
    seen.accent = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.borderTopColor = 'var(--primary)';
      probe.style.borderTopStyle = 'solid';
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).borderTopColor;
      probe.remove();
      return color;
    });
    expect(seen.borderFocused).not.toBe(seen.borderAtRest);
    expect(seen.borderFocused).toBe(seen.accent);

    // 4: a bad regex is searched as text, and the page says so.
    const notice = page.getByRole('status').filter({ hasText: NOTICE });
    await page.keyboard.type('/[/');
    await expect(notice).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByText(/0 matches across 2 agents/)).toBeVisible({ timeout: 15_000 });
    seen.afterBadRegex = await notice.textContent();
    await stepShot(page, '01-searched-as-text');

    // 5: a valid regex finds the line, and the sentence goes; a plain query never shows it.
    await field.fill('/ECONN\\w+/');
    await expect(page.getByText(/^1 match across 2 agents/)).toBeVisible({ timeout: 15_000 });
    await expect(notice).toHaveCount(0);
    await expect(page.getByText(/ECONNREFUSED 127\.0\.0\.1:5432/)).toBeVisible();
    await stepShot(page, '02-regex-matched');
    await field.fill('econnrefused');
    await expect(page.getByText(/^1 match across 2 agents/)).toBeVisible({ timeout: 15_000 });
    await expect(notice).toHaveCount(0);
    seen.noticeAfterValid = await notice.count();

    // 6: by the keyboard, the chosen agent reads as pressed, and only it.
    await field.fill('');
    await expect(pick('Indexer')).toHaveAttribute('aria-pressed', 'false');
    await expect(pick('Reviewer')).toHaveAttribute('aria-pressed', 'false');
    await pick('Indexer').focus();
    await page.keyboard.press('Enter');
    await expect(pick('Indexer')).toHaveAttribute('aria-pressed', 'true');
    await expect(pick('Reviewer')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText(/Indexer: last \d+ lines/)).toBeVisible({ timeout: 15_000 });
    await pick('Reviewer').focus();
    await page.keyboard.press('Enter');
    await expect(pick('Reviewer')).toHaveAttribute('aria-pressed', 'true');
    await expect(pick('Indexer')).toHaveAttribute('aria-pressed', 'false');
    seen.pressed = {
      Indexer: await pick('Indexer').getAttribute('aria-pressed'),
      Reviewer: await pick('Reviewer').getAttribute('aria-pressed'),
    };
    await stepShot(page, '03-agent-chosen');

    // 7.
    seen.errors = errors;
    recordValues(seen);
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
