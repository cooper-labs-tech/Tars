// E2E: the first run's window in 2.0.8 (FRO-868 to FRO-872), written before the window's code (QA, 11/12, t-9cfff393)
// from the tickets and Tars-Frontend-2's eleven ways it can fail, on #889's channels. A sandbox Tars with a stand-in
// claude (its `auth status` answering late) and a stand-in gh, set as the CLIs Tars runs; nothing goes to GitHub.
//
// The window's contract this spec names (Tars-Frontend-2 implements it in #888):
// - the panel `region "First run"`, its steps `[data-first-run-step="claude" | "project" | "team"]` (2.0.7);
// - under the folder, one list: `[data-setup-item="repository" | "github" | "ci" | "claudeMd"]`, each with its
//   checkbox, and a `see it` button where the line writes a file;
// - `[data-github-line]`, with a `sign in to GitHub` button when gh is signed out;
// - in the team step, `Deploy N agents` (one click) and `Edit the team`;
// - after the deploy, `[data-setup-outcome="<step>"]`, one sentence a step, in main's order.
//
// The ways it fails (Tars-Frontend-2's list, completed):
// 1. Sign in shows while Claude's sign-in is still being checked (FRO-871).
// 2. The setup is not one list, or a line is not ticked by default; the GitHub line is not ticked with gh signed in;
//    the CI's line does not name the branch its pull requests go into, the one the workflow "see it" shows runs on.
// 3. Something is written before Deploy: a repository, the CI, CLAUDE.md, or a call of gh repo create.
// 4. A line unticked is written all the same.
// 5. The CI is not offered, or not committed, for a folder with no GitHub remote (gh signed out).
// 6. The steps run out of main's order, or one that fails stops the team from being made (the orchestrator's choice
//    of 11/12: each step says its own sentence, and the team is made).
// 7. The orchestrator's first task does not carry, after the brief, the CI branch to deliver as a pull request.
// 8. Deploying the team as drawn takes two clicks (FRO-872).
// 9. Edit the team, then Deploy in New team, loses the list or the deploy.
// 10. The note "Your team's permission level is chosen when you deploy it" is still shown (FRO-872).
// 11. An uncaught error in the page.
// 12. "see it" does not show the CLAUDE.md the deploy writes (below, with its two tests).
// 13. The CI's yes is not committed on chore/ci in .worktrees/chore/ci, or touches main (the checkout off main or
//     dirty, or the workflow in main's tree or checkout), or pushes chore/ci, or the window does not say where it went
//     and that nothing was pushed. Ported from project-setup-window.spec.ts's first-run cases, which tested the setup
//     panel this window replaced (t-f722f36e).
// Red on #889 (6336a8940c), which has the channels and not the window. The artefact: values.json (each step's line,
// the list, the outcomes, the agents' first tasks, gh's calls, what the folder holds before and after), screenshots.
import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchSandboxed, recordValues, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

const CHECK_MS = 6000;
const BRIEF = 'Build the landing page.';

/**
 * A claude signed in, whose `auth status` answers only after CHECK_MS: long enough to see the step while it checks.
 * Started as an agent's CLI, it writes into claude-io.jsonl, beside it, its argv and everything typed into it, with the
 * agent it runs for (CLAUDE_AGENT_ID): where a first task arrives, as an argument or typed into its session.
 */
function standInClaude(dir: string): string {
  return writeNodeCli(path.join(dir, 'claude'), `
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.345 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  setTimeout(() => {
    console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'new.user@example.com', subscriptionType: 'pro' }));
    process.exit(0);
  }, ${CHECK_MS});
  return;
}
const io = path.join(${JSON.stringify(dir)}, 'claude-io.jsonl');
const rec = (o) => fs.appendFileSync(io, JSON.stringify({ at: Date.now(), agent: process.env.CLAUDE_AGENT_ID || null, ...o }) + '\\n');
rec({ argv: args });
process.stdin.on('data', (d) => rec({ stdin: d.toString() }));
setInterval(() => {}, 60000);
`);
}

/** What reached `agentId`'s claude: its argv and what was typed into it, in order, bracketed paste marks dropped. */
function reached(bin: string, agentId: string): string {
  const f = path.join(bin, 'claude-io.jsonl');
  if (!fs.existsSync(f)) return '';
  return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(r => r.agent === agentId)
    .map(r => (r.argv ? (r.argv as string[]).join(' ') : String(r.stdin)))
    .join('\n')
    .replace(/\x1b\[20[01]~/g, '');
}
const CI_DELIVERY = 'Deliver the CI branch chore/ci as a pull request';

/** gh 2.88.1 as #889's spec words it: signed in when `gh-signed-in` exists; `repo create` fails when `gh-fail` does. */
function standInGh(dir: string, github: string): string {
  return writeNodeCli(path.join(dir, 'gh'), `
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'gh-calls.jsonl'), JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (args[0] === '--version') { console.log('gh version 2.88.1 (2026-03-12)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  if (fs.existsSync(path.join(dir, 'gh-signed-in'))) { process.stderr.write('github.com\\n  ✓ Logged in to github.com account octocat (keyring)\\n'); process.exit(0); }
  process.stderr.write('You are not logged into any GitHub hosts. To log in, run: gh auth login\\n'); process.exit(1);
}
if (args[0] === 'repo' && args[1] === 'create') {
  if (fs.existsSync(path.join(dir, 'gh-fail'))) { process.stderr.write('error connecting to api.github.com\\n'); process.exit(1); }
  const name = args[2];
  const bare = path.join(${JSON.stringify(github)}, name + '.git');
  fs.mkdirSync(bare, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/' + name + '.git']);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare]);
  execFileSync('git', ['push', '-q', '-u', 'origin', 'HEAD']);
  // 13. From now on a push goes over http, which Tars's git allows (utils/safe-git.ts: https, http, ssh, never a
  // folder), to the test's git server: a push of Tars's own lands in this repository, and is counted.
  const served = path.join(dir, 'git-server-url');
  if (fs.existsSync(served)) execFileSync('git', ['config', 'remote.origin.pushurl', fs.readFileSync(served, 'utf8') + '/' + name + '.git']);
  process.stdout.write('✓ Created repository octocat/' + name + ' on github.com\\n');
  process.exit(0);
}
process.exit(1);
`);
}

/**
 * 13. GitHub as a push meets it: git's own smart HTTP (`git http-backend`, run as CGI) over the bare repositories in
 * `root`, on 127.0.0.1, in this test's process. Every request is written into `log`. Over http, which Tars's git
 * allows, on every system: no stand-in on a PATH, which Git for Windows would put its own ssh before.
 */
async function gitServer(root: string, log: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    fs.appendFileSync(log, JSON.stringify({ method: req.method, path: url.pathname, query: url.search }) + '\n');
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: 'octocat', REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method ?? 'GET', PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        ...(req.headers['content-length'] ? { CONTENT_LENGTH: req.headers['content-length'] } : {}),
      },
    });
    req.pipe(cgi.stdin);
    const out: Buffer[] = [];
    cgi.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    cgi.on('close', () => {
      const all = Buffer.concat(out);
      const end = all.indexOf('\r\n\r\n');
      if (end < 0) { res.writeHead(500); res.end(); return; }
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of all.subarray(0, end).toString('latin1').split('\r\n')) {
        const at = line.indexOf(':');
        const name = line.slice(0, at).trim();
        const value = line.slice(at + 1).trim();
        if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10);
        else if (name) headers[name] = value;
      }
      res.writeHead(status, headers);
      res.end(all.subarray(end + 4));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
/** 13. The pushes that reached the git server, failed or not: each begins by asking for receive-pack's refs. */
const pushAttempts = (bin: string): number => {
  const f = path.join(bin, 'git-server.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(l => l.includes('service=git-receive-pack')).length : 0;
};

function seed(tag: string, gh: 'signed-in' | 'signed-out' | 'fails') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `tars-first-run-window-${tag}-`)));
  const project = path.join(home, 'work', 'harbor');
  const bin = path.join(home, 'stand-in');
  const github = path.join(home, 'github');
  for (const d of [path.join(home, '.claude'), path.join(home, '.tars'), bin, project, github]) fs.mkdirSync(d, { recursive: true });
  // A Node stack with a test script: the CI Tars offers can run it.
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'harbor', scripts: { test: 'node -e 1' } }, null, 2));
  fs.writeFileSync(path.join(project, 'package-lock.json'), '{}\n');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ numStartups: 0, projects: {} }, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Sandbox User\n\temail = sandbox@example.com\n[protocol "https"]\n\tallow = never\n');
  if (gh !== 'signed-out') fs.writeFileSync(path.join(bin, 'gh-signed-in'), '');
  if (gh === 'fails') fs.writeFileSync(path.join(bin, 'gh-fail'), '');
  const claude = standInClaude(bin);
  const ghPath = standInGh(bin, github);
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'projects.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { claude, gh: ghPath },
  }, null, 2));
  return { home, project, bin, github };
}

const ghCalls = (bin: string): Array<{ args: string[] }> => {
  const f = path.join(bin, 'gh-calls.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};
const holds = (project: string) => ({
  git: fs.existsSync(path.join(project, '.git')),
  claudeMd: fs.existsSync(path.join(project, 'CLAUDE.md')),
  workflows: fs.existsSync(path.join(project, '.github', 'workflows')),
});
/** git read in `cwd`, its output trimmed; '' when git refuses (a ref that is not there). */
const git = (cwd: string, ...args: string[]): string => {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};
const CI_FILE = '.github/workflows/ci.yml';
/**
 * 13. Where the CI's yes went: chore/ci, main, the checkout, the remote gh made (a bare repository under `github`,
 * pushed to through the test's git server), and the pushes that reached that server.
 */
function ciState(project: string, bin: string, github: string) {
  const files = (ref: string) => git(project, 'ls-tree', '-r', '--name-only', ref).split('\n');
  const pushUrl = git(project, 'config', '--get', 'remote.origin.pushurl');
  const remote = pushUrl ? path.join(github, path.basename(pushUrl)) : '';
  return {
    ciBranch: { hasCi: files('refs/heads/chore/ci').includes(CI_FILE), ahead: git(project, 'rev-list', '--count', 'refs/heads/main..refs/heads/chore/ci') },
    ciWorktree: fs.existsSync(path.join(project, '.worktrees', 'chore', 'ci', CI_FILE)),
    main: {
      head: git(project, 'rev-parse', '--abbrev-ref', 'HEAD'),
      status: git(project, 'status', '--porcelain', '--untracked-files=no'),
      treeHasCi: files('refs/heads/main').includes(CI_FILE),
      checkoutHasCi: fs.existsSync(path.join(project, CI_FILE)),
    },
    pushed: {
      upstream: git(project, 'for-each-ref', '--format=%(upstream)', 'refs/heads/chore/ci'),
      served: pushUrl.startsWith('http://127.0.0.1:'),
      remoteHasCiBranch: remote !== '' && git(remote, 'rev-parse', '--verify', '-q', 'refs/heads/chore/ci') !== '',
      pushAttempts: pushAttempts(bin),
    },
  };
}
type Agent = { id: string; name: string; role?: string; firstTask?: { text: string } };
const agents = (page: Page) => page.evaluate(() => (window as unknown as { electronAPI: { agent: { list(): Promise<Agent[]> } } }).electronAPI.agent.list());

/** Opens the app on the first run, the folder picker answering `project`; returns the panel and its steps. */
async function open(home: string, project: string, port: number) {
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: `${DEV_URL}/`, DOROTHY_API_PORT: String(port), DOROTHY_E2E: '1' },
  });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as never;
  }, project);
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${DEV_URL}/chats`, { waitUntil: 'domcontentloaded' });
  const panel = page.getByRole('region', { name: 'First run' });
  const step = (name: string) => panel.locator(`[data-first-run-step="${name}"]`);
  return { app, page, panel, step, errors };
}

test('the first run checks Claude without offering Sign in, sets the folder up in one ticked list at a one-click deploy, and writes nothing before it', async () => {
  test.setTimeout(5 * 60_000);
  const { home, project, bin, github } = seed('main', 'signed-in');
  const values: Record<string, unknown> = {};
  // 13. The repository gh makes is pushed to through this server, which counts every push.
  const server = await gitServer(github, path.join(bin, 'git-server.jsonl'));
  fs.writeFileSync(path.join(bin, 'git-server-url'), server.url);
  const { app, page, panel, step, errors } = await open(home, project, Number(apiPort(31331)));
  try {
    await expect(panel).toBeVisible({ timeout: 60_000 });
    // 1. While claude auth status has not answered: checking, and no Sign in.
    await expect(step('claude')).toContainText(/checking/i, { timeout: 15_000 });
    values.claudeWhileChecking = (await step('claude').innerText()).trim();
    expect(await step('claude').getByRole('button', { name: 'Sign in' }).count()).toBe(0);
    await expect(step('claude')).toContainText('new.user@example.com', { timeout: CHECK_MS + 30_000 });
    await expect(step('claude').getByRole('button', { name: 'Sign in' })).toHaveCount(0);

    // 2. One list under the folder, in main's order, every line ticked, the GitHub line among them.
    await step('project').getByRole('button', { name: 'Add a folder' }).click();
    const items = step('project').locator('[data-setup-item]');
    await expect(items).toHaveCount(4, { timeout: 30_000 });
    values.list = await items.evaluateAll(els => els.map(e => ({ step: e.getAttribute('data-setup-item'), text: (e as HTMLElement).innerText.trim() })));
    expect((values.list as Array<{ step: string }>).map(i => i.step)).toEqual(['repository', 'github', 'ci', 'claudeMd']);
    for (const s of ['repository', 'github', 'ci', 'claudeMd']) {
      await expect(step('project').locator(`[data-setup-item="${s}"]`).getByRole('checkbox')).toBeChecked();
    }
    await expect(step('project').locator('[data-setup-item="github"]')).toContainText('Create a private GitHub repository and push');
    // see it: the CI workflow as main would write it. The CI's line names the branch its pull requests go into, the
    // one the workflow shown runs on (src/lib/project-setup.ts ciLine reads it there; the 2.0.8 frames say "on each
    // pull request into main"; the Audit on 0f68944789, t-339a3c46).
    const ci = step('project').locator('[data-setup-item="ci"]');
    await ci.getByRole('button', { name: 'see it' }).click();
    await expect(page.getByText(/name: CI|npm run test/).first()).toBeVisible();
    const workflow = (await ci.locator('pre').textContent()) ?? '';
    values.ciBranchShown = /pull_request:\s*\n\s*branches:\s*\[([^\]]+)\]/.exec(workflow)?.[1]?.trim() ?? null;
    expect(values.ciBranchShown, 'see it shows the branch the workflow runs on').toBe('main');
    await expect(ci).toContainText(`on each pull request into ${values.ciBranchShown}.`);
    await page.keyboard.press('Escape');

    // 3. Nothing written before Deploy.
    values.before = { holds: holds(project), ghRepoCreate: ghCalls(bin).filter(c => c.args[0] === 'repo').length };
    expect(values.before).toEqual({ holds: { git: false, claudeMd: false, workflows: false }, ghRepoCreate: 0 });

    // 4. CLAUDE.md unticked.
    await step('project').locator('[data-setup-item="claudeMd"]').getByRole('checkbox').uncheck();

    // 10. No permission note. 8. One click deploys the team as drawn.
    await expect(step('team')).not.toContainText(/permission level is chosen when you deploy/i);
    const deploy = step('team').getByRole('button', { name: /^Deploy \d+ agents?$/ });
    await expect(deploy).toBeVisible();
    await expect(step('team').getByRole('button', { name: 'Edit the team' })).toBeVisible();
    const brief = step('team').getByRole('textbox');
    if (await brief.count()) await brief.first().fill(BRIEF);
    await deploy.click();

    // 6. The outcomes, in main's order, one sentence each; 4. none for CLAUDE.md.
    const outcomes = page.locator('[data-setup-outcome]');
    await expect(outcomes.first()).toBeVisible({ timeout: 120_000 });
    values.outcomes = await outcomes.evaluateAll(els => els.map(e => ({ step: e.getAttribute('data-setup-outcome'), text: (e as HTMLElement).innerText.trim() })));
    expect((values.outcomes as Array<{ step: string }>).map(o => o.step)).toEqual(['repository', 'github', 'ci']);
    values.after = { holds: holds(project), ghRepoCreate: ghCalls(bin).filter(c => c.args[0] === 'repo').length };
    expect((values.after as { holds: { claudeMd: boolean } }).holds.claudeMd).toBe(false);
    expect((values.after as { holds: { git: boolean } }).holds.git).toBe(true);
    expect((values.after as { ghRepoCreate: number }).ghRepoCreate).toBe(1);

    // 13. The CI's yes: committed on chore/ci in its own worktree, one commit past main; main untouched; chore/ci never
    // pushed, though the remote gh made is there to push it to. And the window says so.
    const ciLine = page.locator('[data-setup-outcome="ci"]');
    await expect(ciLine).toContainText('Committed the CI workflow on chore/ci, not pushed');
    values.ciOutcome = (await ciLine.innerText()).trim();
    values.ci = ciState(project, bin, github);
    expect(values.ci).toEqual({
      ciBranch: { hasCi: true, ahead: '1' },
      ciWorktree: true,
      main: { head: 'main', status: '', treeHasCi: false, checkoutHasCi: false },
      pushed: { upstream: '', served: true, remoteHasCiBranch: false, pushAttempts: 0 },
    });

    // 7. The orchestrator's first task, where it arrives: its claude's argv and what was typed into it, the brief, then
    // the CI branch's delivery. Not agent.list()'s firstTask: the first run deploys the team started, and main empties
    // that field once the launch has typed the task (core/first-task.ts, as in 2.0.7).
    await expect.poll(async () => (await agents(page)).length, { timeout: 60_000 }).toBeGreaterThan(0);
    const list = await agents(page);
    const lead = list.find(a => a.role === 'orchestrator');
    expect(lead, 'the team has its orchestrator').toBeTruthy();
    await expect.poll(() => reached(bin, lead!.id), { timeout: 90_000, message: 'the CI delivery reached the orchestrator\'s claude' }).toContain(CI_DELIVERY);
    const got = reached(bin, lead!.id);
    values.agents = list.map(a => ({ name: a.name, role: a.role }));
    values.leadReceived = got;
    const briefed = await brief.count() > 0;
    if (briefed) {
      expect(got).toContain(BRIEF);
      expect(got.indexOf(BRIEF), 'the brief comes before the CI delivery').toBeLessThan(got.indexOf(CI_DELIVERY));
    }

    await page.screenshot({ path: test.info().outputPath('end.png') });
    // 11. No page error.
    values.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close();
    await server.close();
  }
});

test('gh signed out: no GitHub line but sign in to GitHub, the CI still offered and committed; a GitHub step that fails leaves the team made', async () => {
  test.setTimeout(5 * 60_000);
  const values: Record<string, unknown> = {};
  // 5. gh signed out: the list without the GitHub line, the CI kept.
  {
    const { home, project } = seed('out', 'signed-out');
    const { app, step, errors } = await open(home, project, Number(apiPort(31332)));
    try {
      await step('project').getByRole('button', { name: 'Add a folder' }).click({ timeout: 60_000 });
      await expect(step('project').locator('[data-setup-item]')).toHaveCount(3, { timeout: 30_000 });
      values.listSignedOut = await step('project').locator('[data-setup-item]').evaluateAll(els => els.map(e => e.getAttribute('data-setup-item')));
      expect(values.listSignedOut).toEqual(['repository', 'ci', 'claudeMd']);
      await expect(step('project').locator('[data-github-line]').getByRole('button', { name: 'sign in to GitHub' })).toBeVisible();
      await step('team').getByRole('button', { name: /^Deploy \d+ agents?$/ }).click({ timeout: 30_000 });
      await expect(step('team').locator('[data-setup-outcome="ci"]').or(step('project').locator('[data-setup-outcome="ci"]')).first()).toBeVisible({ timeout: 120_000 });
      values.ciSignedOut = holds(project);
      expect(values.errors1 = errors).toEqual([]);
    } finally {
      await app.close();
    }
  }
  // 6. gh's repo create fails: its own sentence, the next steps applied, and the team made all the same.
  {
    const { home, project } = seed('fails', 'fails');
    const { app, page, step, errors } = await open(home, project, Number(apiPort(31333)));
    try {
      await step('project').getByRole('button', { name: 'Add a folder' }).click({ timeout: 60_000 });
      await expect(step('project').locator('[data-setup-item]')).toHaveCount(4, { timeout: 30_000 });
      await step('team').getByRole('button', { name: /^Deploy \d+ agents?$/ }).click();
      const github = page.locator('[data-setup-outcome="github"]');
      await expect(github).toBeVisible({ timeout: 120_000 });
      values.githubFailed = (await github.innerText()).trim();
      values.outcomesFailed = await page.locator('[data-setup-outcome]').evaluateAll(els => els.map(e => e.getAttribute('data-setup-outcome')));
      expect(values.outcomesFailed).toEqual(['repository', 'github', 'ci', 'claudeMd']);
      expect(holds(project).claudeMd).toBe(true);
      await expect.poll(async () => (await agents(page)).length, { timeout: 60_000 }).toBeGreaterThan(0);
      values.agentsAfterFailure = (await agents(page)).map(a => a.name);
      expect(values.errors2 = errors).toEqual([]);
    } finally {
      await app.close();
    }
  }
  recordValues(values);
});

test('Edit the team opens New team, whose one Deploy applies the ticked list', async () => {
  test.setTimeout(5 * 60_000);
  const values: Record<string, unknown> = {};
  const { home, project, bin } = seed('edit', 'signed-in');
  const { app, page, step, errors } = await open(home, project, Number(apiPort(31334)));
  try {
    await step('project').getByRole('button', { name: 'Add a folder' }).click({ timeout: 60_000 });
    await expect(step('project').locator('[data-setup-item]')).toHaveCount(4, { timeout: 30_000 });
    // 9. Edit, then Deploy from New team: one click there, the list applied.
    await step('team').getByRole('button', { name: 'Edit the team' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'New team' })).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: /^Deploy \d+ agents?$/ }).click();
    await expect.poll(async () => (await agents(page)).length, { timeout: 120_000 }).toBeGreaterThan(0);
    values.after = { holds: holds(project), ghRepoCreate: ghCalls(bin).filter(c => c.args[0] === 'repo').length };
    expect(values.after).toEqual({ holds: { git: true, claudeMd: true, workflows: false }, ghRepoCreate: 1 });
    expect(values.errors = errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close();
  }
});

/**
 * 12. "see it" on the CLAUDE.md line shows, byte for byte, the CLAUDE.md the deploy writes (the Audit's NO-MERGE of
 * #888 at 713f686a51: the preview was made without the team the deploy writes it with). Once on the one-click deploy,
 * once after Edit the team removes a member, the preview having followed the change while open (t-d84df614).
 * Red at 713f686a51, green at d472f5f9dc. Artefact: values.json holds both texts' lengths, their sha256 and, when they
 * differ, the first byte where they part, with the lines around it.
 */
const claudeRow = (step: (name: string) => Locator) => step('project').locator('[data-setup-item="claudeMd"]');
/** The text "see it" shows, opening it when it is closed: through a DOM click, since New team's dialog may cover it. */
async function preview(step: (name: string) => Locator): Promise<string | null> {
  const row = claudeRow(step);
  if (await row.locator('pre').count() === 0) {
    const see = row.getByRole('button', { name: 'see it' });
    if (await see.count() === 0) return null;
    await see.dispatchEvent('click');
    if (await row.locator('pre').count() === 0) return null;
  }
  return row.locator('pre').textContent();
}
/** The CLAUDE.md written, against the text shown: equal byte for byte, or where they part. */
function compare(shown: string, project: string) {
  const file = path.join(project, 'CLAUDE.md');
  const written = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const a = Buffer.from(shown, 'utf8');
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 16);
  if (!written) return { equal: false, shown: { bytes: a.length, sha256: sha(a) }, written: null };
  let at = 0;
  while (at < a.length && at < written.length && a[at] === written[at]) at++;
  const equal = a.length === written.length && at === a.length;
  const around = (b: Buffer) => b.subarray(Math.max(0, at - 80), at + 80).toString('utf8');
  return { equal, shown: { bytes: a.length, sha256: sha(a) }, written: { bytes: written.length, sha256: sha(written) }, ...(equal ? {} : { partAt: at, shownAround: around(a), writtenAround: around(written) }) };
}

test('12. "see it" shows, byte for byte, the CLAUDE.md the one-click deploy writes', async () => {
  test.setTimeout(5 * 60_000);
  const values: Record<string, unknown> = {};
  const { home, project } = seed('seeit', 'signed-in');
  const { app, page, step, errors } = await open(home, project, Number(apiPort(31335)));
  try {
    await step('project').getByRole('button', { name: 'Add a folder' }).click({ timeout: 60_000 });
    await expect(step('project').locator('[data-setup-item]')).toHaveCount(4, { timeout: 30_000 });
    await expect(claudeRow(step).getByRole('button', { name: 'see it' })).toBeVisible({ timeout: 30_000 });
    await claudeRow(step).getByRole('button', { name: 'see it' }).click();
    await expect.poll(() => preview(step), { timeout: 30_000 }).toMatch(/\S/);
    const shown = (await preview(step)) ?? '';
    await page.screenshot({ path: test.info().outputPath('12-see-it.png') });
    await step('team').getByRole('button', { name: /^Deploy \d+ agents?$/ }).click();
    await expect.poll(() => fs.existsSync(path.join(project, 'CLAUDE.md')), { timeout: 120_000 }).toBe(true);
    values.oneClick = compare(shown, project);
    expect(values.oneClick, 'the CLAUDE.md written is the one "see it" showed').toMatchObject({ equal: true });
    expect(values.errors = errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close();
  }
});

test('12. after Edit the team removes a member, "see it" follows, and New team\'s Deploy writes what it shows', async () => {
  test.setTimeout(5 * 60_000);
  const values: Record<string, unknown> = {};
  const { home, project } = seed('seeit-edit', 'signed-in');
  const { app, page, step, errors } = await open(home, project, Number(apiPort(31336)));
  try {
    await step('project').getByRole('button', { name: 'Add a folder' }).click({ timeout: 60_000 });
    await expect(step('project').locator('[data-setup-item]')).toHaveCount(4, { timeout: 30_000 });
    await expect(claudeRow(step).getByRole('button', { name: 'see it' })).toBeVisible({ timeout: 30_000 });
    await claudeRow(step).getByRole('button', { name: 'see it' }).click();
    await expect.poll(() => preview(step), { timeout: 30_000 }).toMatch(/\S/);
    const before = (await preview(step)) ?? '';

    await step('team').getByRole('button', { name: 'Edit the team' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'New team' })).toBeVisible({ timeout: 30_000 });
    const removers = dialog.getByTitle('Remove this member');
    const membersBefore = await removers.count();
    await removers.last().click();
    await expect(removers).toHaveCount(membersBefore - 1);
    // The preview follows the team New team would deploy, while it is open.
    await expect.poll(async () => { const t = await preview(step); return t !== null && /\S/.test(t) && t !== before; }, { timeout: 30_000 }).toBe(true);
    const shown = (await preview(step)) ?? '';
    await page.screenshot({ path: test.info().outputPath('12-see-it-after-edit.png') });
    values.edit = { membersBefore, membersAfter: membersBefore - 1, previewChanged: shown !== before };

    await dialog.getByRole('button', { name: /^Deploy \d+ agents?$/ }).click();
    await expect.poll(() => fs.existsSync(path.join(project, 'CLAUDE.md')), { timeout: 120_000 }).toBe(true);
    values.afterEdit = compare(shown, project);
    expect(values.afterEdit, 'the CLAUDE.md written is the one "see it" showed after the edit').toMatchObject({ equal: true });
    expect(values.errors = errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close();
  }
});
