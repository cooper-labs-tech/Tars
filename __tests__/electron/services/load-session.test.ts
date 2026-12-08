import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pushBlockEnv, loadBranchOf, loadHomeOf, makeLoadHome, loadTerminalEnv, loadStepEnv, loadSessionHome, loadStartPlaces, piFoldersOf } from '../../../electron/services/load-session';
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
 *     (Since the sandbox plan's step 7, item 6: CODEX_HOME and pi's folders are the arrival's own.)
 *  4. The arrival's home: inside its worktree (git would take its files for the session's), not fresh (what an earlier
 *     arrival or session left is read), readable by others, or a link put in its place is followed.
 *  5. A load agent's terminal gets the owner's HOME when it works in no worktree (the terminal its creation opens); or
 *     its starting context (startContextOf, in its trace) hashes the owner's instruction files where its CLI now reads
 *     its own home's (qwen's ~/.qwen, opencode's ~/.config), or its own home's where its CLI still reads the folders
 *     kept for it (codex's CODEX_HOME, pi's agent folder).
 *  6. (The sandbox plan's step 7, written before the code.) The sandbox lets a session write its worktree and its
 *     arrival's home only, so a CLI that keeps its own folders elsewhere cannot run: codex's CODEX_HOME is the owner's
 *     (or one Tars's provider or environment names), pi's agent folder the owner's and its sessions' under Tars's data
 *     folder; or those folders are not made before the CLI starts (codex refuses a CODEX_HOME that is not there), or
 *     made for a CLI that does not use them; or Tars writes pi's endpoint provider, or reads pi's sessions, elsewhere
 *     than the folders the session's pi was given; or another agent's are moved. opencode runs its file watcher or its
 *     default plugins (each waits on what the sandbox does not open: the plan's § 3), with or without the option.
 *  7. (The sandbox plan's C4, written before the code.) A load step or session reaches the network around its
 *     arrival's egress proxy: its environment lacks the proxy (HTTPS_PROXY, HTTP_PROXY and their lower-case forms, at
 *     http://127.0.0.1:<its port>) when its arrival has one, keeps the owner's own proxy (with or without a password)
 *     in either case, or sends Tars's API and the endpoint proxy, on 127.0.0.1, through it (NO_PROXY). (The Audit's I-3
 *     on #739, written before the code:) or Node's own fetch is not told to take it (NODE_USE_ENV_PROXY=1).
 *  8. (The sandbox plan's C5, written before the code.) A load terminal's environment does not say it is a load
 *     session's (TARS_LOAD_SESSION=1, core/load-sandbox-env.ts), so a caller that builds it for an agent the fleet
 *     does not know as a load agent opens it unsandboxed; or a step's says it (a step is no terminal).
 *  9. (QA's F1 on #741, written before the code.) On macOS, /usr/bin's git, make, clang and python3 are xcrun's
 *     shims, and xcrun keeps its lookups' cache in the account's temporary folder (confstr's DARWIN_USER_TEMP_DIR,
 *     never TMPDIR), which the arrival's sandbox neither reads nor writes: each call of a shim, in a step or a
 *     session, runs xcodebuild again (4.6 to 6.2 s a git call, measured on 08/12). A step's or a session's environment
 *     names no cache xcrun can keep (xcrun_db, an absolute file), or one outside the arrival's home, or the owner's it
 *     inherited, or a step's differs from its session's (the session would look every tool up again); or it is named
 *     on Linux or Windows, where there is no xcrun.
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
    // 7: the owner's own proxy is not kept (a load session goes out through its arrival's egress proxy only).
    expect(env).toEqual({
      PATH: '/opt/bin:/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TERM: 'xterm-256color', USER: 'someone', LOGNAME: 'someone', SHELL: '/bin/zsh',
      DOROTHY_AGENT_ID: 'a-1', CLAUDE_AGENT_ID: 'a-1', CLAUDE_PROJECT_PATH: '/work/atlas', CLAUDE_PROVIDER: 'qwen-code',
      QWEN_CODE_SYSTEM_SETTINGS_PATH: '/home/someone/.tars/qwen-code/a-1.json', OPENAI_BASE_URL: 'http://127.0.0.1:31417/v1', OPENAI_MODEL: 'open-coder-1',
      HOME: home, GH_CONFIG_DIR: path.join(home, '.config', 'gh'), ...git,
      // 9: xcrun's cache, where the sandbox lets it write.
      xcrun_db: path.join(home, '.xcrun_db'),
      // 8: it says it is a load session's: it opens in its arrival's sandbox or not at all.
      TARS_LOAD_SESSION: '1',
    });
    expect(stepEnv(OWNER, home).TARS_LOAD_SESSION).toBeUndefined();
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

  it('3, 6: codex\'s CODEX_HOME and pi\'s agent and session folders in the arrival\'s home, whatever is named elsewhere; opencode its content, no server of Tars\'s, its watcher and default plugins off', () => {
    expect(loadTerminalEnv('codex', { inherited: { ...OWNER, CODEX_HOME: '/home/someone/.codex-of-the-shell' }, providerEnv: { CODEX_HOME: '/home/someone/.codex', OPENAI_API_KEY: 'k' }, home, platform: 'darwin' }))
      .toMatchObject({ CODEX_HOME: path.join(home, '.codex'), HOME: home });
    expect(loadTerminalEnv('pi', { inherited: { ...OWNER, PI_CODING_AGENT_DIR: '/elsewhere/pi' }, providerEnv: { PI_CODING_AGENT_SESSION_DIR: '/home/someone/.tars/pi/a-1' }, home, platform: 'darwin' }))
      .toMatchObject({ PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'), PI_CODING_AGENT_SESSION_DIR: path.join(home, '.pi', 'agent', 'sessions'), HOME: home });
    const provider = { 'tars-endpoint': { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:31417/v1', apiKey: '{env:TARS_ENDPOINT_TOKEN}' } } };
    for (const instructionFiles of [true, false]) {
      const oc = loadTerminalEnv('opencode', { inherited: OWNER, providerEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider }) }, home, platform: 'darwin', instructionFiles });
      expect(JSON.parse(oc.OPENCODE_CONFIG_CONTENT)).toMatchObject({ provider, mcp: { tasmania: { enabled: false } } });
      expect(oc).toMatchObject({ OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: '1', OPENCODE_DISABLE_DEFAULT_PLUGINS: '1', HOME: home, ...git });
    }
    // Another CLI is given none of them.
    const qwen = loadTerminalEnv('qwen-code', { inherited: OWNER, providerEnv: {}, home, platform: 'darwin' });
    for (const name of ['CODEX_HOME', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'OPENCODE_DISABLE_DEFAULT_PLUGINS']) expect(qwen[name], name).toBeUndefined();
  });

  it('7: its arrival\'s egress proxy for a session and a step, Tars\'s own addresses not through it; none of the owner\'s', () => {
    const egress = 'http://127.0.0.1:41234';
    // NODE_USE_ENV_PROXY: Node's own fetch takes the proxy only when told (the Audit's I-3 on #739).
    const proxied = {
      HTTPS_PROXY: egress, HTTP_PROXY: egress, https_proxy: egress, http_proxy: egress, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
      NODE_USE_ENV_PROXY: '1',
    };
    const owners = { ...OWNER, http_proxy: 'http://proxy.example.invalid:3128', ALL_PROXY: 'socks5://proxy.example.invalid:1080', NO_PROXY: 'example.invalid' };
    expect(loadTerminalEnv('qwen-code', { inherited: owners, providerEnv: QWEN, home, platform: 'darwin', egressPort: 41234 })).toMatchObject(proxied);
    expect(stepEnv(owners, home, 41234)).toMatchObject({ ...proxied, CI: '1' });
    for (const env of [loadTerminalEnv('qwen-code', { inherited: owners, providerEnv: QWEN, home, platform: 'darwin' }), stepEnv(owners, home)]) {
      expect(Object.keys(env).filter(k => /proxy/i.test(k))).toEqual([]);
    }
  });

  it('9: on macOS, xcrun keeps its cache in the arrival\'s home, the same file for a step and its session; none elsewhere', () => {
    const owners = { ...OWNER, xcrun_db: '/var/folders/xy/someone/T/xcrun_db' };
    const session = loadTerminalEnv('claude', { inherited: owners, providerEnv: {}, home, platform: 'darwin' });
    const step = loadStepEnv(owners, home, 'darwin');
    const db = session.xcrun_db ?? '';
    expect(path.isAbsolute(db), 'xcrun ignores a relative xcrun_db').toBe(true);
    expect(path.dirname(db)).toBe(home);
    expect(step.xcrun_db).toBe(session.xcrun_db);
    for (const platform of ['linux', 'win32'] as const) {
      expect(loadStepEnv(owners, home, platform).xcrun_db, platform).toBeUndefined();
      expect(loadTerminalEnv('codex', { inherited: owners, providerEnv: {}, home, platform }).xcrun_db, platform).toBeUndefined();
    }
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
      CODEX_HOME: path.win32.join(h, '.codex'),
    });
    for (const name of ['Gh_Token', 'GITHUB_TOKEN', 'HOMEDRIVE', 'HOMEPATH']) expect(env[name], name).toBeUndefined();
  });
});

describe('where a load session starts from', () => {
  it('5: its arrival\'s home, or one in its agent\'s own folder; its instruction files read where its CLI reads them', () => {
    const where = '/work/atlas/.worktrees/load/run-1/fix-1';
    expect(loadSessionHome({ id: 'a-1', worktreePath: where }, '/tars/tmp')).toBe(`${where}.home`);
    expect(loadSessionHome({ id: 'a-1' }, '/tars/tmp')).toBe(path.join('/tars/tmp', shortIdOf('a-1'), 'home'));
    const home = `${where}.home`;
    expect(loadStartPlaces('qwen-code', home)).toEqual({ home, env: {} });
    expect(loadStartPlaces('opencode', home)).toEqual({ home, env: {} });
    // 6: codex's and pi's folders are the arrival's own, whatever the owner's are.
    expect(loadStartPlaces('codex', home)).toEqual({ home, env: { CODEX_HOME: path.join(home, '.codex') } });
    expect(loadStartPlaces('pi', home)).toEqual({ home, env: { PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent') } });
  });

  it('6: a load agent\'s pi folders are its arrival\'s; another agent\'s are the owner\'s agent folder and its own under Tars\'s data folder', () => {
    const where = '/work/atlas/.worktrees/load/run-1/fix-1';
    const o = { inherited: { PI_CODING_AGENT_DIR: '/elsewhere/pi' }, homeDir: '/home/someone', dataDir: '/home/someone/.tars' };
    expect(piFoldersOf({ id: 'a-1', load: true, worktreePath: where }, o))
      .toEqual({ agentDir: path.join(`${where}.home`, '.pi', 'agent'), sessionDir: path.join(`${where}.home`, '.pi', 'agent', 'sessions') });
    expect(piFoldersOf({ id: 'a-1' }, o)).toEqual({ agentDir: '/elsewhere/pi', sessionDir: path.join('/home/someone/.tars', 'pi', 'sessions', 'a-1') });
    expect(piFoldersOf({ id: 'a-1' }, { ...o, inherited: {} }).agentDir).toBe(path.join('/home/someone', '.pi', 'agent'));
    // A worktree on an agent that is no load agent moves nothing.
    expect(piFoldersOf({ id: 'a-1', worktreePath: where }, o).agentDir).toBe('/elsewhere/pi');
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

  it('6: its CLI\'s own folders made in it for its terminal: codex\'s, pi\'s with its sessions\', none for another CLI', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-home-'));
    const home = loadHomeOf(path.join(dir, 'atlas', '.worktrees', 'load', 'run-1', 'fix-1'));
    makeLoadHome(home, { fresh: true, cli: 'qwen-code' });
    expect(fs.readdirSync(home, { recursive: true }).map(String).sort()).toEqual(['.config', path.join('.config', 'gh')]);
    makeLoadHome(home, { fresh: false, cli: 'codex' });
    expect(fs.statSync(path.join(home, '.codex')).isDirectory()).toBe(true);
    makeLoadHome(home, { fresh: false, cli: 'pi' });
    expect(fs.statSync(path.join(home, '.pi', 'agent', 'sessions')).isDirectory()).toBe(true);
    if (hasPosixModes()) for (const d of ['.codex', '.pi', path.join('.pi', 'agent'), path.join('.pi', 'agent', 'sessions')]) expect(fs.statSync(path.join(home, d)).mode & 0o777, d).toBe(0o700);
    // A fresh one, for another arrival: none of them left.
    makeLoadHome(home, { fresh: true });
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
  });
});
