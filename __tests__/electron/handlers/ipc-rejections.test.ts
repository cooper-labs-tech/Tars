import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the window reads when one of its calls is refused or fails: New agent and New team show agent:create's
 * rejection, the Dashboard pty:create's (ipcReason, src/lib/ipc-error.ts, strips Electron's words and "Error: ").
 * The handlers are registered through handle() (electron/core/ipc-handle.ts), and driven here as the window calls them.
 *
 * How it fails, written before the wrapper:
 * 1. A machine's error reaches the dialog in its own words: an errno, a path under the home folder (so the
 *    account's name), from node-pty refusing a terminal on agent:create or pty:create.
 * 2. A sentence Tars wrote for the person is replaced by the generic one, or crosses prefixed ("Refusal: ",
 *    "NoTerminalLeft: "): an effort, a model or a branch name refused, Tars not listening on its port, no terminal
 *    left, Tars quitting.
 * 3. git's reason for a worktree it would not make is lost (the dialog says why since #417), or it carries the
 *    project's absolute path.
 * 4. A git that cannot run at all answers its spawn error's text, or no reason.
 * Written after the wrapper, for the channels the cases above do not reach:
 * 5. A terminal the Dashboard opens (shell:startPty), or an installation started from Skills or Plugins, answers the
 *    generic sentence instead of its own, or the error's text.
 * Written before the change that answers it:
 * 6. A start (agent:start, the Dashboard, Projects, Agents, the Chat) loses a sentence Tars wrote for it to the
 *    generic one: an agent that is not there, its folder gone, a model name refused by the start or by the agent's
 *    provider, Tasmania not running for a local agent, Tars not listening on its port. Or the folder gone is named by
 *    its full path, which holds the account's name: the person chose it, so its last segment says which. On Windows,
 *    where the CLI takes the place of the agent's shell, the same: Tars not listening, a session typed by hand into
 *    that shell, another terminal opened for the agent at the same moment, the CLI's terminal gone once opened.
 */

const { tmpHome, git, ptySpawn } = vi.hoisted(() => ({
  tmpHome: `${(process.env.TMPDIR || process.env.TEMP || '/tmp').replace(/[\\/]$/, '')}/tars-ipc-rejections-${process.pid}-${Date.now()}`,
  git: { mode: 'refuses' as 'refuses' | 'missing', stderr: '' },
  ptySpawn: vi.fn(),
}));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({ spawn: ptySpawn }));
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn() } }));
vi.mock('electron', () => ({
  app: { getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

// git, by its name or a git.exe's full path: the branch exists, and the add refuses as git does (its stderr), or git
// cannot be started at all (spawnSync's ENOENT, no stderr).
vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>();
  const isGit = (file: unknown) => /(^|[\\/])git(\.exe)?$/i.test(String(file));
  const execFileSync = ((file: string, args?: readonly string[], opts?: unknown) => {
    if (!isGit(file)) return (real.execFileSync as (...a: unknown[]) => unknown)(file, args, opts);
    if (git.mode === 'missing') throw Object.assign(new Error(`spawnSync ${file} ENOENT`), { code: 'ENOENT', errno: -2, syscall: `spawnSync ${file}`, path: file, stderr: null });
    if (args?.includes('rev-parse')) return Buffer.from('');
    if (args?.[0] === 'config' || args?.includes('config')) return Buffer.from('');
    throw Object.assign(new Error(`Command failed: ${file} ${(args ?? []).join(' ')}\n${git.stderr}`), { status: 128, stderr: Buffer.from(git.stderr) });
  }) as typeof real.execFileSync;
  return { ...real, execFileSync, default: { ...real, execFileSync } };
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { agents } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import { useTestPtyMax } from '../../../electron/core/pty-spawn';
import { noteApiPhase, NOT_LISTENING } from '../../../electron/core/api-listening';
import { beginQuit } from '../../../electron/core/quit-state';
import type { AppSettings } from '../../../electron/types';

fs.mkdirSync(tmpHome, { recursive: true });
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-ipc-rejections-project-'));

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

/** What the window reads of a call that failed: the error Electron sends, as it writes it. */
async function rejectionOf(channel: string, ...args: unknown[]): Promise<string> {
  try {
    await handlers.get(channel)!({ sender: 'the window' }, ...args);
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    return String(err);
  }
  throw new Error(`${channel} did not reject`);
}
const LEAKS = [tmpHome, project, os.tmpdir(), 'EACCES', 'ENOENT', 'spawnSync', 'Command failed', 'Refusal', 'NoTerminalLeft'];
function readsExactly(shown: string, sentence: string) {
  expect(shown).toBe(`Error: ${sentence}`);
  for (const leak of LEAKS) expect(shown, leak).not.toContain(leak);
}

const refusedTerminal = () => Object.assign(new Error(`EACCES: permission denied, open '${tmpHome}/Library/pty'`), { code: 'EACCES', errno: -13, syscall: 'open', path: `${tmpHome}/Library/pty` });
const create = (config: Record<string, unknown> = {}) => rejectionOf('agent:create', { projectPath: project, skills: [], ...config });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  useTestPtyMax(50);
  ptySpawn.mockReset();
  git.mode = 'refuses';
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => {
  useTestPtyMax(null);
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('a machine\'s error, in Tars\'s words (1)', () => {
  it('agent:create, node-pty refusing the terminal', async () => {
    ptySpawn.mockImplementation(() => { throw refusedTerminal(); });
    readsExactly(await create(), 'Tars could not create the agent: the system did not allow it.');
  });

  it('pty:create, the same refusal', async () => {
    ptySpawn.mockImplementation(() => { throw refusedTerminal(); });
    readsExactly(await rejectionOf('pty:create', { cwd: project, cols: 80, rows: 24 }), 'Tars could not open a terminal: the system did not allow it.');
  });

  it('5. shell:startPty, and an installation from Skills or Plugins, each in its own sentence', async () => {
    ptySpawn.mockImplementation(() => { throw refusedTerminal(); });
    readsExactly(await rejectionOf('shell:startPty', { cwd: project, cols: 80, rows: 24 }), 'Tars could not open a terminal: the system did not allow it.');
    // On Windows the launch can refuse before node-pty, with no cause to name: the sentence alone.
    for (const [channel, params] of [['skill:install-start', { repo: 'owner/repo/a-skill' }], ['plugin:install-start', { command: 'claude plugin install a-plugin' }]] as const) {
      const shown = await rejectionOf(channel, params);
      expect(shown, channel).toMatch(/^Error: Tars could not start the installation[.:]/);
      for (const leak of LEAKS) expect(shown, `${channel}: ${leak}`).not.toContain(leak);
    }
  });
});

describe('a sentence Tars wrote, word for word (2)', () => {
  it('an effort, a model and a branch name refused', async () => {
    readsExactly(await create({ effort: 'turbo' }), 'Invalid effort level: turbo');
    readsExactly(await create({ model: 'a model; rm' }), 'Invalid model name: a model; rm');
    readsExactly(await create({ worktree: { enabled: true, branchName: '../outside' } }), 'Invalid branch name');
  });

  it('Tars not listening on its port', async () => {
    noteApiPhase('failed');
    try {
      readsExactly(await create(), NOT_LISTENING);
    } finally {
      noteApiPhase('stopped');
    }
  });

  it('no terminal left, on agent:create and pty:create', async () => {
    useTestPtyMax(0);
    const shown = await create();
    expect(shown).toMatch(/^Error: .*0 of 0 are in use/);
    for (const leak of LEAKS) expect(shown, leak).not.toContain(leak);
    expect(await rejectionOf('pty:create', { cwd: project, cols: 80, rows: 24 })).toBe(shown);
    expect(ptySpawn).not.toHaveBeenCalled();
  });
});

describe('a worktree git would not make (3, 4)', () => {
  it('git\'s reason, with the project\'s path cut to its last segment', async () => {
    git.stderr = `Preparing worktree (checking out 'main')\nfatal: 'main' is already checked out at '${project}'\n`;
    readsExactly(await create({ worktree: { enabled: true, branchName: 'main' } }), `The worktree could not be made: 'main' is already checked out at '${path.basename(project)}'`);
  });

  it('a git that cannot be started: the cause in words', async () => {
    git.mode = 'missing';
    readsExactly(await create({ worktree: { enabled: true, branchName: 'feature-y' } }), 'The worktree could not be made: the program is not installed.');
  });
});

// Last: a quit cannot be taken back in this process.
describe('while Tars quits (2)', () => {
  it('pty:create says so, word for word', async () => {
    beginQuit();
    readsExactly(await rejectionOf('pty:create', { cwd: project, cols: 80, rows: 24 }), 'Tars is quitting: no new terminal is started.');
  });
});
