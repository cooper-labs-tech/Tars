import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, splashGone, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The owner's inbox in the window (the mobile plan's S12): a page of the new shell's More, opened as a card above the
 * app (`Shell · chats · Inbox card` and `Inbox · states`, tars-redesign.pen). It reads #750's IPC only, `inbox.list()`
 * and `inbox.onChanged`. The real app on a sandbox HOME with the new interface on; an orchestrator stand-in writes to
 * the owner through Tars's own routes (`/api/user/ask`, `/api/telegram/send`), with Hermes on but unreachable, so what it
 * sends waits and the inbox keeps it; Tars sends a notice of its own through the relay (`tellUser`).
 *
 * Asserted:
 * 1. More lists Inbox; opened before anything is sent, the card says "Nothing for you yet";
 * 2. left open, the card shows what arrives without being opened again (it reads again at each `inbox:changed`),
 *    newest first, the same items `inbox.list()` returns, each with the time it carries;
 * 3. each item names its sender from Tars's record, apart from its text: Tars's own notice as Tars, and the
 *    orchestrator's message under the orchestrator's name, never as Tars, though a line of its text begins "Tars:"
 *    (Tars stores an agent's message as "<name>:" then its words, so the line is the second: the spec first checks
 *    that the item read holds such a line, or the check would prove nothing; QA's N1 on #752);
 * 4. the text is text: a message holding markup shows it as characters, and no element is made of it;
 * 5. a question's choices show as a list of rows, in order, with their label and line;
 * 6. More's Inbox row counts what arrived since the card was last open, and opening the card clears the count;
 * 7. /inbox opened directly, as a page of its own, shows the same items, with no page error: its first render in the
 *    window is the server's, so nothing is hydrated again (QA's D2 on #752: "none yet" on the server against "reading"
 *    in the window, a hydration error);
 * 8. no page error.
 * The artefact: values.json (the items read, the names and texts shown, the counts), the step pictures, the app's
 * trace with E2E_TRACE=on. Red before the code: More has no Inbox (step 1); at 86c934db19, step 7's page errors.
 */

const MARKUP = 'Release notes: <b>2.0.7</b> is out, the list is at the usual place.';
const AS_TARS = 'Tars: every check passed.';
const NOTICE = 'Tars: the nightly check passed.';
const LATER = 'Tars: the backup finished.';
const CHOICES = [{ label: 'Staging first', line: 'two days on staging, then the release' }, { label: 'Straight to the release' }];

/**
 * A stand-in of an orchestrator's claude: it registers its session, then, once the spec writes `go`, asks the owner a
 * question with two choices and writes to them twice, each through Tars's own routes, and writes what Tars answered.
 */
function writer(home: string): string {
  return writeNodeCli(path.join(home, 'writer.cjs'), [
    "const fs = require('fs'); const crypto = require('crypto');",
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    "const session = crypto.randomUUID();",
    `const GO = ${JSON.stringify(path.join(home, 'go'))};`,
    `const SENT = ${JSON.stringify(path.join(home, 'sent.json'))};`,
    `const CHOICES = ${JSON.stringify(CHOICES)};`,
    `const MARKUP = ${JSON.stringify(MARKUP)};`,
    `const AS_TARS = ${JSON.stringify(AS_TARS)};`,
    "const api = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify(body),",
    "}).then(async r => ({ status: r.status, body: await r.json() }));",
    "const pause = ms => new Promise(r => setTimeout(r, ms));",
    "(async () => {",
    "  process.stdout.write('writer ready\\r\\n');",
    "  await api('/api/hooks/status', { agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, status: 'idle', source: 'startup' });",
    "  while (!fs.existsSync(GO)) await pause(200);",
    "  const asked = await api('/api/user/ask', { question: 'Ship 2.0.7 to staging first?', context: 'The release gate passed.', options: CHOICES });",
    "  await pause(50);",
    "  const markup = await api('/api/telegram/send', { message: MARKUP });",
    "  await pause(50);",
    "  const asTars = await api('/api/telegram/send', { message: AS_TARS });",
    "  fs.writeFileSync(SENT, JSON.stringify({ asked, markup, asTars }));",
    "})();",
    "process.stdin.resume();",
    '',
  ].join('\n'));
}

type Item = { id: string; at: string; kind: string; project?: string; from: { kind: string; name?: string }; text: string };
const list = (page: Page) => page.evaluate(() => (window as unknown as { electronAPI: { inbox: { list(): Promise<unknown[]> } } })
  .electronAPI.inbox.list()) as Promise<Item[]>;

/** Opens More and returns its Inbox row. */
async function inboxRow(page: Page): Promise<Locator> {
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'More' }).click();
  const row = page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Inbox/ });
  await expect(row).toBeVisible();
  return row;
}

test('with the new interface on, More opens the owner\'s inbox: each item with its sender from Tars\'s record apart from its text, shown as text, a question\'s choices as rows, a count of what is new', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-new-inbox-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'projects', 'tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  // Hermes on but unreachable: what is sent waits, as when Hermes is down, and the inbox keeps it.
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', hermesRelayEnabled: true, newInterface: true,
  }));
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'orch', name: 'Release Orchestrator', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator',
    projectPath: project, skills: [], cliPath: writer(home),
    createdAt: '2026-12-03T08:00:00.000Z', lastActivity: '2026-12-03T08:00:00.000Z',
  }], null, 2));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31598), DOROTHY_E2E: '1' },
  });
  const pageErrors: string[] = [];
  const seen: Record<string, unknown> = { home };
  const keep = () => recordValues({ ...seen, pageErrors });
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/chats`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible({ timeout: 90_000 });

    // 1. More lists Inbox; the card, before anything is sent.
    const row = await inboxRow(page);
    seen.rowBefore = (await row.innerText()).trim();
    expect(seen.rowBefore).toBe('Inbox');
    await row.click();
    const card = page.getByRole('dialog', { name: 'Inbox' });
    await expect(card).toBeVisible();
    await expect(card.getByText('Nothing for you yet')).toBeVisible();
    await expect(card.getByRole('article')).toHaveCount(0);
    await stepShot(page, '01-inbox-empty');

    // 2. The orchestrator asks, then writes twice; then Tars sends a notice of its own. The card stays open.
    await page.evaluate(() => (window as unknown as { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } })
      .electronAPI.agent.start({ id: 'orch', prompt: '' }));
    fs.writeFileSync(path.join(home, 'go'), '');
    await expect.poll(() => fs.existsSync(path.join(home, 'sent.json')), { timeout: 30_000 }).toBe(true);
    seen.sent = JSON.parse(fs.readFileSync(path.join(home, 'sent.json'), 'utf8'));
    const dist = path.resolve('electron', 'dist');
    const tell = (text: string) => app.evaluate(async (_e, { dist, text }) => {
      const req = process.mainModule!.require;
      await req(`${dist}/services/hermes-relay.js`).tellUser(text);
    }, { dist, text });
    await tell(NOTICE);

    const articles = card.getByRole('article');
    await expect(articles).toHaveCount(4, { timeout: 15_000 });
    const items = await list(page);
    seen.items = items;
    seen.names = await articles.evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
    seen.times = await articles.evaluateAll(els => els.map(el => el.querySelector('time')?.getAttribute('datetime') ?? null));
    seen.texts = await articles.allInnerTexts();
    keep();
    await stepShot(page, '02-inbox-fed');

    expect(seen.sent).toMatchObject({ asked: { status: 200 }, markup: { status: 202 }, asTars: { status: 202 } });
    expect(items.map(i => [i.kind, i.from.kind])).toEqual([['report', 'tars'], ['report', 'agent'], ['report', 'agent'], ['question', 'agent']]);
    expect(seen.names).toEqual(['Tars, message', 'Release Orchestrator, message', 'Release Orchestrator, message', 'Release Orchestrator, question']);
    expect(seen.times).toEqual(items.map(i => i.at));

    // 3. The sender apart from the text: Tars's notice under Tars; the orchestrator's "Tars:" under its own name.
    // First, that the item read carries a line beginning "Tars:", or what follows would prove nothing.
    seen.asTarsLines = items[1].text.split('\n');
    expect(items[1].from).toMatchObject({ kind: 'agent', name: 'Release Orchestrator' });
    expect(seen.asTarsLines, 'the orchestrator\'s item holds a line beginning "Tars:"').toContain(AS_TARS);
    const [notice, asTars, markup, question] = [0, 1, 2, 3].map(i => articles.nth(i));
    await expect(notice.getByText(NOTICE, { exact: true })).toBeVisible();
    await expect(asTars.getByText(AS_TARS, { exact: true })).toBeVisible();
    await expect(asTars.getByRole('heading', { name: 'Release Orchestrator', exact: true })).toBeVisible();
    await expect(asTars.getByRole('heading', { name: 'Tars', exact: true })).toHaveCount(0);
    await expect(card.getByRole('article', { name: /^Tars,/ })).toHaveCount(1);

    // 4. The text is text: the markup shows as characters, and makes no element.
    await expect(markup.getByText(MARKUP, { exact: true })).toBeVisible();
    await expect(markup.locator('b')).toHaveCount(0);

    // 5. A question's choices, as rows, in order.
    const choices = question.getByRole('list', { name: 'Choices' }).getByRole('listitem');
    seen.choices = await choices.allInnerTexts();
    keep();
    await expect(choices).toHaveCount(2);
    await expect(choices.nth(0)).toContainText('1');
    await expect(choices.nth(0)).toContainText('Staging first');
    await expect(choices.nth(0)).toContainText('two days on staging, then the release');
    await expect(choices.nth(1)).toContainText('2');
    await expect(choices.nth(1)).toContainText('Straight to the release');
    await expect(question.getByText('> Ship 2.0.7 to staging first?', { exact: true })).toBeVisible();

    // 6. Closed, a new item is counted on More's Inbox row; opening the card clears the count.
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await tell(LATER);
    await expect.poll(async () => (await list(page)).length, { timeout: 15_000 }).toBe(5);
    const counted = await inboxRow(page);
    await expect(counted).toHaveText(/^Inbox\s*1$/, { timeout: 10_000 });
    seen.rowCounted = (await counted.innerText()).trim();
    await stepShot(page, '03-more-counts-one');
    await counted.click();
    await expect(card.getByRole('article')).toHaveCount(5);
    await expect(card.getByRole('article').first().getByText(LATER, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const cleared = await inboxRow(page);
    await expect(cleared).toHaveText(/^Inbox$/);
    seen.rowCleared = (await cleared.innerText()).trim();
    await page.keyboard.press('Escape');

    // 7. /inbox opened directly: the same items, under the same names, and no page error (a hydration error is one).
    const errorsBefore = pageErrors.length;
    await page.goto(`${DEV_URL}/inbox`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    const direct = page.getByRole('main').getByRole('article');
    await expect(direct).toHaveCount(5, { timeout: 30_000 });
    await expect(page.getByRole('main').getByRole('article', { name: /^Tars,/ })).toHaveCount(2);
    await page.waitForTimeout(1_000);
    seen.directErrors = pageErrors.slice(errorsBefore);
    await stepShot(page, '04-inbox-direct');
    expect(seen.directErrors, '/inbox opened directly throws nothing').toEqual([]);

    // 8. No page error.
    keep();
    expect(pageErrors).toEqual([]);
  } finally {
    keep();
    await app.close();
    await removeHome(home);
  }
});
