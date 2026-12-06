import { test, expect, _electron as electron, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, seedSandbox, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Home's asking state (#766, the Audit's gate: Rule 3 on the asking state, S1, S2
 * and N1; committed by Tars-Frontend at the orchestrator's request). Frames `B · Home`,
 * `B · Home, a long call` and `B · Home, a call withheld`, design/modern-a.pen (#758).
 *
 * atlas-api has Main (orchestrator) and Frontend (a worker in bypass), each on a
 * stand-in of claude that records every key and every terminal size it gets.
 * Main says it works; Frontend asks Tars four things in turn (POST
 * /api/hooks/permission, again while Tars answers pending) and writes each answer:
 *   1. a short Bash: Home shows it whole under "Frontend asks to run a command";
 *      Allow once reaches the agent as allow;
 *   1b. a Bash of one line and 1,200 characters, which wraps past its block: it
 *      scrolls and says "1 line" (S2); Allow once reaches it as allow;
 *   2. a Bash of 38 lines (a heredoc): its block scrolls, says "38 lines", and the
 *      answers keep their place; with the window lowered to 640 while it shows, the
 *      terminal in front keeps 240 and Main's terminal is never sized under 8 rows (at
 *      900 neither guard could fail: the S3 of the Audit's delta); Decline reaches it
 *      as deny;
 *   3. a Write, by its path (withheld): "Frontend asks to use Write", the path,
 *      "content withheld" and why there is no Allow once; no Allow once button;
 *      Decline reaches it as deny.
 * Before any answer, 2 s after Main's terminal is up and with no click anywhere,
 * the keyboard is not in Main's terminal and keys typed on Home reach neither agent
 * (a terminal that took the keyboard by itself would get them); a click in Main's
 * terminal, then a key, reaches Main alone.
 *
 * Red on #759's build (9187bb6542): /home has no page, no heading. Red at 279928416e,
 * each on its own (soft): no bounded block and no caption, the terminal in front
 * squeezed under 240 and Main's terminal under 8 rows. Red on a mutant without the
 * 240 minimum and with minRows 0: the 240 and the 8 rows. Red on a mutant that gives
 * the terminal the keyboard (focusOnOpen true): the keys; and on one that offers Allow
 * once for a withheld call. Green at #766's head. The artefact: a screenshot per step
 * and values.json (every answer, the keys and sizes each stand-in recorded, the
 * blocks' measures).
 */

type StartApi = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<{ success?: boolean; cliRunning?: boolean; error?: string }> } } };

const STAND_IN = (home: string, project: string) => [
  "const fs = require('fs'); const path = require('path'); const crypto = require('crypto');",
  "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
  "const id = process.env.CLAUDE_AGENT_ID; const session = crypto.randomUUID();",
  `const HOME_DIR = ${JSON.stringify(home)};`,
  "const record = (file, o) => fs.appendFileSync(path.join(HOME_DIR, file), JSON.stringify({ at: Date.now(), id, ...o }) + '\\n');",
  "const post = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
  "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
  "  body: JSON.stringify({ agent_id: id, session_id: session, ...body }),",
  "}).then(r => r.json());",
  "const pause = ms => new Promise(r => setTimeout(r, ms));",
  "record('sizes.jsonl', { rows: process.stdout.rows, cols: process.stdout.columns });",
  "process.stdout.on('resize', () => record('sizes.jsonl', { rows: process.stdout.rows, cols: process.stdout.columns }));",
  "process.stdin.setRawMode(true);",
  "process.stdin.on('data', d => record('keys.jsonl', { data: d.toString() }));",
  "process.stdin.resume();",
  "const HEREDOC = [\"cat > scripts/seed-inbox.sh <<'SH'\", ...Array.from({ length: 36 }, (_, i) => 'echo step ' + (i + 1)), 'SH'].join('\\n');",
  `const FILE = ${JSON.stringify(path.join(project, 'src', 'Inbox.tsx'))};`,
  "const CALLS = [",
  "  { tool: 'Bash', tool_use_id: 'toolu_short', input: { command: 'npm run e2e -- --grep inbox' } },",
  "  { tool: 'Bash', tool_use_id: 'toolu_wide', input: { command: 'echo ' + 'x'.repeat(1195) } },",
  "  { tool: 'Bash', tool_use_id: 'toolu_long', input: { command: HEREDOC } },",
  "  { tool: 'Write', tool_use_id: 'toolu_write', input: { file_path: FILE }, withheld: true },",
  "];",
  "(async () => {",
  "  process.stdout.write('SCREEN-OF-' + id + '\\r\\n');",
  "  await post('/api/hooks/status', { status: 'idle', source: 'startup' });",
  "  await post('/api/hooks/status', { status: 'running', event: 'UserPromptSubmit', current_task: id === 'fe' ? 'The empty inbox' : 'Wire the inbox panel' });",
  "  if (id !== 'fe') return;",
  "  for (const call of CALLS) {",
  "    let answer;",
  "    do answer = await post('/api/hooks/permission', { ...call, reason: 'This call requires approval', via: 'mod' });",
  "    while (answer.decision === 'pending');",
  "    record('answers.jsonl', { call: call.tool_use_id, decision: answer.decision });",
  "    await pause(1500);",
  "  }",
  "})();",
  '',
].join('\n');

const read = (home: string, file: string) => {
  const f = path.join(home, file);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};

/** A box's measures, or null where the build draws no such box (279928416e has no bounded call block). */
const box = async (page: Page, selector: string) => {
  const found = page.locator(selector).first();
  if (await found.count() === 0) return null;
  return found.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), height: Math.round(r.height), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
};

const CAPTION = (n: string) => `${n}. The call scrolls here; the answers stay.`;

test('home answers a held question with Allow once and Decline, scrolls a long call in its block, never allows a withheld one, and types nowhere until a click', async () => {
  test.setTimeout(420_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-home-ask-'));
  seedSandbox(home);
  const project = path.join(home, 'code', 'atlas-api');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  const cli = writeNodeCli(path.join(home, 'stand-in.cjs'), STAND_IN(home, project));
  const dir = path.join(home, '.tars');
  const agent = (id: string, name: string, role: string, permissionMode: string) => ({
    id, name, character: 'robot', provider: 'claude', model: 'opus', status: 'idle', role, permissionMode, projectPath: project,
    skills: [], cliPath: cli, createdAt: '2026-12-04T08:00:00.000Z', lastActivity: '2026-12-04T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('main', 'Main', 'orchestrator', 'normal'), agent('fe', 'Frontend', 'worker', 'bypass')], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ ollamaBaseUrl: 'http://127.0.0.1:9' }, null, 2));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31941), DOROTHY_E2E: '1' },
  });
  const seen: Record<string, unknown> = {};
  const pageErrors: string[] = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${DEV_URL}/home`, { waitUntil: 'domcontentloaded' });
    const main = page.getByRole('main');
    const ask = main.locator('[data-home-ask="fe"]');

    // The two agents are started here, as the window starts them: only the Workspace starts the
    // seeded agents at launch, and this spec goes to Home before it may have. A start the Workspace
    // already made answers that a CLI runs in its terminal, which is as good.
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 90_000 });
    for (const id of ['main', 'fe']) {
      const started = await page.evaluate((i: string) => (window as unknown as StartApi).electronAPI.agent.start({ id: i, prompt: '' }), id);
      seen[`start-${id}`] = started;
      expect(started.success || started.cliRunning, `${id} did not start: ${started.error ?? ''}`).toBe(true);
    }

    // 1. Busy, one asks: the title, the banner with the call whole, Main's terminal in front.
    await expect(main.getByRole('heading', { level: 1, name: 'Two agents at work.' })).toBeVisible({ timeout: 120_000 });
    await expect(main.getByText('One asks you something.')).toBeVisible();
    await expect(ask).toContainText('Frontend asks to run a command', { timeout: 60_000 });
    await expect(ask).toContainText('npm run e2e -- --grep inbox');
    await expect(main.locator('[data-home-focus="main"] .xterm')).toBeVisible();
    await stepShot(page, '01-short-call');

    // Keys typed on Home 2 s after the terminal is up, with no click anywhere: the keyboard is not in the terminal,
    // and no agent gets them. A click would blur a terminal that took the keyboard by itself, which is what this checks.
    await page.waitForTimeout(2_000);
    seen.focusedInTerminal = await page.evaluate(() => !!document.activeElement?.closest('[data-home-focus]'));
    expect(seen.focusedInTerminal, 'the keyboard is not in the terminal in front').toBe(false);
    const keysBefore = read(home, 'keys.jsonl').length;
    await page.keyboard.type('zq');
    await page.waitForTimeout(1500);
    seen.keysAfterTypingOnHome = read(home, 'keys.jsonl').slice(keysBefore);
    expect(seen.keysAfterTypingOnHome, 'a key typed on Home reaches no agent').toEqual([]);
    // A click in Main's terminal, then a key: Main gets it, Frontend nothing.
    await main.locator('[data-home-focus="main"] .xterm').click();
    await page.keyboard.type('k');
    await expect.poll(() => read(home, 'keys.jsonl').filter(k => k.id === 'main' && k.data.includes('k')).length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(read(home, 'keys.jsonl').filter(k => k.id === 'fe')).toEqual([]);

    await ask.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect.poll(() => read(home, 'answers.jsonl').length, { timeout: 15_000 }).toBe(1);
    expect(read(home, 'answers.jsonl')[0]).toMatchObject({ call: 'toolu_short', decision: 'allow' });

    // 1b. One line of 1,200 characters: it wraps past its block, scrolls, and says so in the singular (S2).
    await expect(ask).toContainText('x'.repeat(60), { timeout: 60_000 });
    await expect.soft(ask.getByText(CAPTION('1 line')), 'the wide call says it scrolls').toBeVisible();
    const wide = await box(page, '[data-home-ask="fe"] [data-home-call]');
    seen.wideCall = wide;
    expect.soft(wide, 'the wide call has its bounded block').not.toBeNull();
    expect.soft(wide?.height ?? Infinity, 'the wide call is at most 160 high').toBeLessThanOrEqual(160);
    expect.soft(wide?.scrollHeight ?? 0, 'and scrolls').toBeGreaterThan(wide?.clientHeight ?? 0);
    await stepShot(page, '01b-wide-call');
    await ask.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect.poll(() => read(home, 'answers.jsonl').length, { timeout: 15_000 }).toBe(2);
    expect(read(home, 'answers.jsonl')[1]).toMatchObject({ call: 'toolu_wide', decision: 'allow' });

    // 2. The long call: its block scrolls, says its length; the answers and the terminal keep their place.
    await expect(ask).toContainText('echo step 1', { timeout: 60_000 });
    await expect.soft(ask.getByText(CAPTION('38 lines')), 'the long call says it scrolls').toBeVisible();
    const call = await box(page, '[data-home-ask="fe"] [data-home-call]');
    seen.longCall = call;
    expect.soft(call, 'the long call has its bounded block').not.toBeNull();
    expect.soft(call?.height ?? Infinity, 'the call is at most 160 high').toBeLessThanOrEqual(160);
    expect.soft(call?.scrollHeight ?? 0, 'and scrolls').toBeGreaterThan(call?.clientHeight ?? 0);
    await expect(ask.getByRole('button', { name: 'Allow once', exact: true })).toBeInViewport();
    await stepShot(page, '02-long-call');

    // The window lowered to 640 while the long call shows (S3): at 900 the terminal in front has room enough, and
    // neither guard below could fail. The box keeps 240, and Main's terminal is never fitted under 8 rows.
    const sizesBeforeLow = read(home, 'sizes.jsonl').length;
    await page.setViewportSize({ width: 1440, height: 640 });
    await page.waitForTimeout(2_000);
    const low = await box(page, '[data-home-focus="main"]');
    seen.focusAt640 = low;
    seen.sizesAt640 = read(home, 'sizes.jsonl').slice(sizesBeforeLow);
    await stepShot(page, '02b-long-call-at-640');
    expect.soft(low?.height ?? 0, 'at 640, the terminal in front keeps 240').toBeGreaterThanOrEqual(240);
    expect.soft((seen.sizesAt640 as Array<{ id: string; rows: number }>).filter(s => s.id === 'main' && s.rows < 8), 'at 640, Main\'s terminal is never under 8 rows').toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(1_000);
    await ask.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect.poll(() => read(home, 'answers.jsonl').length, { timeout: 15_000 }).toBe(3);
    expect(read(home, 'answers.jsonl')[2]).toMatchObject({ call: 'toolu_long', decision: 'deny' });

    // 3. Withheld: the path, said withheld and why, Decline alone.
    await expect(ask).toContainText('Frontend asks to use Write', { timeout: 60_000 });
    await expect(ask).toContainText('content withheld');
    await expect(ask).toContainText('cannot be allowed here');
    await expect(ask.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
    await stepShot(page, '03-withheld');
    await ask.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect.poll(() => read(home, 'answers.jsonl').length, { timeout: 15_000 }).toBe(4);
    expect(read(home, 'answers.jsonl')[3]).toMatchObject({ call: 'toolu_write', decision: 'deny' });
    await expect(ask).toHaveCount(0, { timeout: 15_000 });

    // No terminal of either agent was sized under 8 rows, whatever stood above it.
    seen.sizes = read(home, 'sizes.jsonl');
    const small = (seen.sizes as Array<{ id: string; rows: number }>).filter(s => s.rows < 8);
    expect.soft(small, 'no terminal under 8 rows').toEqual([]);
    seen.answers = read(home, 'answers.jsonl');
    recordValues(seen);
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
