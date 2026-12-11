// E2E: the first run does alone what it can (the owner's 2.0.8, FRO-868: FRO-869, FRO-870, FRO-871), through the
// window's own channels (electronAPI.github, teams.deploy's setup list, claudeAccounts), in a sandbox Tars with a
// stand-in claude and a stand-in gh, set as the CLIs Tars runs (Settings, CLI paths): the machine's own gh, in
// /opt/homebrew/bin ahead of any sandbox folder on Tars's PATH, is never reached, and nothing goes to GitHub.
//
// From Tars-Frontend's reading of the first run on 2.0.7 (release-2.0.7/FIRST-RUN-ASKS.md), written before the code,
// the ways it fails:
// 1. (FRO-871) A signed-in Claude Code opens each of the team's terminals on its own first screens: the theme picker,
//    then the security notes (measured on claude 2.1.345, reports/fro-871-onboarding). Once Claude Code says account 1
//    is signed in, ~/.claude.json says hasCompletedOnboarding, its other keys kept.
// 2. (FRO-870) Signing in to GitHub sends the user to a shell: `gh auth login --web` runs in a Tars terminal, which the
//    window sees and types into, and its end says what gh says now (signed in, as whom).
// 3. (FRO-870) "No remote" sends the user to a shell: the window creates a private repository, `gh repo create <folder>
//    --private --source . --push`, by argv in the project; a plain folder is refused in one sentence before gh runs.
// 4. (FRO-869) Making the repository, the CI and CLAUDE.md are three buttons and a manual follow-up: one deploy applies
//    the ticked list in order (repository, GitHub, CI, CLAUDE.md), each said in one sentence; the CI branch is
//    committed and its delivery is the orchestrator's first task, after the brief; CLAUDE.md names the team deployed.
// 5. Nothing is written without the yes: a deploy refused by its own checks (Claude Code signed out) runs nothing of
//    the list.
// 6. (the Audit's NO-MERGE on #888) "See it" shows a CLAUDE.md built from the agents already there, none at a first
//    run, and the deploy writes another: the offer is asked with the team to deploy, and the file written is the one
//    it showed.
// Its artefact, in the run directory: values.json (every answer asserted), gh-calls.jsonl (each call of the stand-in
// gh, its argv and folder), login.txt (what the GitHub sign-in terminal showed), claude.json (the sandbox's
// ~/.claude.json after the run), CLAUDE.md and ci.yml as written, and end.png.
// Red on main 2a1e39ae1e: no electronAPI.github, no setup list, no onboarding written.
import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchSandboxed, recordValues, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

const PORT = apiPort(31313);
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim();

/** A claude that answers `auth status` (signed out while a marker file is there), and otherwise holds its terminal. */
function standInClaude(dir: string): string {
  return writeNodeCli(path.join(dir, 'claude'), `
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.345 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  const out = fs.existsSync(path.join(${JSON.stringify(dir)}, 'signed-out'));
  console.log(JSON.stringify(out ? { loggedIn: false, authMethod: 'none' } : { loggedIn: true, authMethod: 'claude.ai', email: 'new.user@example.com', subscriptionType: 'pro' }));
  process.exit(out ? 1 : 0);
}
setInterval(() => {}, 60000);
`);
}

/**
 * A gh as gh 2.88.1 words it: `auth status` (signed in once its login ran), `auth login --web` (its one-time code, then
 * Enter, then signed in), and `repo create` (a remote origin on github.com, the push going to a bare repository that
 * stands in for GitHub). Each call is recorded with its folder.
 */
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
if (args[0] === 'auth' && args[1] === 'login') {
  process.stdout.write('! First copy your one-time code: ABCD-1234\\r\\nPress Enter to open https://github.com/login/device in your browser... ');
  process.stdin.once('data', () => {
    fs.writeFileSync(path.join(dir, 'gh-signed-in'), '');
    process.stdout.write('\\r\\n✓ Authentication complete.\\r\\n✓ Logged in as octocat\\r\\n');
    process.exit(0);
  });
  return;
}
if (args[0] === 'repo' && args[1] === 'create') {
  const name = args[2];
  const bare = path.join(${JSON.stringify(github)}, name + '.git');
  fs.mkdirSync(bare, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', bare]);
  process.stdout.write('✓ Created repository octocat/' + name + ' on github.com\\n');
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/' + name + '.git']);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare]);
  execFileSync('git', ['push', '-q', '-u', 'origin', 'HEAD']);
  process.stdout.write('✓ Pushed commits to https://github.com/octocat/' + name + '.git\\n');
  process.exit(0);
}
process.exit(1);
`);
}

function seed() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-first-run-auto-')));
  const project = path.join(home, 'work', 'my-app');
  const other = path.join(home, 'work', 'other-app');
  const bin = path.join(home, 'stand-in');
  const github = path.join(home, 'github');
  for (const dir of [path.join(home, '.claude'), path.join(home, '.tars'), bin, project, other, github]) fs.mkdirSync(dir, { recursive: true });
  // A Node project with a test script and a lock file: the CI Tars offers runs `npm ci` and `npm run test`.
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'my-app', scripts: { test: 'node -e 1' } }, null, 2));
  fs.writeFileSync(path.join(project, 'package-lock.json'), '{}\n');
  // The second project is a repository with a first commit already, for the button alone.
  fs.writeFileSync(path.join(other, 'README.md'), '# other\n');
  git(other, 'init', '-q', '-b', 'main');
  git(other, 'add', '-A');
  git(other, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'one');
  // The user's own Claude Code settings, which the onboarding's write must keep.
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ numStartups: 0, theme: 'dark', projects: {} }, null, 2), { mode: 0o600 });
  // A git identity in the sandbox: safeGit hands git HOME, never GIT_AUTHOR_* (the VM has none of its own). And no
  // https for git: the CI's worktree fetches origin first (project-worktrees.ts), whose URL is github.com's; refused
  // at once, nothing leaves the machine (the stand-in's push goes to its bare repository by its pushurl).
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Sandbox User\n\temail = sandbox@example.com\n[protocol "https"]\n\tallow = never\n');
  const claude = standInClaude(bin);
  const gh = standInGh(bin, github);
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'projects.json'), JSON.stringify([project, other], null, 2));
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { claude, gh },
  }, null, 2));
  return { home, project, other, bin, github };
}

const team = [
  { name: 'Orchestrator', character: 'robot', provider: 'claude', permissionMode: 'auto', skills: [], role: 'orchestrator', savedPrompt: 'You orchestrate my-app.' },
  { name: 'Frontend', character: 'robot', provider: 'claude', permissionMode: 'auto', skills: [], worktreeBranch: 'feat/frontend', savedPrompt: 'You own the UI of my-app.' },
];

test('the first run signs in to GitHub, creates the private repository, applies the ticked setup at deploy, and pre-writes Claude Code\'s onboarding', async () => {
  test.setTimeout(5 * 60_000);
  const OUT = test.info().outputPath();
  fs.mkdirSync(OUT, { recursive: true });
  const { home, project, other, bin, github } = seed();
  const values: Record<string, unknown> = { project, other };
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: `${DEV_URL}/`, DOROTHY_API_PORT: PORT, DOROTHY_E2E: '1' },
  });
  const calls = path.join(bin, 'gh-calls.jsonl');
  const ghCalls = (): Array<{ args: string[]; cwd: string }> => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: { teams?: unknown } }).electronAPI?.teams, null, { timeout: 300_000 });
    const call = (fn: string, args: unknown[]) => page.evaluate(([f, a]) => {
      const [ns, name] = (f as string).split('.');
      const api = (window as unknown as { electronAPI: Record<string, Record<string, (...x: unknown[]) => unknown>> }).electronAPI;
      if (!api[ns]?.[name]) throw new Error(`electronAPI.${f} is not there`);
      return api[ns][name](...(a as unknown[]));
    }, [fn, args] as const);

    // 1. Claude Code signed in: its onboarding marked done, the user's keys kept.
    await call('claudeAccounts.list', []);
    const claudeJson = () => JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    await expect.poll(() => claudeJson().hasCompletedOnboarding, { timeout: 60_000 }).toBe(true);
    values.claudeJson = claudeJson();
    expect(values.claudeJson).toMatchObject({ numStartups: 0, theme: 'dark', projects: {}, hasCompletedOnboarding: true });
    expect(values.claudeJson).not.toHaveProperty('bypassPermissionsModeAccepted');

    // 2. GitHub signed out, then signed in through a Tars terminal the window types into.
    values.ghBefore = await call('github.status', []);
    expect(values.ghBefore).toMatchObject({ installed: true, signedIn: false });
    await page.evaluate(() => {
      const w = window as unknown as { __login: { data: string; exit: unknown }; electronAPI: { github: { onLoginData(cb: (e: { data: string }) => void): void; onLoginExit(cb: (e: unknown) => void): void } } };
      w.__login = { data: '', exit: null };
      w.electronAPI.github.onLoginData(e => { w.__login.data += e.data; });
      w.electronAPI.github.onLoginExit(e => { w.__login.exit = e; });
    });
    const started = await call('github.loginStart', [{ cols: 100, rows: 30 }]) as { success: boolean; ptyId: string };
    expect(started).toMatchObject({ success: true });
    const login = () => page.evaluate(() => (window as unknown as { __login: { data: string; exit: unknown } }).__login);
    await expect.poll(async () => (await login()).data, { timeout: 30_000 }).toContain('one-time code: ABCD-1234');
    expect(await call('github.loginWrite', [{ ptyId: started.ptyId, data: '\r' }])).toMatchObject({ success: true });
    await expect.poll(async () => (await login()).exit, { timeout: 30_000 }).toBeTruthy();
    const loginEnd = await login();
    fs.writeFileSync(path.join(OUT, 'login.txt'), loginEnd.data);
    values.loginExit = loginEnd.exit;
    expect(values.loginExit).toMatchObject({ ptyId: started.ptyId, exitCode: 0, gh: { installed: true, signedIn: true, account: 'octocat' } });
    expect(ghCalls().find(c => c.args[0] === 'auth' && c.args[1] === 'login')?.args).toEqual(['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https']);

    // 3. The button alone: a plain folder refused in one sentence before gh runs; a repository published, private.
    values.plainRefused = await call('github.createRepository', [project]);
    expect(values.plainRefused).toMatchObject({ success: false, code: 'not-a-repository' });
    expect(ghCalls().filter(c => c.args[0] === 'repo')).toEqual([]);
    values.otherCreated = await call('github.createRepository', [other]);
    expect(values.otherCreated).toEqual({ success: true, repository: 'octocat/other-app', url: 'https://github.com/octocat/other-app' });
    expect(ghCalls().filter(c => c.args[0] === 'repo')).toEqual([{ args: ['repo', 'create', 'other-app', '--private', '--source', '.', '--push'], cwd: other }]);
    expect(git(path.join(github, 'other-app.git'), 'rev-parse', 'main')).toBe(git(other, 'rev-parse', 'HEAD'));

    // 5. Refused by its own checks (Claude Code signed out): nothing of the list is written.
    fs.writeFileSync(path.join(bin, 'signed-out'), '');
    values.refused = await call('teams.deploy', [{ projectPath: project, members: team, brief: 'Build the login page.', startOnDeploy: false,
      setup: { repository: true, github: true, ci: true, claudeMd: true } }]);
    expect(values.refused).toMatchObject({ success: false, code: 'signed-out', setup: [] });
    expect(fs.existsSync(path.join(project, '.git'))).toBe(false);
    expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false);
    fs.rmSync(path.join(bin, 'signed-out'));

    // 6. (the Audit's NO-MERGE on #888) "See it" shows the CLAUDE.md of the team to deploy, the one the deploy writes.
    values.preview = await call('projectSetup.offer', [project, team]);
    const shown = (values.preview as { claudeMd: { state: string; content: string } }).claudeMd;
    expect(shown.state).toBe('offer');

    // 4. One deploy applies the ticked list in order, then makes the team.
    values.deployed = await call('teams.deploy', [{ projectPath: project, members: team, brief: 'Build the login page.', startOnDeploy: false,
      setup: { repository: true, github: true, ci: true, claudeMd: true } }]);
    const deployed = values.deployed as { success: boolean; setup: Array<{ step: string; done: boolean; text: string; branch?: string; repository?: string }> };
    expect(deployed).toMatchObject({ success: true, skipped: [] });
    expect(deployed.setup.map(s => [s.step, s.done])).toEqual([['repository', true], ['github', true], ['ci', true], ['claudeMd', true]]);
    for (const s of deployed.setup) expect(s.text, `${s.step}: one sentence`).toMatch(/^[^\n]+\.$/);
    expect(deployed.setup[1]).toMatchObject({ repository: 'octocat/my-app' });
    expect(deployed.setup[2]).toMatchObject({ branch: 'chore/ci' });
    // The repository: main, its files in the first commit, pushed to the stand-in GitHub.
    expect(git(project, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(project, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort()).toEqual(['package-lock.json', 'package.json']);
    expect(git(project, 'remote', 'get-url', 'origin')).toBe('https://github.com/octocat/my-app.git');
    expect(git(path.join(github, 'my-app.git'), 'rev-parse', 'main')).toBe(git(project, 'rev-parse', 'main'));
    // The CI: committed on chore/ci, not pushed, the checkout untouched.
    const ci = git(project, 'show', 'chore/ci:.github/workflows/ci.yml');
    fs.writeFileSync(path.join(OUT, 'ci.yml'), ci);
    expect(ci).toContain('npm run test');
    expect(fs.existsSync(path.join(project, '.github'))).toBe(false);
    expect(() => git(path.join(github, 'my-app.git'), 'rev-parse', '--verify', '--quiet', 'refs/heads/chore/ci')).toThrow();
    // CLAUDE.md: the team as deployed.
    const claudeMd = fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8');
    fs.writeFileSync(path.join(OUT, 'CLAUDE.md'), claudeMd);
    expect(claudeMd, 'the CLAUDE.md written is the one "See it" showed').toBe(shown.content);
    expect(claudeMd).toContain('**Orchestrator - my-app** (orchestrator)');
    expect(claudeMd).toContain('**Frontend - my-app**');
    expect(claudeMd).toContain('npm run test');
    // The orchestrator's first task: the brief, then the CI branch's delivery.
    const list = await page.evaluate(() => (window as unknown as { electronAPI: { agent: { list(): Promise<Array<{ name: string; role?: string; firstTask?: { text: string } }>> } } }).electronAPI.agent.list());
    values.agents = list.map(a => ({ name: a.name, role: a.role, firstTask: a.firstTask?.text ?? null }));
    const lead = list.find(a => a.name === 'Orchestrator - my-app');
    expect(lead?.firstTask?.text.startsWith('Build the login page.')).toBe(true);
    expect(lead?.firstTask?.text).toContain('Deliver the CI branch chore/ci as a pull request');
    expect(list.find(a => a.name === 'Frontend - my-app')?.firstTask).toBeUndefined();
    expect(ghCalls().filter(c => c.args[0] === 'repo').map(c => [c.args.join(' '), c.cwd])).toEqual([
      ['repo create other-app --private --source . --push', other],
      ['repo create my-app --private --source . --push', project],
    ]);

    await page.screenshot({ path: path.join(OUT, 'end.png') });
  } finally {
    values.ghCalls = ghCalls();
    if (fs.existsSync(path.join(home, '.claude.json'))) fs.copyFileSync(path.join(home, '.claude.json'), path.join(OUT, 'claude.json'));
    if (fs.existsSync(calls)) fs.copyFileSync(calls, path.join(OUT, 'gh-calls.jsonl'));
    recordValues(values);
    await app.close().catch(() => {});
  }
});
