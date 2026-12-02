import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * The two login shells Tars starts to read what the user's rc files set, which Tars started from the Dock or Finder
 * never reads, end at their time and at Tars's quit, with what their rc files started, like execCli's probes (#740):
 * - Settings' CLI detection (handlers/cli-paths-handlers.ts) asks `$SHELL -ilc 'echo $PATH'`, 5 s;
 * - a codex agent that starts not signed in (providers/codex-cli.ts loginShellCodexHome) asks the CODEX_HOME the
 *   shell sets, 20 s.
 *
 * #740 left both out (its inventory of the probes that can still outlive a quit): the first was a plain execFile,
 * whose timeout sends SIGTERM to the shell alone, which an interactive zsh ignores (measured on macOS, codex-cli.ts),
 * and whose timer dies with the app; the second ended its group at its time, but the quit knew nothing of it, and its
 * timer signalled the group's id whatever had become of the shell.
 *
 * How it can fail, written before the fix:
 * 1. a shell its rc files hold, deaf to SIGTERM, outlives its time;
 * 2. what its rc files started (in the shell's group) outlives its time;
 * 3. one still running when Tars quits outlives the quit, with what it started: the quit's first pass
 *    (endCliProbes, main.ts) does not know it;
 * 4. one asked for once the quit has begun starts anyway, after the quit has ended the others;
 * 5. one that exits while a descendant that left its group (setsid, a daemon) still holds its output is waited for
 *    until its time, and then its group's id is signalled, which the system may have handed to another group by then,
 *    an agent's shell included (the Audit's M1 on #740);
 * 6. the answers read change: the detection no longer finds a CLI on the PATH the shell gives; codex's no longer reads
 *    the marked line, once per run, a failed shell asked again (codex-sign-in.test.ts, cases 4 and 5);
 * 7. the end reaches past the shell: a process outside its group is ended.
 * Windows starts neither shell (no rc files): cli-paths-platforms.test.ts case 3, codex-sign-in.test.ts case 5.
 *
 * Real processes: each stand-in shell is a node script that ignores SIGTERM and writes its id and its child's to a
 * file. Whatever a case leaves is ended by its own id afterwards, once its command line says it is still a stand-in.
 */

const CLI_KEYS = ['amp', 'claude', 'codex', 'gemini', 'grok', 'qwencode', 'opencode', 'pi', 'gws', 'gcloud', 'gh', 'node', 'minimax'] as const;

vi.mock('electron', () => ({ ipcMain: { handle: () => {} } }));

let dir = '';
const started: number[] = [];
const savedShell = process.env.SHELL;

type CliExec = typeof import('../../../electron/providers/cli-exec');
type CliPaths = typeof import('../../../electron/handlers/cli-paths-handlers');
type CodexCli = typeof import('../../../electron/providers/codex-cli');
type QuitState = typeof import('../../../electron/core/quit-state');
let cli: CliExec;
let cliPaths: CliPaths;
let codex: CodexCli;
let quit: QuitState;

beforeEach(async () => {
  vi.resetModules();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-login-shells-')));
  // One module graph: the execCli the shells go through is the one whose endCliProbes the test calls.
  cli = await import('../../../electron/providers/cli-exec');
  cliPaths = await import('../../../electron/handlers/cli-paths-handlers');
  codex = await import('../../../electron/providers/codex-cli');
  quit = await import('../../../electron/core/quit-state');
});

/** Whether `pid` is still one of this file's stand-ins: by its command line, since an ended id may be reused. */
function stillStandIn(pid: number): boolean {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf-8' }).includes(dir);
  } catch {
    return false;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  if (savedShell === undefined) delete process.env.SHELL;
  else process.env.SHELL = savedShell;
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.ids'))) {
    try {
      const ids = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as { shell: number; child: number };
      started.push(ids.shell, ids.child);
    } catch { /* not written whole */ }
  }
  for (const pid of started.splice(0)) {
    if (!stillStandIn(pid)) continue;
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return test();
}

/**
 * A login shell: a node script run as `<shell> -ilc <script>`, which ignores SIGTERM, starts `child` (a node -e body,
 * given its own path so `ps` finds it), writes both ids to `<shell>.ids`, then runs `then`.
 */
function standInShell(name: string, opts: { child: string; childOptions: string; then: string }): string {
  const shell = path.join(dir, name);
  fs.writeFileSync(shell, [
    `#!${process.execPath}`,
    "const { spawn } = require('child_process');",
    "const fs = require('fs');",
    "process.on('SIGTERM', () => {});",
    `const child = spawn(process.execPath, ['-e', ${JSON.stringify(opts.child)}, __filename], ${opts.childOptions});`,
    "fs.writeFileSync(__filename + '.ids.tmp', JSON.stringify({ shell: process.pid, child: child.pid }));",
    "fs.renameSync(__filename + '.ids.tmp', __filename + '.ids');",
    opts.then,
    '',
  ].join('\n'), { mode: 0o755 });
  return shell;
}

/** A shell its rc files hold: deaf to SIGTERM, and so is what they started, in its group. */
function heldShell(name: string): string {
  return standInShell(name, {
    child: 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)',
    childOptions: "{ stdio: 'ignore' }",
    then: 'setInterval(() => {}, 1000);',
  });
}

/** A shell that fails while what it started, out of its group (setsid), holds its output for 8 s. */
function leavingShell(name: string): string {
  return standInShell(name, {
    child: 'setTimeout(() => {}, 8000)',
    childOptions: "{ detached: true, stdio: ['ignore', 'inherit', 'ignore'] }",
    then: 'child.unref(); process.exit(1);',
  });
}

async function idsOf(shell: string): Promise<{ shell: number; child: number }> {
  const file = `${shell}.ids`;
  expect(await until(() => fs.existsSync(file), 10_000), 'the shell never started').toBe(true);
  const ids = JSON.parse(fs.readFileSync(file, 'utf-8')) as { shell: number; child: number };
  started.push(ids.shell, ids.child);
  return ids;
}

/** Every CLI saved at an existing file but `except`: the detection then asks nothing but the login shell. */
function savedPaths(except?: (typeof CLI_KEYS)[number]): Record<string, string> {
  const file = path.join(dir, 'saved-cli');
  fs.writeFileSync(file, '');
  return Object.fromEntries(CLI_KEYS.filter(k => k !== except).map(k => [k, file]));
}

/** Its end read from the start, whatever it is: it may come while the test still waits for the shell's ids. */
const settledOf = (asked: Promise<unknown>): Promise<string> => asked.then(() => 'settled', () => 'settled');

/** Each login shell, asked as Tars asks it; the time is the detection's own 5 s for Settings'. */
const shells: Array<{ name: string; ask: (shell: string, timeoutMs: number) => Promise<string>; time: number }> = [
  {
    name: "Settings' CLI detection (echo $PATH)",
    ask: (shell) => {
      process.env.SHELL = shell;
      return settledOf(cliPaths.detectCLIPathsCached(savedPaths(), true));
    },
    time: 5_000,
  },
  {
    name: "codex's CODEX_HOME",
    ask: (shell, timeoutMs) => settledOf(codex.loginShellCodexHome(shell, process.platform, timeoutMs)),
    time: 2_000,
  },
];

describe.skipIf(process.platform === 'win32').each(shells)('the login shell of $name', ({ ask, time }) => {
  it('1, 2: one its rc files hold, deaf to SIGTERM, is ended at its time with what they started', async () => {
    const shell = heldShell('zsh');
    const asked = ask(shell, time);
    const ids = await idsOf(shell);
    const outcome = await Promise.race([
      asked,
      new Promise(resolve => setTimeout(() => resolve('still waiting'), time + 5_000)),
    ]);
    expect(outcome).toBe('settled');
    expect(await until(() => !alive(ids.shell) && !alive(ids.child), 5_000),
      `shell ${alive(ids.shell) ? 'alive' : 'gone'}, its child ${alive(ids.child) ? 'alive' : 'gone'}`).toBe(true);
  }, 30_000);

  it('3, 7: one still running at the quit is ended by it, with what it started, and nothing else is', async () => {
    const bystander: ChildProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', dir], { stdio: 'ignore' });
    started.push(bystander.pid!);
    const shell = heldShell('zsh');
    const asked = ask(shell, 60_000);
    const ids = await idsOf(shell);
    cli.endCliProbes();
    const outcome = await Promise.race([
      asked,
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 2_500)),
    ]);
    expect(outcome, 'the quit left the question open').toBe('settled');
    // Well before the detection's own 5 s: the quit ended it, not its time.
    expect(await until(() => !alive(ids.shell) && !alive(ids.child), 2_500),
      `shell ${alive(ids.shell) ? 'alive' : 'gone'}, its child ${alive(ids.child) ? 'alive' : 'gone'}`).toBe(true);
    expect(alive(bystander.pid!), 'a process outside the shell was ended').toBe(true);
  }, 30_000);

  it('4: one asked for once the quit has begun never starts', async () => {
    quit.beginQuit();
    const shell = heldShell('zsh');
    const outcome = await Promise.race([
      ask(shell, 60_000),
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 3_000)),
    ]);
    expect(outcome).toBe('settled');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(fs.existsSync(`${shell}.ids`), 'a login shell started during the quit').toBe(false);
  }, 30_000);

  it("5: one that exits while a descendant that left its group holds its output settles then, and its group's id is never signalled after", async () => {
    const shell = leavingShell('zsh');
    const signalled: Array<{ pid: number; at: number }> = [];
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      signalled.push({ pid, at: Date.now() });
      return kill(pid, signal);
    });
    const asked = ask(shell, 4_000);
    const ids = await idsOf(shell);
    const outcome = await Promise.race([
      asked,
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 2_000)),
    ]);
    expect(outcome, 'waited for what the shell left, which is not the shell').toBe('settled');
    // Node has read its exit once its id no longer answers: whatever signals that id after, signals a stranger.
    expect(await until(() => !alive(ids.shell), 5_000)).toBe(true);
    const exitedAt = Date.now();
    cli.endCliProbes();
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(signalled.filter(s => s.pid === -ids.shell && s.at >= exitedAt)).toEqual([]);
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')("6: what Settings' detection reads of the shell", () => {
  it('a CLI only the PATH the login shell gives holds is found there', async () => {
    const bin = path.join(dir, 'shell-bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'minimax'), '', { mode: 0o755 });
    const shell = path.join(dir, 'zsh');
    fs.writeFileSync(shell, [
      `#!${process.execPath}`,
      `if (process.argv[2] === '-ilc' && process.argv[3] === 'echo $PATH') process.stdout.write(${JSON.stringify(`/usr/bin:${bin}\n`)});`,
      '',
    ].join('\n'), { mode: 0o755 });
    process.env.SHELL = shell;
    const found = await cliPaths.detectCLIPathsCached(savedPaths('minimax'), true);
    expect(found.minimax).toBe(path.join(bin, 'minimax'));
  }, 30_000);
});
