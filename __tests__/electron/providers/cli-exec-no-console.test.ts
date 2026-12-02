import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { pinPlatform } from './win-fake-disk';

/**
 * A CLI Tars runs outside a terminal opens no console window on Windows.
 *
 * Tars is a GUI program: a console program it starts without windowsHide gets
 * a console window of its own, which flashes on the screen for every
 * `claude mcp add`, `claude mcp list` or `gws auth status`.
 *
 * How it fails, written before the code:
 * 1. win32: execCli or execCliSync starts the CLI without windowsHide.
 * 2. darwin/linux: execFileSync is not handed the caller's options as given,
 *    the same object, as it was before execCli existed; execCli, which starts
 *    the CLI in a process group of its own so its timeout and the quit end it
 *    with what it started (cli-exec-probes.test.ts), adds to the caller's
 *    environment.
 */

const seen = vi.hoisted(() => [] as Array<{ fn: string; file: string; options: unknown }>);

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const { EventEmitter } = await import('node:events');
  return {
    ...actual,
    execFileSync: (file: string, _args: string[], options: unknown) => {
      seen.push({ fn: 'execFileSync', file, options });
      return '';
    },
    execFile: (file: string, _args: string[], options: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
      seen.push({ fn: 'execFile', file, options });
      cb(null, '', '');
    },
    // execCli's: a child that answers nothing and exits 0 at once.
    spawn: (file: string, _args: string[], options: unknown) => {
      seen.push({ fn: 'spawn', file, options });
      const child = Object.assign(new EventEmitter(), {
        pid: 4242, exitCode: null as number | null, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
      });
      setImmediate(() => { child.exitCode = 0; child.emit('close', 0, null); });
      return child;
    },
  };
});

let unpin: () => void = () => {};

beforeEach(() => {
  vi.resetModules();
  seen.length = 0;
});

afterEach(() => unpin());

describe('the console window of a CLI started outside a terminal', () => {
  it.runIf(process.platform === 'win32')('1. win32: execCliSync and execCli start it hidden', async () => {
    const { execCliSync, execCli } = await import('../../../electron/providers/cli-exec');

    execCliSync(process.execPath, ['-v'], { encoding: 'utf-8' });
    await execCli(process.execPath, ['-v'], { encoding: 'utf-8' });

    expect(seen.map(s => s.fn)).toEqual(['execFileSync', 'spawn']);
    expect(seen[0].options).toMatchObject({ windowsHide: true, encoding: 'utf-8' });
    expect(seen[1].options).toMatchObject({ windowsHide: true, detached: false });
  });

  it.each(['darwin', 'linux'] as const)('2. %s: the options as given, untouched; execCli in a group of its own, its environment as given', async (platform) => {
    unpin = pinPlatform(platform);
    const { execCliSync, execCli } = await import('../../../electron/providers/cli-exec');
    const sync = { encoding: 'utf-8' as const, stdio: 'pipe' as const };
    const async = { encoding: 'utf-8' as const, timeout: 5000 };

    execCliSync('claude', ['mcp', 'list'], sync);
    await execCli('claude', ['mcp', 'list'], async);

    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ fn: 'execFileSync', file: 'claude' });
    expect(seen[0].options).toBe(sync);
    expect(seen[1]).toMatchObject({ fn: 'spawn', file: 'claude' });
    expect(seen[1].options).toMatchObject({ detached: true });
    expect((seen[1].options as { env?: unknown }).env).toBeUndefined();
  });
});
