import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pushBlockEnv, loadBranchOf, loadHomeOf, makeLoadHome, loadTerminalEnv, loadSessionHome, loadStartPlaces } from '../../../electron/services/load-session';
import { shortIdOf } from '../../../electron/services/agent-tmp';
import { stepEnv } from '../../../electron/services/load-steps';
import { hasPosixModes } from '../../setup/platform-limits';
import { isValidBranchName, resolveWorktreePath } from '../../../electron/utils/worktree-path';

/**
 * What a load task's session is given (trace feature C3, part 2, 27/11): its branch and the environment that blocks
 * any push, through the session's environment alone (never the shared git config, never a hook).
 *
 * How it fails, written before the code:
 *  1. The push block: a push to a named remote or to a URL goes through; a fetch is blocked too; the block is written
 *     into a git config file; an environment that already carries GIT_CONFIG_COUNT has its entries overwritten (its
 *     settings lost) or ignored (the block not applied); a bogus count makes every git command of the session fail.
 *  2. The branch: two arrivals of one task (max_runs over 1, concurrent) take one branch; a task id the worktree guard
 *     refuses (a `:`, a space, `..`, a trailing `.` or `.lock`, a Windows device name, over the length) gives no branch
 *     or one outside `load/<run>/`; the branch lands its worktree outside the project's `.worktrees`.
 *  3. (The Audit's I-1 on #697, carried into #705 as I-2, written before the code: since windows are started from the
 *     back office, "no push, no pull request, no deploy" is held by the environment.) A load session's terminal is
 *     given Tars's whole environment less a few names: a token or key Tars inherited (GH_TOKEN, GITHUB_TOKEN,
 *     NPM_TOKEN, a cloud key), the SSH agent's socket, a pointer to the owner's config (XDG_CONFIG_HOME,
 *     GIT_CONFIG_GLOBAL, ZDOTDIR), a proxy carrying a password, or the owner's own provider keys its provider would add
 *     (keyEnvFor) reach it; or its HOME is the owner's (gh's stored login, ~/.npmrc, ~/.aws, ~/.netrc, ~/.gitconfig and
 *     the shell's profile read); or gh's config folder is not an empty one of its own; or git reads the system config
 *     (Xcode's names the keychain's credential helper) or any credential helper, or prompts. What the CLI needs must
 *     stay: the PATH, the locale, the terminal, Tars's identities and settings its provider sets, CODEX_HOME, pi's
 *     agent folder (where Tars writes its endpoint provider), opencode's content, and the push block. The same rules,
 *     with Windows' names (USERPROFILE, APPDATA, LOCALAPPDATA in the home; SystemRoot, ComSpec, PATHEXT kept).
 *  4. The arrival's home: inside its worktree (git would take its files for the session's), not fresh (what an earlier
 *     arrival or session left is read), readable by others, or a link put in its place is followed.
 *  5. A load agent's terminal gets the owner's HOME when it works in no worktree (the terminal its creation opens); or
 *     its starting context (startContextOf, in its trace) hashes the owner's instruction files where its CLI now reads
 *     its own home's (qwen's ~/.qwen, opencode's ~/.config), or its own home's where its CLI still reads the folders
 *     kept for it (codex's CODEX_HOME, pi's agent folder).
 */

let dir: string | undefined;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });

describe('the push block', () => {
  it('1: a push to a remote or a URL is refused, a fetch is not, and nothing is written to a git config', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-push-'));
    execFileSync('git', ['init', '-q', '--bare', path.join(dir, 'origin.git')]);
    execFileSync('git', ['clone', '-q', path.join(dir, 'origin.git'), path.join(dir, 'work')], { stdio: 'ignore' });
    const work = path.join(dir, 'work');
    git(work, ['commit', '-q', '--allow-empty', '-m', 'one']);
    expect(git(work, ['push', '-q', 'origin', 'HEAD:refs/heads/main']).status).toBe(0);
    git(work, ['commit', '-q', '--allow-empty', '-m', 'two']);
    const env = { ...process.env, ...pushBlockEnv(process.env) };
    expect(git(work, ['push', 'origin', 'HEAD:refs/heads/main'], env).status).not.toBe(0);
    expect(git(work, ['push', path.join(dir, 'origin.git'), 'HEAD:refs/heads/other'], env).status).not.toBe(0);
    expect(execFileSync('git', ['-C', path.join(dir, 'origin.git'), 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8' }).trim()).toBe('main');
    expect(execFileSync('git', ['-C', path.join(dir, 'origin.git'), 'log', '--format=%s', 'main'], { encoding: 'utf8' }).trim()).toBe('one');
    expect(git(work, ['fetch', 'origin'], env).status).toBe(0);
    expect(fs.readFileSync(path.join(work, '.git', 'config'), 'utf8')).not.toContain('pushInsteadOf');
  });

  it('1: entries already in the environment are kept, the block added after them; a bogus count is replaced', () => {
    expect(pushBlockEnv({})).toEqual({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.tars-load-push-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_0: '' });
    const kept = pushBlockEnv({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.pager', GIT_CONFIG_VALUE_0: 'cat', GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 'x' });
    expect(kept).toEqual({ GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'url.tars-load-push-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_2: '' });
    expect(pushBlockEnv({ GIT_CONFIG_COUNT: 'many' })).toEqual({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.tars-load-push-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_0: '' });
  });
});

describe('the branch of an arrival', () => {
  const RUN = '20261127-140000-a1b2';
  it('2: one per arrival, under load/<run>/, valid for the worktree guard, whatever the task id', () => {
    expect(loadBranchOf(RUN, 'retry-header', 1)).toBe(`load/${RUN}/retry-header-1`);
    expect(loadBranchOf(RUN, 'retry-header', 2)).not.toBe(loadBranchOf(RUN, 'retry-header', 1));
    for (const id of ['repo:issue 42', 'a..b', 'ends.', 'x.lock', 'nul', 'CON', ' spaced ', 'é/ü', '-dash', 'a'.repeat(300), '...']) {
      const b = loadBranchOf(RUN, id, 3);
      expect(b, id).toMatch(new RegExp(`^load/${RUN}/[^/]+-3$`));
      expect(isValidBranchName(b, 'win32'), `${id} on Windows`).toBe(true);
      expect(isValidBranchName(b, 'linux'), id).toBe(true);
      const where = resolveWorktreePath('/work/atlas', b);
      expect(where, id).toBeTruthy();
      expect(where!.startsWith(path.join('/work/atlas', '.worktrees') + path.sep), id).toBe(true);
    }
  });
});

describe('the environment of a load session (the Audit\'s I-1 on #697)', () => {
  const OWNER = {
    PATH: '/opt/bin:/usr/bin', HOME: '/home/someone', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TERM: 'xterm-256color', USER: 'someone', LOGNAME: 'someone', SHELL: '/bin/zsh',
    GH_TOKEN: 'gh-1', GITHUB_TOKEN: 'gh-2', NPM_TOKEN: 'npm-1', AWS_SECRET_ACCESS_KEY: 'aws-1', AWS_ACCESS_KEY_ID: 'aws-2', SOME_SERVICE_SECRET: 's-1', DEPLOY_PASSWORD: 'p-1',
    SSH_AUTH_SOCK: '/tmp/ssh-agent.sock', GH_CONFIG_DIR: '/home/someone/.config/gh', XDG_CONFIG_HOME: '/home/someone/.config', GIT_CONFIG_GLOBAL: '/home/someone/.gitconfig',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: 'osxkeychain', GIT_ASKPASS: '/usr/local/bin/askpass', ZDOTDIR: '/home/someone',
    CLAUDE_MGR_API_TOKEN: 'shared-1', TARS_ENDPOINT_TOKEN: 'tep-1', DOROTHY_E2E: '1',
    HTTPS_PROXY: 'http://proxy.example.invalid:3128', HTTP_PROXY: 'http://someone:pw@proxy.example.invalid:3128',
  };
  /** What a qwen-code agent's provider sets (qwen-code-provider.ts): Tars's identities and settings, and the owner's own key for qwen. */
  const QWEN = {
    DOROTHY_AGENT_ID: 'a-1', CLAUDE_AGENT_ID: 'a-1', CLAUDE_PROJECT_PATH: '/work/atlas', CLAUDE_PROVIDER: 'qwen-code',
    QWEN_CODE_SYSTEM_SETTINGS_PATH: '/home/someone/.tars/qwen-code/a-1.json', OPENAI_BASE_URL: 'http://127.0.0.1:31417/v1', OPENAI_MODEL: 'open-coder-1',
    OPENAI_API_KEY: 'the-owners-own-key', DASHSCOPE_API_KEY: 'another-of-the-owners-keys',
  };
  const home = '/work/atlas/.worktrees/load/run-1/fix-1.home';
  const git = {
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'url.tars-load-push-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_0: '', GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
  };

  it('3: an allowlist of Tars\'s own, its provider\'s settings without a key, a home of its own, gh with no config, git with no credential and no push', () => {
    const env = loadTerminalEnv('qwen-code', { inherited: OWNER, providerEnv: QWEN, home, platform: 'darwin', homeDir: '/home/someone' });
    expect(env).toEqual({
      PATH: '/opt/bin:/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TERM: 'xterm-256color', USER: 'someone', LOGNAME: 'someone', SHELL: '/bin/zsh',
      HTTPS_PROXY: 'http://proxy.example.invalid:3128',
      DOROTHY_AGENT_ID: 'a-1', CLAUDE_AGENT_ID: 'a-1', CLAUDE_PROJECT_PATH: '/work/atlas', CLAUDE_PROVIDER: 'qwen-code',
      QWEN_CODE_SYSTEM_SETTINGS_PATH: '/home/someone/.tars/qwen-code/a-1.json', OPENAI_BASE_URL: 'http://127.0.0.1:31417/v1', OPENAI_MODEL: 'open-coder-1',
      HOME: home, GH_CONFIG_DIR: path.join(home, '.config', 'gh'), ...git,
    });
  });

  it('3: the same git, gh and home rules as a step\'s; a step gets nothing of a provider and CI=1', () => {
    const session = loadTerminalEnv('codex', { inherited: OWNER, providerEnv: {}, home, platform: 'darwin', homeDir: '/home/someone' });
    const step = stepEnv(OWNER, home);
    for (const name of [...Object.keys(git), 'HOME', 'GH_CONFIG_DIR']) expect(step[name], name).toBe(session[name]);
    expect(step.CI).toBe('1');
    expect(session.CI).toBeUndefined();
    for (const env of [session, step]) {
      expect(Object.keys(env).filter(k => /TOKEN|SECRET|PASSWORD|(^|_)KEY(_|$)|API_?KEY|SSH_AUTH_SOCK|XDG_|ZDOTDIR|ASKPASS|GIT_CONFIG_(GLOBAL|SYSTEM)/.test(k) && !/^GIT_CONFIG_KEY_\d$/.test(k))).toEqual([]);
      expect(Object.values(env).join('\n')).not.toMatch(/gh-1|gh-2|npm-1|aws-|s-1|p-1|shared-1|tep-1|osxkeychain|pw@/);
    }
  });

  it('3: what each CLI needs stays: codex its CODEX_HOME, pi its agent folder (Tars\'s endpoint provider is there), opencode its content and no server of Tars\'s', () => {
    expect(loadTerminalEnv('codex', { inherited: OWNER, providerEnv: { CODEX_HOME: '/home/someone/.codex', OPENAI_API_KEY: 'k' }, home, platform: 'darwin', homeDir: '/home/someone' }))
      .toMatchObject({ CODEX_HOME: '/home/someone/.codex', HOME: home });
    expect(loadTerminalEnv('pi', { inherited: OWNER, providerEnv: { PI_CODING_AGENT_SESSION_DIR: '/home/someone/.tars/pi/a-1' }, home, platform: 'darwin', homeDir: '/home/someone' }))
      .toMatchObject({ PI_CODING_AGENT_DIR: path.join('/home/someone', '.pi', 'agent'), PI_CODING_AGENT_SESSION_DIR: '/home/someone/.tars/pi/a-1', HOME: home });
    expect(loadTerminalEnv('pi', { inherited: { ...OWNER, PI_CODING_AGENT_DIR: '/elsewhere/pi' }, providerEnv: {}, home, platform: 'darwin', homeDir: '/home/someone' }).PI_CODING_AGENT_DIR)
      .toBe('/elsewhere/pi');
    const provider = { 'tars-endpoint': { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:31417/v1', apiKey: '{env:TARS_ENDPOINT_TOKEN}' } } };
    const oc = loadTerminalEnv('opencode', { inherited: OWNER, providerEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider }) }, home, platform: 'darwin', homeDir: '/home/someone' });
    expect(JSON.parse(oc.OPENCODE_CONFIG_CONTENT)).toMatchObject({ provider, mcp: { tasmania: { enabled: false } } });
    expect(oc).toMatchObject({ OPENCODE_DISABLE_CLAUDE_CODE: '1', HOME: home, ...git });
  });

  it('3: on Windows, the same with its names: the profile folders in the home, the system\'s own kept, a name in any case', () => {
    const env = loadTerminalEnv('codex', {
      inherited: { Path: 'C:\\Windows\\system32', SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', PATHEXT: '.COM;.EXE', TEMP: 'C:\\Users\\someone\\AppData\\Local\\Temp',
        USERPROFILE: 'C:\\Users\\someone', APPDATA: 'C:\\Users\\someone\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\someone',
        Gh_Token: 'gh-1', GITHUB_TOKEN: 'gh-2' },
      providerEnv: {}, home: 'C:\\work\\atlas\\.worktrees\\load\\run-1\\fix-1.home', platform: 'win32', homeDir: 'C:\\Users\\someone',
    });
    const h = 'C:\\work\\atlas\\.worktrees\\load\\run-1\\fix-1.home';
    expect(env).toMatchObject({
      Path: 'C:\\Windows\\system32', SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', PATHEXT: '.COM;.EXE', TEMP: 'C:\\Users\\someone\\AppData\\Local\\Temp',
      HOME: h, USERPROFILE: h, APPDATA: path.win32.join(h, 'AppData', 'Roaming'), LOCALAPPDATA: path.win32.join(h, 'AppData', 'Local'), GH_CONFIG_DIR: path.win32.join(h, '.config', 'gh'),
    });
    for (const name of ['Gh_Token', 'GITHUB_TOKEN', 'HOMEDRIVE', 'HOMEPATH']) expect(env[name], name).toBeUndefined();
  });
});

describe('where a load session starts from', () => {
  it('5: its arrival\'s home, or one in its agent\'s own folder; its instruction files read where its CLI reads them', () => {
    const where = '/work/atlas/.worktrees/load/run-1/fix-1';
    expect(loadSessionHome({ id: 'a-1', worktreePath: where }, '/tars/tmp')).toBe(`${where}.home`);
    expect(loadSessionHome({ id: 'a-1' }, '/tars/tmp')).toBe(path.join('/tars/tmp', shortIdOf('a-1'), 'home'));
    const o = { codexHome: '/home/someone/.codex', inherited: {}, homeDir: '/home/someone' };
    expect(loadStartPlaces('qwen-code', `${where}.home`, o)).toEqual({ home: `${where}.home`, env: {} });
    expect(loadStartPlaces('opencode', `${where}.home`, o)).toEqual({ home: `${where}.home`, env: {} });
    expect(loadStartPlaces('codex', `${where}.home`, o)).toEqual({ home: `${where}.home`, env: { CODEX_HOME: '/home/someone/.codex' } });
    expect(loadStartPlaces('pi', `${where}.home`, o)).toEqual({ home: `${where}.home`, env: { PI_CODING_AGENT_DIR: path.join('/home/someone', '.pi', 'agent') } });
    expect(loadStartPlaces('pi', `${where}.home`, { ...o, inherited: { PI_CODING_AGENT_DIR: '/elsewhere/pi' } }).env).toEqual({ PI_CODING_AGENT_DIR: '/elsewhere/pi' });
  });
});

describe('the home of an arrival', () => {
  it('4: beside its worktree, never in it; made fresh, its own, with an empty gh config folder; a link in its place removed, never followed', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-home-'));
    const where = path.join(dir, 'atlas', '.worktrees', 'load', 'run-1', 'fix-1');
    const home = loadHomeOf(where);
    expect(path.dirname(home)).toBe(path.dirname(where));
    expect(home.startsWith(where + path.sep)).toBe(false);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, '.npmrc'), '//registry.example.invalid/:_authToken=left-by-an-earlier-arrival\n');
    expect(makeLoadHome(home, { fresh: true })).toBe(home);
    expect(fs.readdirSync(home, { recursive: true }).map(String).sort()).toEqual(['.config', path.join('.config', 'gh')]);
    if (hasPosixModes()) expect(fs.statSync(home).mode & 0o777).toBe(0o700);
    // Kept as it is when not asked fresh (a test after its session reads what the setup put there).
    fs.writeFileSync(path.join(home, 'kept.txt'), 'x');
    makeLoadHome(home, { fresh: false });
    expect(fs.existsSync(path.join(home, 'kept.txt'))).toBe(true);
    // A link a session put in its place: removed as a link, the folder it pointed at untouched.
    const owners = path.join(dir, 'owners-home');
    fs.mkdirSync(owners);
    fs.writeFileSync(path.join(owners, 'keep.txt'), 'the owner\'s\n');
    fs.rmSync(home, { recursive: true });
    fs.symlinkSync(owners, home, 'dir');
    makeLoadHome(home, { fresh: false });
    expect(fs.lstatSync(home).isSymbolicLink()).toBe(false);
    expect(fs.readdirSync(owners)).toEqual(['keep.txt']);
    expect(fs.readFileSync(path.join(owners, 'keep.txt'), 'utf8')).toBe('the owner\'s\n');
  });
});
