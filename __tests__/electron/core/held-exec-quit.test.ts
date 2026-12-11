import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A command Tars runs outside an agent's terminal ends with the quit (BAC-670, the class).
 *
 * `codex login status` left running by a quit held, on Linux, the pipes Playwright hands Electron, and app.close()
 * never ended (codex-probes-quit.test.ts). Every other command Tars started with a bare execFile, exec or spawn ran
 * the same way: its timeout was a timer of Tars's, gone with it, and the quit ended none of them. execFileHeld
 * (electron/core/held-exec.ts) runs them as the version probes run, and process-launches.test.ts keeps every launch
 * on it, or named with its reason.
 *
 * How it fails, written before the code (11/12):
 * 1. A command running when the quit begins outlives Tars, and what it started too.
 * 2. A command past its timeout is ended alone: what it started runs on (execFile's timeout signals the binary).
 * 3. One the quit ended is read as an answer: its callback gets no error.
 * 4. One asked for once the quit has begun is started.
 * 5. A shell line (exec's way, execHeldAsync) is not held: the shell and its command outlive the quit.
 * 6. Over-correction: a command that answers in time is no longer read as execFile read it: its output, a non-zero
 *    exit as an error with its code and what it wrote, a missing binary as ENOENT, output past maxBuffer as an error.
 * The stand-in is node and a script, started as a file with arguments: the same on Windows, with no npm shim.
 */

const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function fresh() {
  const { vi } = await import('vitest');
  vi.resetModules();
  const quit = await import('../../../electron/core/quit-state');
  const probe = await import('../../../electron/core/version-probe');
  const held = await import('../../../electron/core/held-exec');
  return { quit, probe, held };
}

/** A script that marks its start, starts a child, and whose child and itself write a second later, then answer. */
function standIn(): { script: string; dir: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-held-exec-')));
  const script = path.join(dir, 'cmd.js');
  fs.writeFileSync(script, [
    "const { spawn } = require('child_process'); const fs = require('fs');",
    "spawn(process.execPath, ['-e', 'setTimeout(() => require(\"fs\").writeFileSync(process.argv[1], \"\"), 1000)', __filename + '.child'], { stdio: 'ignore' });",
    "fs.writeFileSync(__filename + '.started', '');",
    "setTimeout(() => { fs.writeFileSync(__filename + '.self', ''); console.log('late answer'); }, 1000);",
    '',
  ].join('\n'));
  return { script, dir };
}

async function untilStarted(script: string): Promise<void> {
  for (const until = Date.now() + 10_000; !fs.existsSync(`${script}.started`) && Date.now() < until;) await settle(50);
  expect(fs.existsSync(`${script}.started`), 'the stand-in never started').toBe(true);
}

async function nothingWritesAfter(script: string, what: string): Promise<void> {
  await settle(2500);
  expect(fs.existsSync(`${script}.self`), `the command wrote after ${what}`).toBe(false);
  expect(fs.existsSync(`${script}.child`), `what the command started wrote after ${what}`).toBe(false);
}

type End = { err: (Error & { code?: unknown; killed?: boolean }) | null; stdout: string; stderr: string };

describe('a command Tars runs outside a terminal, at the quit', () => {
  it('1, 3. one running when the quit begins ends with what it started, and is no answer', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = standIn();
    try {
      const end = new Promise<End>(resolve => held.execFileHeld(process.execPath, [script], { timeout: 30_000 }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
      await untilStarted(script);
      probe.endVersionProbes();
      const { err } = await end;
      expect(err, 'a command the quit ended was read as an answer').not.toBeNull();
      await nothingWritesAfter(script, 'the quit');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('2. one past its timeout is ended with what it started', async () => {
    const { held } = await fresh();
    const { script, dir } = standIn();
    try {
      const end = new Promise<End>(resolve => held.execFileHeld(process.execPath, [script], { timeout: 300 }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
      const { err } = await end;
      expect(err?.killed, 'a command past its time is not said ended').toBe(true);
      await nothingWritesAfter(script, 'its timeout');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('4. none is started once the quit has begun', async () => {
    const { quit, held } = await fresh();
    const { script, dir } = standIn();
    try {
      quit.beginQuit();
      const end = await new Promise<End>(resolve => held.execFileHeld(process.execPath, [script], {}, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
      expect(end.err?.code).toBe('TARS_QUITTING');
      await expect(held.execFileHeldAsync(process.execPath, [script])).rejects.toThrow(/quitting/);
      await settle(500);
      expect(fs.existsSync(`${script}.started`), 'a command was started during the quit').toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('5. a shell line running when the quit begins ends with its shell and what it started', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = standIn();
    try {
      const end = held.execHeldAsync(`"${process.execPath}" "${script}"`, { timeout: 30_000 });
      await untilStarted(script);
      probe.endVersionProbes();
      await expect(end).rejects.toBeTruthy();
      await nothingWritesAfter(script, 'the quit');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('a command that answers is read as before (over-correction)', () => {
  it('6. its output, a failing exit with its code and output, a missing binary', async () => {
    const { held } = await fresh();
    await expect(held.execFileHeldAsync(process.execPath, ['-e', 'process.stdout.write("ok")'])).resolves.toEqual({ stdout: 'ok', stderr: '' });
    await expect(held.execHeldAsync(`"${process.execPath}" -e "process.stdout.write('line')"`)).resolves.toMatchObject({ stdout: 'line' });
    const failed = await held.execFileHeldAsync(process.execPath, ['-e', 'process.stdout.write("half"); process.exit(3)']).catch(e => e);
    expect(failed).toMatchObject({ code: 3, stdout: 'half' });
    const missing = await held.execFileHeldAsync(path.join(os.tmpdir(), 'tars-no-such-binary'), []).catch(e => e);
    expect(missing).toMatchObject({ code: 'ENOENT' });
    const big = await held.execFileHeldAsync(process.execPath, ['-e', 'process.stdout.write("x".repeat(4096))'], { maxBuffer: 1024 }).catch(e => e);
    expect(big).toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  });
});
