import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * What git's failure says where gitRefusal (electron/core/chat-slots.ts) reads it with the error's cause: a chat's
 * first send, which makes its runner's worktree (electron/services/chat-runners.ts), and an agent's removal, which
 * removes its worktree (electron/core/agent-remove.ts).
 *
 * How this can fail, written before the code:
 * 1. The git that makes or removes the worktree does not start (the system refusing it, git gone since the calls
 *    before it): the chat answers "Its worktree could not be made: git refused it without saying why.", and the
 *    agent's removal "git could not remove it (git refused it without saying why)", where git never ran. Each must say
 *    the cause in words, never its code (ENOENT, EACCES) nor the error's message.
 * 2. A chat's runner keeps git's raw stderr: a fetch that fails logs the remote's URL with its credentials
 *    (https://user:token@host), where git's reason, its paths cut and its credentials out, is what the log needs.
 * 3. Over-correction: git's own refusal (a folder already there, its path) no longer reaches the page, cut as before.
 * 4. A folder that is gone: Node reports a working folder that does not exist as a spawn failure (ENOENT, syscall
 *    spawn), which reads as git not installed. A chat's worktree, or an agent's removal, in a project folder deleted
 *    under it says "the program is not installed" and sends the person to install git. safe-git refuses the folder
 *    first, as not found, through safeGit and safeGitSync alike, and git is not started.
 * 5. An agent's removal whose save of its uncommitted work fails (services/save-worktree-work.ts): the reason it kept
 *    the worktree carries git's stderr, cut at 300 characters, or the error's message: a remote's credentials, a
 *    file's full path, a spawn error's text. It must say git's reason through gitRefusal, or the cause in words, and
 *    keep the worktree's path, which is the user's own folder. Or, over-corrected, Tars's own reason is lost: no free
 *    wip name left reads as git refusing without saying why.
 * 6. A chat's first send in a project whose git cannot be read at all (git not installed, or the folder no
 *    repository): every call fails, the refs read as none, and the answer blames the default branch ("This project
 *    has no default branch to start a chat from"), where git's own reason, or the cause in words, must be. Or,
 *    over-corrected, a repository with no remote at all is refused.
 *
 * git is planted at safe-git (electron/utils/safe-git.ts), the one way Tars runs it: a case answers the calls it
 * names, and every other call reaches the real git.
 */

type Planted = { stdout: string } | { err: unknown } | undefined;
const h = vi.hoisted(() => ({
  git: null as null | ((args: string[]) => Planted),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('../../../electron/utils/safe-git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/utils/safe-git')>();
  return {
    ...actual,
    safeGit: async (cwd: string, args: string[], opts?: Parameters<typeof actual.safeGit>[2]) => {
      const p = h.git?.(args);
      if (!p) return actual.safeGit(cwd, args, opts);
      if ('err' in p) throw p.err;
      return { stdout: p.stdout, stderr: '' };
    },
    safeGitSync: (cwd: string, args: string[], opts?: Parameters<typeof actual.safeGitSync>[2]) => {
      const p = h.git?.(args);
      if (!p) return actual.safeGitSync(cwd, args, opts);
      if ('err' in p) throw p.err;
      return p.stdout;
    },
  };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { h.handlers.set(channel, fn); } },
}));
vi.setConfig({ testTimeout: 30_000 });

import { agents } from '../../../electron/core/agent-manager';
import { removeAgent } from '../../../electron/core/agent-remove';
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';
import { sendToChat } from '../../../electron/services/chat-runners';
import { gitRefusal } from '../../../electron/core/chat-slots';
import { errorCode } from '../../../electron/utils/answer-error';
import { safeGit, safeGitSync } from '../../../electron/utils/safe-git';
import type { AgentStatus } from '../../../electron/types';

const TOKEN = 'ghp_0123456789abcdefPLANTED';
/** git that never started: as execFile rejects when the system will not run it, with no stderr. */
const notStarted = (code: string) => Object.assign(new Error(`spawn ${os.homedir()}/bin/git ${code}`), {
  code, errno: -2, syscall: `spawn ${os.homedir()}/bin/git`, path: `${os.homedir()}/bin/git`, spawnargs: ['worktree'],
});
/** git that ran and refused, as execFile rejects: its exit status, and its stderr. */
const refused = (status: number, stderr: string) => Object.assign(new Error(`Command failed: git\n${stderr}`), { code: status, stdout: '', stderr });

let warned: ReturnType<typeof vi.spyOn>;
let errored: ReturnType<typeof vi.spyOn>;
const logged = () => [...warned.mock.calls, ...errored.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
const put = (id: string, project: string, fields: Partial<AgentStatus>) => agents.set(id, {
  id, name: id, status: 'idle', provider: 'claude', projectPath: project, skills: [], output: [],
  lastActivity: '2026-12-06T08:00:00.000Z', ...fields,
} as AgentStatus);

beforeEach(() => {
  h.git = null;
  agents.clear();
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  h.git = null;
  warned.mockRestore();
  errored.mockRestore();
});

describe("a chat's first send, whose worktree git cannot make", () => {
  // One store for the file: the chats' runners keep the first one they are given.
  let project = '';
  /** A chat with no runner yet, of a project with an orchestrator; git answers each call as `answer` says. */
  async function sendWith(answer: (args: string[]) => Planted): Promise<unknown> {
    if (!project) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-refusal-causes-'));
      project = path.join(dir, 'project');
      fs.mkdirSync(project);
      registerChatHandlers({ agents, file: path.join(dir, 'chats.json') });
    }
    put('lead', project, { role: 'orchestrator' });
    h.git = answer;
    const chat = (await h.handlers.get('chat:create')!({}, { projectPath: project, title: 'Release' })) as { id: string };
    return sendToChat(chat.id, 'rebase onto main');
  }
  /** The same, in a repository with origin, its fetch failing; git answers as `add` says for the worktree. */
  function send(add: Planted): Promise<unknown> {
    return sendWith((args) => {
      if (args[0] === 'remote') return { stdout: 'origin\n' };
      if (args[0] === 'fetch') return { err: refused(128, `fatal: unable to access 'https://someone:${TOKEN}@github.com/o/r.git/': Could not resolve host: github.com\n`) };
      if (args[0] === 'rev-parse' && args.includes('main^{commit}')) return { stdout: 'abc\n' };
      if (args[0] === 'worktree') return add;
      return { err: refused(1, '') };
    });
  }

  it.each([
    ['ENOENT', 'the program is not installed'],
    ['EACCES', 'the system did not allow it'],
  ])('1. git that does not start (%s): the cause in words', async (code, words) => {
    const answer = await send({ err: notStarted(code) });
    expect(answer).toEqual({ error: 'runner_failed', reason: `Its worktree could not be made: ${words}.` });
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(`${code}|spawn|${os.homedir()}`));
  });

  it("2. a fetch that fails: git's reason in the log, without the remote's credentials", async () => {
    await send({ err: notStarted('ENOENT') });
    expect(logged()).toContain("git fetch origin failed in");
    expect(logged()).toContain("unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com");
    expect(logged()).not.toContain(TOKEN);
  });

  it("3. git's own refusal, cut, as before", async () => {
    const answer = await send({ err: refused(128, `Preparing worktree (new branch 'chat/x')\nfatal: '${os.homedir()}/p/.worktrees/chat-x' already exists\n`) });
    expect(answer).toEqual({ error: 'runner_failed', reason: "Its worktree could not be made: 'chat-x' already exists." });
  });

  it.each([
    ['git that is not installed', () => notStarted('ENOENT'), 'the program is not installed'],
    ['a folder that is no repository', () => refused(128, 'fatal: not a git repository (or any of the parent directories): .git\n'), 'not a git repository (or any of the parent directories): .git'],
  ])("6. %s: git's reason or the cause in words, not the default branch", async (_label, err, why) => {
    const answer = await sendWith(() => ({ err: err() }));
    expect(answer).toEqual({ error: 'runner_failed', reason: `This project's git could not be read: ${why}.` });
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(`ENOENT|spawn|${os.homedir()}`));
  });

  it('6. a repository with no remote still starts its chat from its own main', async () => {
    let added: string[] = [];
    const answer = await sendWith((args) => {
      if (args[0] === 'remote') return { stdout: '' };
      if (args[0] === 'rev-parse' && args.includes('main^{commit}')) return { stdout: 'abc\n' };
      if (args[0] === 'worktree') {
        added = args;
        return { err: refused(128, 'fatal: stopped here by the test\n') };
      }
      return { err: refused(1, '') };
    });
    expect(added.at(-1)).toBe('main');
    expect(answer).toEqual({ error: 'runner_failed', reason: 'Its worktree could not be made: stopped here by the test.' });
  });
});

describe("an agent's removal, whose worktree git cannot remove", () => {
  it.each([
    ['ENOENT', 'the program is not installed'],
    ['EACCES', 'the system did not allow it'],
  ])('1. git that does not start (%s): the worktree kept, the cause in words', async (code, words) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-refusal-remove-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...process.env, LC_ALL: 'C' } }).toString().trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t.example');
    git('config', 'user.name', 'T');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const wt = path.join(repo, '.worktrees', 'feat-x');
    git('worktree', 'add', '-q', wt, '-b', 'feat/x');
    put('w1', repo, { worktreePath: wt, branchName: 'feat/x' });
    h.git = (args) => (args[0] === 'worktree' && args[1] === 'remove' ? { err: notStarted(code) } : undefined);

    const removed = await removeAgent('w1') as { success: boolean; worktreeKept?: string };

    expect(removed.success).toBe(true);
    expect(removed.worktreeKept).toBe(`git could not remove it (${words}), so its worktree was kept at ${wt}`);
    expect(fs.existsSync(wt)).toBe(true);
  });
});

describe("an agent's removal whose save fails", () => {
  /** A repository, and an agent's worktree in it holding work it has not committed. */
  function dirtyWorktree(): string {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-refusal-save-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...process.env, LC_ALL: 'C' } }).toString().trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t.example');
    git('config', 'user.name', 'T');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const wt = path.join(repo, '.worktrees', 'feat-x');
    git('worktree', 'add', '-q', wt, '-b', 'feat/x');
    fs.writeFileSync(path.join(wt, 'a.txt'), 'not committed');
    put('w1', repo, { worktreePath: wt, branchName: 'feat/x' });
    return wt;
  }
  const kept = async () => (await removeAgent('w1') as { success: boolean; worktreeKept?: string }).worktreeKept;

  it("5. git's reason, cut, or the cause in words, and the worktree's path", async () => {
    const wt = dirtyWorktree();
    const stderr = `error: could not lock '${os.homedir()}/private/index.lock' for https://bot:${TOKEN}@git.example.com/r.git\nfatal: index file corrupt`;
    h.git = (args) => (args[0] === 'read-tree' ? { err: refused(128, stderr) } : undefined);
    const said = await kept();
    expect(said).toBe("its uncommitted work could not be saved (could not lock 'index.lock' for https://git.example.com/r.git; index file corrupt), so its worktree was kept at " + wt);
    expect(said).not.toContain(TOKEN);
    expect(said).not.toContain('read-tree');
    expect(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8')).toBe('not committed');

    put('w1', path.dirname(path.dirname(wt)), { worktreePath: wt, branchName: 'feat/x' });
    h.git = (args) => (args[0] === 'read-tree' ? { err: notStarted('EACCES') } : undefined);
    expect(await kept()).toBe(`its uncommitted work could not be saved (the system did not allow it), so its worktree was kept at ${wt}`);
    expect(logged()).toContain(TOKEN);
  });

  it("5. no free wip name: Tars's own reason", async () => {
    const wt = dirtyWorktree();
    h.git = (args) => (args[0] === 'rev-parse' && args.includes('--verify') ? { stdout: 'taken' } : undefined);
    expect(await kept()).toBe(`its uncommitted work could not be saved (no free name for wip/w1), so its worktree was kept at ${wt}`);
  });
});

describe('a folder that is gone', () => {
  it('4. not found, through safeGit and safeGitSync, never git not installed, and git not started', async () => {
    const gone = path.join(fs.realpathSync(os.tmpdir()), `tars-folder-gone-${process.pid}`);
    expect(fs.existsSync(gone)).toBe(false);

    const failed = await safeGit(gone, ['status']).then(() => null, (e: unknown) => e);
    let failedSync: unknown = null;
    try { safeGitSync(gone, ['status']); } catch (e) { failedSync = e; }

    for (const err of [failed, failedSync]) {
      expect(err).toBeInstanceOf(Error);
      expect(errorCode(err)).toBe('missing');
      expect(gitRefusal('', err)).toBe('it was not found');
      expect(String((err as { syscall?: unknown }).syscall ?? '')).not.toMatch(/^spawn/);
    }
  });
});
