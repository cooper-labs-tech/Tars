import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { mcpNodeCommand } from '../../electron/utils/mcp-node';
import { sharedNodeArgs, ensureSharedMcp, stopSharedMcp } from '../../electron/services/mcp-shared';

/**
 * A process Tars runs its own binary as Node for (ELECTRON_RUN_AS_NODE) does not open an inspector on SIGUSR1.
 *
 * The inspect fuse covers Electron's main process only, so Tars starts its MCP servers with `--disable-sigusr1`, which
 * the Node inside Tars (24) takes: measured on the fuses PR's packed app, the signal then opens nothing and the process
 * goes on. On macOS and Linux; Windows has no SIGUSR1, and its per-agent servers run on the PATH's `node` (OPERATIONS.md,
 * Signing and notarization).
 *
 * How it fails, written before the code:
 *  1. An MCP server started through Tars's launcher (`~/.tars/bin/tars-mcp-node`, the app's branch) opens an
 *     inspector on SIGUSR1.
 *  2. The launcher's fallback, the `node` on the PATH once the app is gone, is given the flag when that node refuses
 *     it (older than 22.14: a bad option, and every server would stop starting), or is not given it when it takes it
 *     (the Audit's I-1 on #729).
 *  3. A shared MCP server (services/mcp-shared.ts) opens an inspector on SIGUSR1.
 *  4. The flag stops the process instead of only the inspector: SIGUSR1 must leave it running.
 *
 * Here the app binary is the test's own Node (22.14 or later takes the flag), which plays the Node inside Tars.
 */

const windows = process.platform === 'win32';
const children: ChildProcess[] = [];
afterEach(() => { for (const c of children.splice(0)) if (c.exitCode === null && c.pid) process.kill(c.pid); });

/** A script that says when it is up, then waits. */
function waiter(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigusr1-'));
  const file = path.join(dir, 'wait.cjs');
  fs.writeFileSync(file, 'process.stdout.write("ready\\n"); setTimeout(() => {}, 6000);');
  return file;
}

/** Starts it, sends SIGUSR1 once it is up, and says what it printed and whether it still runs. */
async function signalled(command: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ inspector: boolean; alive: boolean }> {
  const child = spawn(command, args, { env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let stderr = '';
  child.stderr!.on('data', d => { stderr += String(d); });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', d => { if (String(d).includes('ready')) resolve(); });
    child.on('exit', code => reject(new Error(`exited ${code} before it was up: ${stderr}`)));
  });
  process.kill(child.pid!, 'SIGUSR1');
  await new Promise(r => setTimeout(r, 1200));
  return { inspector: /Debugger listening/.test(stderr), alive: child.exitCode === null && child.signalCode === null };
}

describe.skipIf(windows)('SIGUSR1 on a Tars run as Node', { timeout: 30_000 }, () => {
  it('1 and 4. an MCP server through the launcher opens no inspector, and goes on', async () => {
    const launcher = mcpNodeCommand(process.execPath, 'darwin', true);
    const r = await signalled(launcher, [waiter()]);
    expect(r).toEqual({ inspector: false, alive: true });
  });

  // I-1 (the Audit on #729): the fallback, once the app it names is gone, runs the PATH's node with the flag when that
  // node takes it, and without it when it does not.
  const fallbackLauncher = () => mcpNodeCommand(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gone-')), 'Tars'), 'darwin', true);
  const pathWith = (node: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'path-node-'));
    fs.writeFileSync(path.join(dir, 'node'), node, { mode: 0o755 });
    return `${dir}:/usr/bin:/bin`;
  };

  it('2. the fallback on a PATH node that takes the flag opens no inspector, and goes on', async () => {
    const r = await signalled(fallbackLauncher(), [waiter()], { PATH: pathWith(`#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`) });
    expect(r).toEqual({ inspector: false, alive: true });
  });

  it('2. the fallback on a PATH node that refuses the flag still starts the server', async () => {
    const old = `#!/bin/sh\nfor a in "$@"; do [ "$a" = --disable-sigusr1 ] && { echo "bad option: $a" >&2; exit 9; }; done\nexec ${JSON.stringify(process.execPath)} "$@"\n`;
    const r = await signalled(fallbackLauncher(), [waiter()], { PATH: pathWith(old) });
    expect(r.alive).toBe(true);
  });

  it('3 and 4. a shared MCP server opens no inspector, and goes on', async () => {
    const r = await signalled(process.execPath, sharedNodeArgs(waiter()), { ELECTRON_RUN_AS_NODE: '1' });
    expect(r).toEqual({ inspector: false, alive: true });
  });

  // Case 3 above reads the arguments' helper only: a start that bypassed it stayed green (the PR's mutant S4). Here a
  // shared server is started as Tars starts it, and signals itself before it says its port.
  it('3. a shared server started by ensureSharedMcp opens no inspector on SIGUSR1', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigusr1-shared-'));
    const said = path.join(dir, 'inspector-url');
    const bundle = path.join(dir, 'bundle.cjs');
    fs.writeFileSync(bundle, [
      "process.kill(process.pid, 'SIGUSR1');",
      'setTimeout(() => {',
      `  require('fs').writeFileSync(${JSON.stringify(said)}, String(require('inspector').url() ?? 'none'));`,
      "  process.stdout.write('listening 1\\n');",
      '}, 800);',
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    try {
      const running = await ensureSharedMcp({ 'claude-mgr-kanban': bundle }, { apiUrl: 'http://127.0.0.1:1', instanceId: 'x' });
      expect(running).toEqual(['claude-mgr-kanban']);
      expect(fs.readFileSync(said, 'utf8')).toBe('none');
    } finally {
      stopSharedMcp();
    }
  });

  it('the witness: the same Node with no flag opens an inspector on SIGUSR1', async () => {
    const r = await signalled(process.execPath, [waiter()]);
    expect(r.inspector).toBe(true);
  });
});
