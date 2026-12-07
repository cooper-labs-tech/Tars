import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, listenForErrors, recordValues, removeHome, splashGone, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A start from a window while the agent's CLI is still coming up launches nothing more, and types nothing into
 * that CLI. QA's finding B on #766: under the loaded sweep, home-ask's start of an agent typed its launch line, as
 * keys, into the CLI the Workspace's start of the same agent was bringing up.
 *
 * Two agents are created from the window, each in a shell waiting in its terminal, on a stand-in CLI that records
 * when it comes up (ups.jsonl) and every key it receives (keys.jsonl), and says its session started only 3 s later,
 * as a CLI under load does. One agent is started twice at once, the other twice in a row, the second start as soon
 * as the first has answered.
 *
 * The window a second start meets is the launch line typed and the CLI not running yet. Under the loaded sweep the
 * shell took seconds to run the line; an idle machine runs it in milliseconds, and the second start then mostly finds
 * the CLI up and is refused on any build (on main, 07/12: green twice, g843/gred-1 and gred-2, red once, gdiag-1). So
 * on darwin and linux the terminal's own shell, `/bin/bash -l` on both (platform/shell.ts agentShell, whatever SHELL
 * says), waits 3 s before it runs a line that names the stand-in: a DEBUG trap in the sandbox's .bash_profile reads
 * a FIFO nobody writes, with a timeout, in a builtin, so all that time the terminal reads as the shell alone
 * (core/agent-pty.ts cliRunningIn). The shell logs to shell.log when it read the file and each wait, in builtins too.
 * On win32 a start replaces the shell.
 *
 * What can fail:
 * 1. the second start types its launch line into the CLI the first one brings up: keys in keys.jsonl;
 * 2. it brings a second CLI up: two entries in ups.jsonl;
 * 3. it answers success, and the window takes the agent as started twice;
 * 4. over-correction: the first start launches nothing, and no CLI comes up;
 * 5. a page error on the way.
 *
 * Written for #843 after its code, to be red on 2.0.6's main (58f2863b44), where both starts answer success.
 * Artefact: values.json (every answer with when it was sent and answered, each agent's ups and keys, the shell's
 * log), in the test's output folder.
 * Reproduce: npx playwright test e2e/start-over-a-launch.spec.ts
 */

type Answer = { success?: boolean; cliRunning?: boolean; error?: string };
type Api = { electronAPI: { agent: {
  create(p: Record<string, unknown>): Promise<{ id: string; ptyId?: string }>;
  start(p: { id: string; prompt: string }): Promise<Answer>;
} } };

const STAND_IN = (home: string) => [
  "const fs = require('fs'); const path = require('path'); const crypto = require('crypto');",
  "if (process.argv.includes('--version')) { console.log('2.1.289 (Claude Code)'); process.exit(0); }",
  "const id = process.env.CLAUDE_AGENT_ID; const session = crypto.randomUUID();",
  `const HOME_DIR = ${JSON.stringify(home)};`,
  "const record = (file, o) => fs.appendFileSync(path.join(HOME_DIR, file), JSON.stringify({ at: Date.now(), id, pid: process.pid, ...o }) + '\\n');",
  "record('ups.jsonl', {});",
  "if (process.stdin.isTTY) process.stdin.setRawMode(true);",
  "process.stdin.on('data', d => record('keys.jsonl', { data: d.toString() }));",
  "process.stdin.resume();",
  "setTimeout(() => fetch(process.env.CLAUDE_MGR_API_URL + '/api/hooks/status', {",
  "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
  "  body: JSON.stringify({ agent_id: id, session_id: session, status: 'idle', source: 'startup' }),",
  "}).then(r => record('said.jsonl', { status: r.status })), 3000);",
  '',
].join('\n');

const read = (home: string, file: string): { id: string; data?: string }[] => {
  const f = path.join(home, file);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};

const start = async (page: Page, id: string) => {
  const sent = Date.now();
  const answer = await page.evaluate((i: string) => (window as unknown as Api).electronAPI.agent.start({ id: i, prompt: '' }), id);
  return { ...answer, sent, answered: Date.now() };
};

/**
 * The sandbox's .bash_profile, read by the agent's terminal (`/bin/bash -l`): before a command naming the stand-in,
 * bash waits 3 s reading a FIFO nobody writes. `read -t` on a FIFO opened read-write is a builtin that blocks until its
 * timeout, on bash 3.2 (macOS) as on bash 5 (measured 07/12 in a pty: the foreground stayed bash 3 s, then the
 * command ran). `<(:)` waits on linux only: macOS's /dev/fd hands back the pipe's read end, at EOF at once.
 */
const slowBashProfile = (fifo: string, log: string) => [
  `echo "read $$" >> '${log}'`,
  `trap '[[ $BASH_COMMAND == *stand-in* ]] && { echo "wait $$" >> '"'"'${log}'"'"'; read -t 3 <> '"'"'${fifo}'"'"'; echo "ran $$" >> '"'"'${log}'"'"'; }' DEBUG`,
  '',
].join('\n');

test('a start while the agent\'s cli comes up launches nothing more and types nothing into it', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-start-over-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'code', 'atlas-api');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const cli = writeNodeCli(path.join(home, 'stand-in.cjs'), STAND_IN(home));
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ ollamaBaseUrl: 'http://127.0.0.1:9', autoStartAgentsOnLaunch: false }));
  const slow = process.platform !== 'win32';
  const shellLog = path.join(home, 'shell.log');
  if (slow) {
    const fifo = path.join(home, 'wait.fifo');
    execFileSync('mkfifo', [fifo]);
    fs.writeFileSync(path.join(home, '.bash_profile'), slowBashProfile(fifo, shellLog));
  }

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31953), DOROTHY_E2E: '1' },
  });
  const errors: string[] = [];
  const values: Record<string, unknown> = { platform: process.platform, slowShell: slow };
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await splashGone(page);
    await expect.poll(() => page.evaluate(() => !!(window as unknown as Api).electronAPI?.agent), { timeout: 60_000 }).toBe(true);

    const create = (name: string) => page.evaluate(
      (arg: Record<string, unknown>) => (window as unknown as Api).electronAPI.agent.create(arg),
      { projectPath: project, skills: [], name, cliPath: cli, permissionMode: 'normal' },
    );
    const together = await create('Started Together');
    const inRow = await create('Started In A Row');
    expect(together.ptyId && inRow.ptyId, 'agent:create opened no terminal').toBeTruthy();

    // Twice at once, then twice in a row: the second of these as soon as the first has answered, its CLI not up yet.
    const atOnce = await Promise.all([start(page, together.id), start(page, together.id)]);
    const first = await start(page, inRow.id);
    const second = await start(page, inRow.id);
    values.answers = { atOnce, inRow: [first, second] };
    recordValues(values);

    // 4. Each agent's CLI came up and said its session started; then a moment for any key on its way.
    await expect.poll(() => read(home, 'said.jsonl').map(s => s.id).sort(), { timeout: 60_000 })
      .toEqual(expect.arrayContaining([together.id, inRow.id]));
    await page.waitForTimeout(2_000);
    const ups = read(home, 'ups.jsonl');
    const keys = read(home, 'keys.jsonl');
    values.ups = ups;
    values.keys = keys;
    values.shellLog = fs.existsSync(shellLog) ? fs.readFileSync(shellLog, 'utf8').split('\n').filter(Boolean) : null;
    recordValues(values);

    for (const [label, id, answers] of [['at once', together.id, atOnce], ['in a row', inRow.id, [first, second]]] as const) {
      // 1. Nothing typed into the CLI that came up.
      expect(keys.filter(k => k.id === id), `${label}: keys typed into the CLI coming up`).toEqual([]);
      // 2. One CLI.
      expect(ups.filter(u => u.id === id), `${label}: CLIs that came up`).toHaveLength(1);
      // 3. One start, the other told a CLI runs or is on its way, and nothing typed.
      expect(answers.filter(a => a.success), `${label}: starts that answered success`).toHaveLength(1);
      expect(answers.filter(a => !a.success && a.cliRunning), `${label}: starts refused as over a CLI on its way`).toHaveLength(1);
    }
    // 5.
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
