import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A CLI Tars asks something of outside a terminal (execCli: `codex login status`, `codex --help`, `claude mcp list`,
 * `claude mcp add`, `gws auth status`) never outlives its timeout or Tars's quit, nor does what it started.
 *
 * QA found four stand-in CLIs of create-agent-provider.spec (`my-cli --help`, `my-cli login status`) alive 15 h and
 * 4.8 h after Tars quit, launchd their parent: the app quit mid-probe, and execFile's timeout died with it. A CLI that
 * hangs on `login status` on a user's machine survives the quit the same way.
 *
 * How it can fail, written before the fix:
 * 1. a probe that never answers outlives its timeout: execFile's timeout signals the probe alone, with SIGTERM, which a
 *    hung CLI may ignore;
 * 2. a probe still running when Tars quits outlives the quit: its timer dies with the app and nothing else ends it;
 * 3. what a probe started (a CLI's own child) outlives either end;
 * 4. a probe asked for once the quit has begun starts anyway, after the quit has ended the others;
 * 5. the answer callers read changes: stdout on success; on a failure the exit code, stdout and stderr
 *    (codexSignedIn reads `code === 1` and "not logged in");
 * 6. the end reaches past the probe: a process by name, or one outside its process group (macOS, Linux) or its tree
 *    (Windows);
 * 7. the quit never asks: main.ts's first pass (runShutdownSteps) does not run endCliProbes;
 * 8. a probe exits while a descendant that left its group (setsid, a daemon) still holds its output: the answer never
 *    settles, it stays among the running, and its timeout or the quit, maybe hours later, signals its group id, which
 *    macOS may have handed to another group by then, an agent's shell included (the Audit's M1 on #740);
 * 9. a probe that writes past its maxBuffer, then hangs, is neither ended nor cut: a CLI flooding its output grows
 *    Tars's memory without bound (QA's P6 on #740).
 *
 * Real processes: the stand-in CLI is node running a script, which ignores SIGTERM, starts a child that ignores it too,
 * and writes both ids to a file. Whatever a case leaves is ended by its own id afterwards.
 */

let dir = '';
const started: number[] = [];

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

/**
 * A CLI that never answers: ignores SIGTERM, starts a child that ignores it too, says both ids. Both command lines
 * name the ids file, so what a run left is found by it even when the probe was ended before it said its ids.
 */
function hungCli(): { file: string; ids: string } {
  const ids = path.join(dir, `ids-${started.length}-${Date.now()}.json`);
  const file = script('hung.js', [
    "const { spawn } = require('child_process');",
    "const fs = require('fs');",
    "process.on('SIGTERM', () => {});",
    "const child = spawn(process.execPath, ['-e', 'process.on(\"SIGTERM\", () => {}); setInterval(() => {}, 1000)', process.argv[2]], { stdio: 'ignore' });",
    'fs.writeFileSync(process.argv[2], JSON.stringify({ probe: process.pid, child: child.pid }));',
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  return { file, ids };
}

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

async function idsOf(file: string): Promise<{ probe: number; child: number }> {
  expect(await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf-8').length > 0, 10_000), 'the probe never started').toBe(true);
  const ids = JSON.parse(fs.readFileSync(file, 'utf-8')) as { probe: number; child: number };
  started.push(ids.probe, ids.child);
  return ids;
}

/** How long past its timeout execCli may take to answer for a probe it ended: only a probe never ended reaches it. */
const NEVER_ENDED_MS = 30_000;
/** How long an ended tree may take to be gone, at any load: only a survivor reaches it. */
const TREE_GONE_MS = 30_000;

/** The processes whose command line names `marker`, this one aside. Windows has no ps: none there. */
function runningWith(marker: string): number[] {
  if (process.platform === 'win32') return [];
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf-8' }).split('\n')
    .filter(line => line.includes(marker))
    .map(line => Number(line.trim().split(/\s+/)[0]))
    .filter(pid => pid !== process.pid);
}

type CliExec = typeof import('../../../electron/providers/cli-exec');
let cli: CliExec;

beforeEach(async () => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-cli-probes-'));
  cli = await import('../../../electron/providers/cli-exec');
});

/**
 * Whether `pid` is still one of this file's stand-ins: by its command line, since an id that ended may be another
 * process's by now. Windows has no ps: there the stand-ins' ids are ended as read.
 */
function stillStandIn(pid: number): boolean {
  if (process.platform === 'win32') return true;
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf-8' });
    return command.includes(dir) || command.includes('setInterval(() => {}, 1000)');
  } catch {
    return false;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  // Whatever a case left, ended by its own id, never by name: the ids it read, and those of any stand-in it did not
  // (case 4 on a build that starts one during the quit), each only while it is still a stand-in.
  for (const name of fs.readdirSync(dir).filter(n => n.startsWith('ids-'))) {
    try {
      const ids = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8')) as { probe: number; child: number };
      started.push(ids.probe, ids.child);
    } catch { /* not written whole */ }
  }
  for (const pid of started.splice(0)) {
    if (!stillStandIn(pid)) continue;
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a CLI probe', { timeout: 20_000 }, () => {
  it('1, 3: one that never answers is ended at its timeout, with what it started', async () => {
    // Under load, node can take longer than the timeout to start the stand-in, which is then ended before it starts
    // its child and says the ids (17 of 24 parallel runs at a load of 190 to 230, 06/12): such a run proves nothing
    // of its child, and is run again with the timeout doubled, from 500 ms to 16 s. Each run waits for execCli's own
    // answer, its close, and for the tree's absence; the bounds are reached only by a probe or a child never ended.
    for (let timeout = 500; ; timeout *= 2) {
      const { file, ids } = hungCli();
      const asked = cli.execCli(process.execPath, [file, ids], { encoding: 'utf-8', timeout }).then(() => 'answered', () => 'ended');
      let bound: NodeJS.Timeout | undefined;
      const outcome = await Promise.race([
        asked,
        new Promise(resolve => { bound = setTimeout(() => resolve('still running'), timeout + NEVER_ENDED_MS); }),
      ]);
      clearTimeout(bound);
      expect(outcome, `asked with ${timeout} ms`).toBe('ended');
      let said: { probe: number; child: number } | null = null;
      try { said = JSON.parse(fs.readFileSync(ids, 'utf-8')) as { probe: number; child: number }; } catch { /* ended before it said them */ }
      if (!said) {
        // Void, and nothing of it may be left either.
        expect(await until(() => runningWith(ids).length === 0, TREE_GONE_MS), `left running: ${runningWith(ids).join(', ')}`).toBe(true);
        expect(timeout, 'the probe never said its ids, even given 16 s').toBeLessThan(16_000);
        continue;
      }
      started.push(said.probe, said.child);
      const { probe, child } = said;
      expect(await until(() => !alive(probe) && !alive(child), TREE_GONE_MS), `probe ${alive(probe) ? 'alive' : 'gone'}, child ${alive(child) ? 'alive' : 'gone'}`).toBe(true);
      return;
    }
  }, 180_000);

  it('2, 3, 6: one still running at the quit is ended by it, with what it started, and nothing else is', async () => {
    const bystander: ChildProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    started.push(bystander.pid!);
    const { file, ids } = hungCli();
    const asked = cli.execCli(process.execPath, [file, ids], { encoding: 'utf-8', timeout: 60_000 });
    const { probe, child } = await idsOf(ids);
    cli.endCliProbes();
    await expect(asked).rejects.toBeTruthy();
    expect(await until(() => !alive(probe) && !alive(child), 5_000), `probe ${alive(probe) ? 'alive' : 'gone'}, child ${alive(child) ? 'alive' : 'gone'}`).toBe(true);
    expect(alive(bystander.pid!), 'a process outside the probe was ended').toBe(true);
  });

  it('4: one asked for once the quit has begun never starts', async () => {
    const { beginQuit } = await import('../../../electron/core/quit-state');
    beginQuit();
    const { file, ids } = hungCli();
    const outcome = await Promise.race([
      cli.execCli(process.execPath, [file, ids], { encoding: 'utf-8', timeout: 60_000 }).then(() => 'answered', () => 'refused'),
      new Promise(resolve => setTimeout(() => resolve('still running'), 3_000)),
    ]);
    expect(outcome).toBe('refused');
    expect(fs.existsSync(ids), 'a probe started during the quit').toBe(false);
  });

  it('5: the answers its callers read are as they were', async () => {
    const said = script('said.js', "process.stdout.write('codex-cli 0.170.0\\n');");
    await expect(cli.execCli(process.execPath, [said], { encoding: 'utf-8', timeout: 10_000 })).resolves.toEqual({ stdout: 'codex-cli 0.170.0\n', stderr: '' });

    const refused = script('refused.js', "process.stdout.write('status: '); process.stderr.write('Not logged in\\n'); process.exit(1);");
    const err = await cli.execCli(process.execPath, [refused], { encoding: 'utf-8', timeout: 10_000 }).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ code: 1, stdout: 'status: ', stderr: 'Not logged in\n' });
  });

  it('8: one that exits while a descendant that left its group holds its output settles, and its group id is never signalled after', async () => {
    const ids = path.join(dir, `ids-${started.length}-${Date.now()}.json`);
    const file = script('leaves.js', [
      "const { spawn } = require('child_process');",
      "const fs = require('fs');",
      // detached: a session and a group of its own, out of the probe's; it keeps the probe's stdout.
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });",
      'fs.writeFileSync(process.argv[2], JSON.stringify({ probe: process.pid, child: child.pid }));',
      "process.stdout.write('answered\\n');",
      'child.unref();',
      'process.exit(0);',
    ].join('\n'));
    const signalled: Array<{ pid: number; at: number }> = [];
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
      signalled.push({ pid, at: Date.now() });
      return kill(pid, signal);
    });
    const asked = cli.execCli(process.execPath, [file, ids], { encoding: 'utf-8', timeout: 1_500 });
    const { probe } = await idsOf(ids);
    const outcome = await Promise.race([
      asked.then(answer => answer, (err: unknown) => err),
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 3_000)),
    ]);
    expect(outcome).toMatchObject({ stdout: 'answered\n' });
    const settledAt = Date.now();
    // A quit after it, and past its timeout: neither signals the group id it had.
    cli.endCliProbes();
    await new Promise(resolve => setTimeout(resolve, 2_000));
    expect(signalled.filter(s => s.pid === -probe && s.at >= settledAt)).toEqual([]);
  });

  it('8: once a probe has exited, ending it signals nothing: its id may be another group\'s', async () => {
    const { endProbe } = await import('../../../electron/core/version-probe');
    const quick = spawn(process.execPath, ['-e', ''], { detached: process.platform !== 'win32', stdio: 'ignore' });
    await new Promise(resolve => quick.once('exit', resolve));
    const signalled: number[] = [];
    vi.spyOn(process, 'kill').mockImplementation(((pid: number) => { signalled.push(pid); return true; }) as typeof process.kill);
    const taskkill = vi.fn();
    vi.spyOn(quick, 'kill').mockImplementation(() => { taskkill(); return true; });
    endProbe(quick);
    expect(signalled).toEqual([]);
    expect(taskkill).not.toHaveBeenCalled();
  });

  it('9: one that writes past its maxBuffer, then hangs, is ended with what it started, its answer cut at the buffer', async () => {
    const ids = path.join(dir, `ids-${started.length}-${Date.now()}.json`);
    const file = script('floods.js', [
      "const { spawn } = require('child_process');",
      "const fs = require('fs');",
      "process.on('SIGTERM', () => {});",
      "const child = spawn(process.execPath, ['-e', 'process.on(\"SIGTERM\", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      'fs.writeFileSync(process.argv[2], JSON.stringify({ probe: process.pid, child: child.pid }));',
      "process.stdout.write('x'.repeat(4096));",
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    // Its end read at the call: the flood is ended at once, often before idsOf returns.
    const asked = cli.execCli(process.execPath, [file, ids], { encoding: 'utf-8', timeout: 60_000, maxBuffer: 1024 }).then(() => 'answered', (err: unknown) => err);
    const { probe, child } = await idsOf(ids);
    const outcome = await Promise.race([
      asked,
      new Promise(resolve => setTimeout(() => resolve('still running'), 5_000)),
    ]);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(/answered more than 1024 bytes/);
    expect(((outcome as { stdout?: string }).stdout ?? '').length).toBeLessThanOrEqual(1024);
    expect(await until(() => !alive(probe) && !alive(child), 5_000), `probe ${alive(probe) ? 'alive' : 'gone'}, child ${alive(child) ? 'alive' : 'gone'}`).toBe(true);
  });

  it("7: the quit's first pass ends them", async () => {
    const ts = await import('typescript');
    const file = path.resolve('electron/main.ts');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf-8'), ts.ScriptTarget.ES2022, true);
    let steps: Array<[string, string]> | null = null;
    const visit = (node: import('typescript').Node): void => {
      if (steps) return;
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'runShutdownSteps' && ts.isArrayLiteralExpression(node.arguments[0])) {
        steps = node.arguments[0].elements.map(e => (ts.isArrayLiteralExpression(e) && ts.isStringLiteral(e.elements[0])
          ? [e.elements[0].text, e.elements[1]?.getText(source) ?? ''] as [string, string] : ['?', '']));
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(steps).toContainEqual(['endCliProbes', 'endCliProbes']);
  });
});
