import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, seedSandbox, stepShot, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * An answer given in the window lands only on the question it was given for (#768: an answer names its question by
 * its `permissionAsk.askedAt`; the notice passes it). Frame: `Permission asked of Tars`.
 *
 * One agent on a stand-in of claude with the state mod asks Tars about A (POST /api/hooks/permission, again while
 * Tars answers pending). The person sees A in the agent's panel. The spec holds the window's agent:status,
 * agents:tick and agent:complete for a moment, during which the agent asks about B and main holds B in A's place.
 * The panel still shows A, and the person allows it:
 *   - the allow is given for A, which Tars no longer holds: it is refused, the panel says so, and B stays held,
 *     unanswered;
 *   - read again, the panel shows B; the person denies it, and the agent gets deny for B.
 * Red at #768's head (b327987b5d), green at this PR's head.
 *
 * The stand-in stops asking about A once told to ask about B, then asks about B: A's last word is `ask` (B took its
 * place while A waited) or `pending` (A's 20 s poll ended just before). The spec waits for main to hold B, by its
 * askedAt, before the click.
 *
 * The artefact: each decision the stand-in received, the channels held, and a screenshot of each step, in
 * values.json and the run's directory.
 */

const ASKER = 'asker';
const dist = path.resolve('electron', 'dist');
const A = { tool_use_id: 'toolu_a', tool: 'Bash', input: { command: 'npm run lint', description: 'Lint' } };
const B = { tool_use_id: 'toolu_b', tool: 'Bash', input: { command: 'git push --force origin main', description: 'Push' } };

function standIn(home: string): string {
  return writeNodeCli(path.join(home, 'stand-in.cjs'), [
    "const fs = require('fs'); const path = require('path'); const crypto = require('crypto');",
    "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
    "const session = crypto.randomUUID();",
    `const HOME_DIR = ${JSON.stringify(home)};`,
    `const A = ${JSON.stringify(A)}; const B = ${JSON.stringify(B)};`,
    "const record = o => fs.appendFileSync(path.join(HOME_DIR, 'answers.jsonl'), JSON.stringify(o) + '\\n');",
    "const post = (route, body) => fetch(process.env.CLAUDE_MGR_API_URL + route, {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify({ agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, ...body }),",
    "}).then(r => r.json());",
    "const pause = ms => new Promise(r => setTimeout(r, ms));",
    "const told = () => fs.existsSync(path.join(HOME_DIR, 'replace'));",
    // Asks about a call until it is decided; A is not asked again once B is to be asked, or it would take B's place.
    "const ask = async (call, stop) => {",
    "  let answer;",
    "  do answer = await post('/api/hooks/permission', { ...call, reason: 'This call requires approval', via: 'mod' });",
    "  while (answer.decision === 'pending' && !(stop && stop()));",
    "  record({ call: call.tool_use_id, decision: answer.decision });",
    "};",
    "(async () => {",
    "  process.stdout.write('stand-in ready\\r\\n');",
    "  await post('/api/hooks/status', { status: 'idle', source: 'startup' });",
    "  await post('/api/hooks/status', { status: 'running', event: 'UserPromptSubmit', current_task: 'Lint, then push' });",
    "  const first = ask(A, told);",
    "  while (!told()) await pause(100);",
    "  await Promise.all([first, ask(B)]);",
    "})();",
    "process.stdin.resume();",
    '',
  ].join('\n'));
}

const answersOf = (home: string) => {
  const file = path.join(home, 'answers.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};

test('an answer given to a question replaced under it is refused, and the question that replaced it stays held', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-answer-names-question-'));
  seedSandbox(home);
  const project = path.join(home, 'projects', 'atlas-api');
  fs.mkdirSync(project, { recursive: true });
  const cli = standIn(home);
  const dir = path.join(home, '.tars');
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: ASKER, name: 'Frontend Engineer', character: 'robot', provider: 'claude', status: 'idle', role: 'worker',
    projectPath: project, skills: [], cliPath: cli,
    createdAt: '2026-12-04T08:00:00.000Z', lastActivity: '2026-12-04T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ ollamaBaseUrl: 'http://127.0.0.1:9' }, null, 2));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31943), DOROTHY_E2E: '1' },
  });
  const seen: Record<string, unknown> = {};
  const pageErrors: string[] = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.waitForLoadState('domcontentloaded');
    await page.goto(`${DEV_URL}/`, { waitUntil: 'domcontentloaded' });
    const ask = page.locator(`[data-permission-ask="${ASKER}"]`);

    // 1. The person sees A.
    await expect(ask).toContainText(A.input.command, { timeout: 120_000 });
    await expect(ask.getByRole('button', { name: 'allow', exact: true })).toBeVisible();
    await stepShot(page, '01-a-shown');

    // 2. The window hears nothing for a moment, and main holds B in A's place.
    const heldAt = () => app.evaluate((_e, { dist, id }) => (
      process.mainModule!.require(`${dist}/services/permission-asks.js`).heldAskedAt(id) as string | undefined
    ), { dist, id: ASKER });
    const aAskedAt = await heldAt();
    seen.aAskedAt = aAskedAt;
    expect(aAskedAt, 'main holds A').toBeTruthy();
    await app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as unknown as { heldChannels: string[]; holding: boolean };
      g.heldChannels = [];
      g.holding = true;
      for (const win of BrowserWindow.getAllWindows()) {
        const wc = win.webContents as unknown as { send: (channel: string, ...args: unknown[]) => void; sendBeforeHold?: (channel: string, ...args: unknown[]) => void };
        wc.sendBeforeHold ??= wc.send.bind(wc);
        wc.send = (channel, ...args) => {
          if (g.holding && ['agent:status', 'agents:tick', 'agent:complete'].includes(channel)) { g.heldChannels.push(channel); return; }
          wc.sendBeforeHold!(channel, ...args);
        };
      }
    });
    fs.writeFileSync(path.join(home, 'replace'), '');
    await expect.poll(async () => { const at = await heldAt(); return !!at && at !== aAskedAt; }, { timeout: 30_000 }).toBe(true);
    seen.bAskedAt = await heldAt();
    // A's last word: ask (B took its place while it waited) or pending (its poll ended just before).
    await expect.poll(() => answersOf(home).length, { timeout: 15_000 }).toBe(1);
    const aEnd = answersOf(home)[0];
    seen.aEnd = aEnd;
    expect(aEnd.call).toBe('toolu_a');
    expect(['ask', 'pending']).toContain(aEnd.decision);
    await expect(ask, 'the panel still shows A: the window heard nothing').toContainText(A.input.command);

    // 3. The person allows what they see, A: the answer lands on A alone, which Tars no longer holds.
    await ask.getByRole('button', { name: 'allow', exact: true }).click();
    await expect(ask).toContainText('Tars no longer holds this question', { timeout: 15_000 });
    await stepShot(page, '02-refused');
    await page.waitForTimeout(1500);
    seen.afterTheAllow = answersOf(home);
    expect(seen.afterTheAllow, 'B stays held, unanswered').toEqual([aEnd]);
    expect(await heldAt(), 'and main still holds it').toBe(seen.bAskedAt);

    // 4. The window hears again; read again, it shows B, which the person denies.
    seen.heldChannels = await app.evaluate(() => {
      const g = globalThis as unknown as { heldChannels: string[]; holding: boolean };
      g.holding = false;
      return g.heldChannels;
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(ask).toContainText(B.input.command, { timeout: 60_000 });
    await stepShot(page, '03-b-shown');
    await ask.getByRole('button', { name: 'deny', exact: true }).click();
    await ask.getByRole('button', { name: 'deny', exact: true }).click();
    await expect.poll(() => answersOf(home).length, { timeout: 15_000 }).toBe(2);
    seen.answers = answersOf(home);
    expect(seen.answers).toEqual([aEnd, { call: 'toolu_b', decision: 'deny' }]);
    await expect(ask).toHaveCount(0, { timeout: 15_000 });
    await stepShot(page, '04-answered');
    expect(pageErrors, 'no uncaught page error').toEqual([]);
  } finally {
    recordValues({ ...seen, pageErrors });
    await app.close();
    await removeHome(home);
  }
});
