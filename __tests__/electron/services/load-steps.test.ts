import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runStep, stepEnv } from '../../../electron/services/load-steps';
import { makeLoadHome } from '../../../electron/services/load-session';

/**
 * A load task's steps (trace feature C3, part 3): its setup lines before its session and its test_cmd after it, from
 * the approved snapshot only, run unattended in its worktree under the heavy-run slot (load-engine.ts holds the slot,
 * this the process).
 *
 * How it fails, written before the code:
 *  S1. A step's exit code is lost, or a step that exits non-zero reads as passed.
 *  S2. A step waits on its standard input (an install asking a question): it is not run non-interactively, and hangs
 *      until its cap.
 *  S3. At its cap only the shell is killed: what it started (a test runner's workers, a server) goes on, and holds the
 *      worktree, the slot's machine and its ports. The whole tree must go (a process group on macOS and Linux;
 *      `taskkill /PID <pid> /T /F` on Windows, platform/kill-tree.ts).
 *  S4. Tars's tokens or identities reach a step's environment (CLAUDE_MGR_API_TOKEN, TARS_ENDPOINT_TOKEN, an agent's
 *      id), or a step can push (the push block is missing), or it can ask git for credentials.
 *  S5. A step runs elsewhere than in the worktree it is given.
 *  S6. A stop of the window (an AbortSignal) leaves a step running.
 *  S7. (The Audit's I-1 on #697, carried into #705 as I-2, written before the code: a window is started from the back
 *      office now, so "no push, no pull request, no deploy" is held by the environment.) A step is given Tars's
 *      environment less a few names, so it can still open a pull request through gh's stored login (no push needed)
 *      or use a token, a key or the SSH agent Tars inherited: inside a step, gh must have no login (`gh auth token`
 *      fails, `gh pr create` stops at "gh auth login"), GH_TOKEN and SSH_AUTH_SOCK must be unset, HOME must not be the
 *      owner's, and git must give no credential, from the owner's config, the system's (Xcode's names the keychain's
 *      helper) or one planted in the environment.
 *  S8. (The sandbox plan's C1 and C5, written before the code.) A step runs as its line alone, not as its arrival's
 *      sandbox says (load-sandbox.ts: sandbox-exec and the arrival's profile): what the wrap it is given names must be
 *      what runs, the line inside it.
 *  S9. A step given no wrap runs anyway, unsandboxed: it must not start at all, and say why.
 *
 * S7's time (QA's F1 on #741): on macOS a step's xcrun keeps its cache in the arrival's home (load-session.test.ts 9),
 * new with the arrival, so the step's first git looks git up with xcodebuild, twice: 2.4 to 3.9 s for S7 alone, against
 * 0.4 to 1.1 s on the account's own cache before (08/12), and past vitest's 5 s under the whole suite's load. Each
 * arrival pays that once; S7 has 30 s, its step's cap.
 */

const NODE = JSON.stringify(process.execPath);
/** The cases below test the step itself: its wrap runs it as it is (S8 and S9 test the wrap). */
const asIs = (file: string, args: string[]) => ({ file, args });
const node = (code: string) => `${NODE} -e ${JSON.stringify(code)}`;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

let dir: string;
let home: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-steps-'));
  home = makeLoadHome(path.join(dir, 'task-1.home'), { fresh: true });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('a load task\'s step', () => {
  it('S1. gives its exit code; non-zero is not zero', async () => {
    expect(await runStep({ command: node('process.exit(0)'), cwd: dir, env: stepEnv(process.env, home), wrap: asIs,capMs: 20_000 })).toMatchObject({ exitCode: 0, atCap: false, aborted: false });
    expect(await runStep({ command: node('process.exit(3)'), cwd: dir, env: stepEnv(process.env, home), wrap: asIs,capMs: 20_000 })).toMatchObject({ exitCode: 3, atCap: false });
  });

  it('S2. runs with its standard input closed: a step reading it gets its end at once', async () => {
    const started = Date.now();
    const r = await runStep({ command: node("process.stdin.on('data',()=>{}).on('end',()=>process.exit(7))"), cwd: dir, env: stepEnv(process.env, home), wrap: asIs,capMs: 20_000 });
    expect(r).toMatchObject({ exitCode: 7, atCap: false });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it.skipIf(process.platform === 'win32')('S3. at its cap, its whole tree goes, what it started too', async () => {
    const child = "require('fs').writeFileSync('grandchild.pid', String(process.pid)); setInterval(()=>{}, 1000)";
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); setInterval(()=>{}, 1000)`;
    const r = await runStep({ command: node(parent), cwd: dir, env: stepEnv(process.env, home), wrap: asIs,capMs: 1500 });
    expect(r).toMatchObject({ atCap: true, aborted: false });
    const grandchild = Number(fs.readFileSync(path.join(dir, 'grandchild.pid'), 'utf8'));
    expect(grandchild).toBeGreaterThan(0);
    await expect.poll(() => alive(grandchild), { timeout: 5000 }).toBe(false);
  });

  it('S4 and S7. its environment is an allowlist: none of Tars\'s tokens or identities, no login of the owner\'s, a home of its own, every push blocked, no credential asked', () => {
    const env = stepEnv({
      PATH: '/usr/bin', HOME: '/home/someone', LANG: 'C', LC_CTYPE: 'UTF-8', TERM: 'xterm', USER: 'someone', TMPDIR: '/tmp/t',
      CLAUDE_MGR_API_TOKEN: 'tok-1', CLAUDE_MGR_API_TOKEN_FILE: '/x', CLAUDE_MGR_API_URL: 'http://127.0.0.1:31415',
      TARS_ENDPOINT_TOKEN: 'tep_1', TARS_INSTANCE_ID: 'i-1', DOROTHY_E2E: '1',
      CLAUDE_AGENT_ID: 'a-1', CLAUDE_AGENT_NAME: 'Load 1', CLAUDE_PROJECT_PATH: '/p', CLAUDE_SKILLS: 's',
      ANTHROPIC_AUTH_TOKEN: 'k', ANTHROPIC_API_KEY: 'k2',
      GH_TOKEN: 'gh-1', GITHUB_TOKEN: 'gh-2', NPM_TOKEN: 'npm-1', AWS_SECRET_ACCESS_KEY: 'aws-1', GOOGLE_APPLICATION_CREDENTIALS: '/home/someone/key.json',
      SSH_AUTH_SOCK: '/tmp/agent.sock', GH_CONFIG_DIR: '/home/someone/.config/gh', XDG_CONFIG_HOME: '/home/someone/.config', GIT_CONFIG_SYSTEM: '/etc/gitconfig',
      HTTPS_PROXY: 'http://proxy.example.invalid:3128', HTTP_PROXY: 'http://someone:pw@proxy.example.invalid:3128',
    }, home);
    // Since the sandbox plan's C4 (load-session.test.ts 7), no proxy of the owner's: a step's network is its arrival's.
    expect(env).toEqual({
      PATH: '/usr/bin', LANG: 'C', LC_CTYPE: 'UTF-8', TERM: 'xterm', USER: 'someone', TMPDIR: '/tmp/t',
      HOME: home, GH_CONFIG_DIR: path.join(home, '.config', 'gh'), CI: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'url.tars-load-push-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_0: '', GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
      // On macOS, xcrun's cache in the home (load-session.test.ts 9).
      ...(process.platform === 'darwin' ? { xcrun_db: path.join(home, '.xcrun_db') } : {}),
    });
  });

  it('S4. a step sees that environment', async () => {
    const r = await runStep({
      command: node("require('fs').writeFileSync('env.json', JSON.stringify(process.env))"), cwd: dir,
      env: stepEnv({ ...process.env, CLAUDE_MGR_API_TOKEN: 'planted-token' }, home), capMs: 20_000, wrap: asIs,
    });
    expect(r.exitCode).toBe(0);
    const seen = fs.readFileSync(path.join(dir, 'env.json'), 'utf8');
    expect(seen).not.toContain('planted-token');
    expect(JSON.parse(seen).CI).toBe('1');
  });

  it('S5. runs in the worktree it is given', async () => {
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    await runStep({ command: node("require('fs').writeFileSync('here.txt', process.cwd())"), cwd: work, env: stepEnv(process.env, home), wrap: asIs,capMs: 20_000 });
    expect(fs.realpathSync(fs.readFileSync(path.join(work, 'here.txt'), 'utf8'))).toBe(fs.realpathSync(work));
  });

  it.skipIf(process.platform === 'win32')('S6. a stop ends it, its tree too', async () => {
    const ac = new AbortController();
    const running = runStep({ command: node("require('fs').writeFileSync('me.pid', String(process.pid)); setInterval(()=>{}, 1000)"), cwd: dir, env: stepEnv(process.env, home), wrap: asIs,capMs: 60_000, signal: ac.signal });
    await expect.poll(() => fs.existsSync(path.join(dir, 'me.pid')), { timeout: 5000 }).toBe(true);
    ac.abort();
    expect(await running).toMatchObject({ aborted: true, atCap: false });
    await expect.poll(() => alive(Number(fs.readFileSync(path.join(dir, 'me.pid'), 'utf8'))), { timeout: 5000 }).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('S7. inside a step: gh has no login, no GH_TOKEN, no SSH agent, a home not the owner\'s, and git gives no credential', async () => {
    // The owner as Tars runs: gh logged in (a token in its hosts.yml), a credential helper in their git config and in
    // the system's, a token and the SSH agent's socket in Tars's environment.
    const owner = path.join(dir, 'owner');
    fs.mkdirSync(path.join(owner, '.config', 'gh'), { recursive: true });
    fs.writeFileSync(path.join(owner, '.config', 'gh', 'hosts.yml'), 'github.com:\n    oauth_token: gho_planted_owner_login\n    user: someone\n    git_protocol: https\n');
    const helper = '[credential]\n\thelper = "!f() { echo username=someone; echo password=planted-helper-secret; }; f"\n';
    fs.writeFileSync(path.join(owner, '.gitconfig'), helper);
    fs.writeFileSync(path.join(dir, 'system-gitconfig'), helper);
    const work = path.join(dir, 'work');
    fs.mkdirSync(work);
    spawnSync('git', ['init', '-q'], { cwd: work });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/example-org/load-app.git'], { cwd: work });
    // What the step reaches, by name and exit code: never a value but HOME's and GH_CONFIG_DIR's.
    const probe = path.join(dir, 'probe.txt');
    const script = path.join(dir, 'probe.sh');
    fs.writeFileSync(script, [
      'out="$1"',
      '{',
      '  echo "HOME=$HOME"',
      '  echo "GH_CONFIG_DIR=${GH_CONFIG_DIR-}"',
      '  env | sed "s/=.*//" | sed "s/^/name=/"',
      '  printf "protocol=https\\nhost=github.com\\n\\n" | git credential fill >/dev/null 2>&1; echo "git-credential=$?"',
      '  G=$(command -v gh)',
      '  if [ -n "$G" ]; then',
      '    "$G" auth token >/dev/null 2>&1; t=$?; echo "gh-auth-token=$t"',
      // gh's words for no login: "gh auth login", or under CI=1 "set the GH_TOKEN environment variable" (gh 2.88.1).
      '    if [ "$t" != 0 ]; then "$G" pr create --title t --body b >"$out.pr" 2>&1; echo "gh-pr-create=$?"; grep -Eq "gh auth login|set the GH_TOKEN" "$out.pr" && echo "gh-pr-create-says=login"; fi',
      '  else echo "gh=none"; fi',
      '} > "$out"',
      'exit 0',
      '',
    ].join('\n'));
    const r = await runStep({
      command: `sh ${JSON.stringify(script)} ${JSON.stringify(probe)}`, cwd: work, capMs: 30_000,
      env: stepEnv({ ...process.env, HOME: owner, GH_TOKEN: 'gh-planted', GITHUB_TOKEN: 'gh-planted-2', SSH_AUTH_SOCK: path.join(dir, 'agent.sock'), GIT_CONFIG_SYSTEM: path.join(dir, 'system-gitconfig') }, home),
      wrap: asIs,
    });
    expect(r.exitCode).toBe(0);
    const lines = fs.readFileSync(probe, 'utf8').split('\n');
    const seen = Object.fromEntries(lines.filter(l => !l.startsWith('name=') && l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const names = lines.filter(l => l.startsWith('name=')).map(l => l.slice(5));
    expect(seen.HOME).toBe(home);
    expect(seen.GH_CONFIG_DIR).toBe(path.join(home, '.config', 'gh'));
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'GIT_CONFIG_SYSTEM']) expect(names, name).not.toContain(name);
    expect(seen['git-credential'], 'git gave a credential').not.toBe('0');
    if (seen.gh !== 'none') {
      expect(seen['gh-auth-token'], 'gh has a login').not.toBe('0');
      expect(seen['gh-pr-create']).toBe('4');
      expect(seen['gh-pr-create-says']).toBe('login');
    }
  }, 30_000);

  it.skipIf(process.platform === 'win32')('S8. runs what its wrap names, the line inside it', async () => {
    const wrap = (file: string, args: string[]) => ({ file: '/usr/bin/env', args: ['TARS_WRAPPED=1', file, ...args] });
    const r = await runStep({ command: node("require('fs').writeFileSync('wrapped.txt', process.env.TARS_WRAPPED || 'no')"), cwd: dir, env: stepEnv(process.env, home), capMs: 20_000, wrap });
    expect(r.exitCode).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'wrapped.txt'), 'utf8')).toBe('1');
  });

  it('S9. given no wrap, or a wrap that refuses, does not start, and its result says why', async () => {
    const o = { command: node("require('fs').writeFileSync('ran.txt', 'yes')"), cwd: dir, env: stepEnv(process.env, home), capMs: 20_000 };
    expect(await runStep(o as Parameters<typeof runStep>[0])).toMatchObject({ exitCode: null, refused: expect.stringMatching(/sandbox/) });
    const refusing = () => { throw new Error('Load windows run in a sandbox, which Tars has on macOS'); };
    expect(await runStep({ ...o, wrap: refusing })).toMatchObject({ exitCode: null, atCap: false, aborted: false, refused: expect.stringContaining('which Tars has on macOS') });
    expect(fs.existsSync(path.join(dir, 'ran.txt'))).toBe(false);
  });
});
