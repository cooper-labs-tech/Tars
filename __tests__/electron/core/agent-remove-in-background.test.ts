/**
 * Deleting an agent no longer holds Tars while git deletes its worktree (BAC-647, the owner's decision of 10/12, after
 * T3 Code's #52154). `git worktree remove --force` ran through execFileSync in the main process: for a worktree with a
 * node_modules, the window and the local API answered nothing until git had deleted every file.
 *
 * How it fails, written before the code (2026-12-11):
 * 1. The removal holds the main process: no timer, no IPC call, no API request is served while git deletes, and the
 *    window's Delete answers only once git is done.
 * 2. Over-correction: a removal that ends quickly (a small worktree) is no longer awaited, so the folder is still on
 *    disk when Delete answers, and the answer no longer says what it used to.
 * 3. Over-correction: a refusal git gives at once (a locked worktree) is no longer in the answer, as it was.
 * 4. The removal fails after Delete has answered, and nobody is told: the folder stays on disk with no word. It must be
 *    said once, in one sentence that names the agent, git's reason and where the folder is.
 * 5. Tars quits while git deletes: git is stopped halfway, and the worktree is left half deleted. git must run in a
 *    process group of its own, which neither a quit nor a signal to Tars's group reaches, and finish.
 * 6. While git deletes the folder, a new agent is given it (New agent on the same branch reuses a folder that exists):
 *    its files go with the removal. A folder being removed must be refused with a sentence, and given again once gone.
 * 7. Windows keeps a file in use locked, and git cannot delete it: the removal must end, the agent be gone, the folder
 *    kept with git's reason and its path, and nothing wait on the lock. Here a folder without write permission stands
 *    for the lock (chmod cannot make one on Windows, see READ_ONLY_REASON), which git refuses the same way.
 *
 * Cases 1, 4, 5 and 6 slow git down with a stand-in placed first on the PATH, a shell script that runs the real git:
 * POSIX only. On Windows the same code runs the same git, detached the same way (spawn's `detached`, which there gives
 * git a console group of its own), and e2e/agent-remove-in-background.spec.ts drives the real app there.
 *
 * Git and the handlers are the real ones, on a repository in a throwaway folder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

const { tmpHome } = vi.hoisted(() => ({
  tmpHome: `${process.env.TMPDIR?.replace(/\/$/, '') || '/tmp'}/tars-remove-bg-${process.pid}-${Date.now()}`,
}));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn() } }));
vi.mock('electron', () => ({
  app: { getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.8', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: Object.assign(vi.fn(() => ({ show: vi.fn() })), { isSupported: () => false }),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.setConfig({ testTimeout: 30_000 });

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { agents } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import { REMOVAL_WAIT_MS } from '../../../electron/core/agent-remove';
import { broadcastToAllWindows } from '../../../electron/utils/broadcast';
import type { AgentStatus, AppSettings } from '../../../electron/types';

fs.mkdirSync(tmpHome, { recursive: true });

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = { agents, ptyProcesses, saveAgents: vi.fn(), getAppSettings: () => ({} as AppSettings) };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}
registerIpcHandlers(deps());

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const posix = process.platform !== 'win32';
const READ_ONLY_REASON = 'chmod 0o555 only sets the read-only attribute on Windows, which it ignores on a folder: git still '
  + 'deletes what is inside, so case 7 runs on macOS, Linux and CI; on Windows a locked file takes the same path (git\'s refusal)';

let repo: string;
let wt: string;
let savedPath: string | undefined;

/** git, slowed: `worktree remove` waits `seconds`, then runs the real git, or fails with `refusal` instead. */
function slowGit(seconds: number, refusal?: string): void {
  const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = fs.mkdtempSync(path.join(tmpHome, 'bin-'));
  const then = refusal ? `echo "fatal: ${refusal}" >&2; exit 128` : `exec "${realGit}" "$@"`;
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `case " $* " in *" worktree remove "*) sleep ${seconds}; ${then};; esac`,
    `exec "${realGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}

/** The git that removes `folder`, as ps shows it: its pid and process group, or undefined while there is none. */
function removalProcess(folder: string): { pid: number; pgid: number } | undefined {
  const lines = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' }).split('\n');
  const line = lines.find(l => l.includes(' worktree remove ') && l.includes(folder) && !l.includes('/bin/sh -c'));
  if (!line) return undefined;
  const [pid, pgid] = line.trim().split(/\s+/).map(Number);
  return { pid, pgid };
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(50);
  }
  return check();
}

beforeEach(() => {
  repo = path.join(fs.realpathSync(fs.mkdtempSync(path.join(tmpHome, 'repo-'))), 'project');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t.example');
  git(repo, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  wt = path.join(repo, '.worktrees', 'feat', 'x');
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'feat/x');
  agents.set('w1', {
    id: 'w1', name: 'Backend Engineer', status: 'idle', projectPath: repo, worktreePath: wt, branchName: 'feat/x',
    skills: [], output: [], lastActivity: '',
  } as unknown as AgentStatus);
  vi.mocked(broadcastToAllWindows).mockClear();
});

afterEach(() => {
  if (savedPath !== undefined) process.env.PATH = savedPath;
  savedPath = undefined;
  agents.clear();
});

const kept = () => vi.mocked(broadcastToAllWindows).mock.calls.filter(c => c[0] === 'agent:worktree-kept');

describe('deleting an agent while git deletes its worktree', () => {
  it.skipIf(!posix)('1. keeps Tars answering, and answers before git is done', async () => {
    slowGit(4);
    let last = Date.now();
    let longest = 0;
    const tick = setInterval(() => { const now = Date.now(); longest = Math.max(longest, now - last); last = now; }, 20);
    const started = Date.now();

    const result = await handlers.get('agent:remove')!({}, 'w1') as { success: boolean; worktreeRemoving?: string; worktreeKept?: string };
    const answeredIn = Date.now() - started;
    await sleep(300);
    clearInterval(tick);

    expect(longest).toBeLessThan(500);
    expect(answeredIn).toBeLessThan(REMOVAL_WAIT_MS + 1_000);
    expect(result).toEqual({ success: true, worktreeRemoving: wt });
    expect(agents.has('w1')).toBe(false);
    // And git finishes on its own, with nothing to tell.
    expect(await until(() => !fs.existsSync(wt), 8_000)).toBe(true);
    await sleep(200);
    expect(kept()).toEqual([]);
  });

  it('2. a removal that ends at once is still awaited: the folder is gone when Delete answers', async () => {
    fs.mkdirSync(path.join(wt, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(wt, '.gitignore'), 'node_modules/\n');
    git(wt, 'add', '.gitignore');
    git(wt, 'commit', '-qm', 'ignore');

    expect(await handlers.get('agent:remove')!({}, 'w1')).toEqual({ success: true });
    expect(fs.existsSync(wt)).toBe(false);
    expect(kept()).toEqual([]);
  });

  it('3. a refusal git gives at once is in the answer, as before, and told nowhere else', async () => {
    git(repo, 'worktree', 'lock', '--reason', 'kept by hand', wt);

    expect(await handlers.get('agent:remove')!({}, 'w1')).toEqual({
      success: true,
      worktreeKept: `git could not remove it (cannot remove a locked working tree, lock reason: kept by hand), so its worktree was kept at ${wt}`,
    });
    expect(fs.existsSync(wt)).toBe(true);
    await sleep(200);
    expect(kept()).toEqual([]);
  });

  it.skipIf(!posix)('4. a removal that fails after Delete has answered is told once, in one sentence', async () => {
    slowGit(REMOVAL_WAIT_MS / 1000 + 1, 'simulated refusal');

    const result = await handlers.get('agent:remove')!({}, 'w1');
    expect(result).toEqual({ success: true, worktreeRemoving: wt });
    expect(await until(() => kept().length > 0, 8_000)).toBe(true);
    await sleep(300);

    expect(kept()).toEqual([['agent:worktree-kept', {
      agentId: 'w1',
      name: 'Backend Engineer',
      worktreeKept: `git could not remove it (simulated refusal), so its worktree was kept at ${wt}`,
    }]]);
    expect(fs.existsSync(wt)).toBe(true);
  });

  it.skipIf(!posix)('5. git runs in a process group of its own, which a quit or a signal to Tars\'s group does not reach', async () => {
    slowGit(4);
    const ours = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());

    const removing = handlers.get('agent:remove')!({}, 'w1');
    let seen: { pid: number; pgid: number } | undefined;
    expect(await until(() => !!(seen = removalProcess(wt)), 3_000)).toBe(true);
    await removing;

    expect(seen!.pgid).not.toBe(ours);
    expect(seen!.pgid).toBe(seen!.pid);
    expect(await until(() => !fs.existsSync(wt), 8_000)).toBe(true);
  });

  it.skipIf(!posix)('6. a folder being removed is never given to a new agent, and is again once gone', async () => {
    slowGit(4);
    const removing = await handlers.get('agent:remove')!({}, 'w1');
    expect(removing).toEqual({ success: true, worktreeRemoving: wt });
    fs.writeFileSync(path.join(wt, 'b-work.txt'), 'would be lost\n');

    await expect(handlers.get('agent:create')!({}, { projectPath: repo, skills: [], worktree: { enabled: true, branchName: 'feat/x' } }))
      .rejects.toThrow(`The worktree at ${wt} is still being deleted: create the agent again once it is gone.`);
    expect([...agents.values()].some(a => a.worktreePath === wt)).toBe(false);

    expect(await until(() => !fs.existsSync(wt), 8_000)).toBe(true);
  });

  it.skipIf(!posix)('7. a file git cannot delete (Windows\' lock): the agent goes, the folder stays with git\'s reason, and nothing waits', async () => {
    void READ_ONLY_REASON;
    const sub = path.join(wt, 'held');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'in-use.log'), 'open elsewhere\n');
    fs.chmodSync(sub, 0o555);
    try {
      const started = Date.now();
      const result = await handlers.get('agent:remove')!({}, 'w1') as { worktreeKept?: string };

      expect(Date.now() - started).toBeLessThan(REMOVAL_WAIT_MS + 1_000);
      expect(result.worktreeKept).toMatch(/^git could not remove it \(failed to delete '.*': Permission denied\), so its worktree was kept at /);
      expect(result.worktreeKept!.endsWith(wt)).toBe(true);
      expect(fs.existsSync(path.join(sub, 'in-use.log'))).toBe(true);
      expect(agents.has('w1')).toBe(false);
    } finally {
      fs.chmodSync(sub, 0o755);
    }
  });
});
