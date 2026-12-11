import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { skipOnWindows } from '../../setup/platform-limits';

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
 * Added after the Audit's NO-MERGE of 29a9c53afd (the commands were ended by SIGKILL, where execFile's timeout sent
 * SIGTERM, which git catches to remove its index.lock):
 * 7. A git that writes (a commit, its index locked), ended by the quit or at its timeout, leaves its index.lock, and
 *    every later git in that repository fails until someone removes it by hand.
 * 8. A command that catches SIGTERM to clean up gets no time to.
 * 9. A command that ignores SIGTERM outlives the quit, or the quit waits for it past its grace.
 * 10. The quit waits the whole grace for a command whose group has already ended on SIGTERM (QA's low note on
 *     0b06f80969: every quit with a command running took a second more).
 * The stand-in is node and a script, started as a file with arguments: the same on Windows, with no npm shim.
 */

const SIGNALS_REASON = 'Windows has no signal a console program can catch: taskkill without /F cannot end git or node there, '
  + 'and /F ends them as execFile\'s timeout always did, so git\'s lock is not this test\'s on Windows; '
  + 'these run on macOS, Linux and CI';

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

/**
 * A repository with a tracked file changed and a pre-commit hook that waits: `git commit -a` holds index.lock while
 * the hook runs (a plain `git commit` writes the index and lets go of the lock before its hooks).
 */
function lockedCommit(): { repo: string; args: string[] } {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-held-git-')));
  const hooks = path.join(repo, '.hooks');
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  execFileSync('git', ['-C', repo, 'add', 'a.txt']);
  execFileSync('git', ['-C', repo, ...who, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'first']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'b\n');
  return { repo, args: ['-C', repo, '-c', `core.hooksPath=${hooks}`, ...who, 'commit', '-a', '-q', '-m', 'x'] };
}

async function untilFile(file: string): Promise<void> {
  for (const until = Date.now() + 10_000; !fs.existsSync(file) && Date.now() < until;) await settle(50);
  expect(fs.existsSync(file), `${path.basename(file)} never appeared`).toBe(true);
}

/** A command that writes `.cleaned` 200 ms after SIGTERM and then exits; or, with `deaf`, ignores SIGTERM. */
function terminable(deaf: boolean): { script: string; dir: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-held-term-')));
  const script = path.join(dir, 'cmd.js');
  fs.writeFileSync(script, [
    "const fs = require('fs');",
    deaf
      ? "process.on('SIGTERM', () => {});"
      : "process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync(__filename + '.cleaned', ''); process.exit(0); }, 200));",
    "fs.writeFileSync(__filename + '.started', String(process.pid));",
    'setInterval(() => {}, 1 << 30);',
    '',
  ].join('\n'));
  return { script, dir };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('a command ended by the quit or its timeout may end itself first (the Audit on 29a9c53afd)', () => {
  it.skipIf(skipOnWindows(SIGNALS_REASON))('7. a git commit ended by the quit leaves no index.lock', async () => {
    const { probe, held } = await fresh();
    const { repo, args } = lockedCommit();
    try {
      const end = held.execFileHeldAsync('git', args, { timeout: 60_000 }).then(() => null, e => e);
      await untilFile(path.join(repo, '.git', 'index.lock'));
      await probe.endVersionProbes();
      expect(await end, 'a commit the quit ended was read as done').toBeTruthy();
      expect(fs.existsSync(path.join(repo, '.git', 'index.lock')), 'the quit left git\'s index.lock').toBe(false);
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-a', '-q', '-m', 'after']);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(skipOnWindows(SIGNALS_REASON))('7. a git commit past its timeout leaves no index.lock', async () => {
    const { held } = await fresh();
    const { repo, args } = lockedCommit();
    try {
      const err = held.execFileHeldAsync('git', args, { timeout: 3000 }).catch(e => e);
      await untilFile(path.join(repo, '.git', 'index.lock'));
      expect((await err)?.killed).toBe(true);
      expect(fs.existsSync(path.join(repo, '.git', 'index.lock')), 'the timeout left git\'s index.lock').toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(skipOnWindows(SIGNALS_REASON))('8. a command that cleans up on SIGTERM has the time to, at the quit', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = terminable(false);
    try {
      const end = held.execFileHeldAsync(process.execPath, [script], { timeout: 60_000 }).catch(() => undefined);
      await untilFile(`${script}.started`);
      await probe.endVersionProbes();
      await end;
      expect(fs.existsSync(`${script}.cleaned`), 'the command got no time to clean up').toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('9. a command deaf to SIGTERM is gone once the quit has ended it, past the grace', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = terminable(true);
    try {
      const end = held.execFileHeldAsync(process.execPath, [script], { timeout: 60_000 }).catch(() => undefined);
      await untilFile(`${script}.started`);
      const pid = Number(fs.readFileSync(`${script}.started`, 'utf8'));
      const began = Date.now();
      await probe.endVersionProbes();
      const waited = Date.now() - began;
      await end;
      await settle(200);
      expect(alive(pid), 'a command deaf to SIGTERM outlived the quit').toBe(false);
      expect(waited, 'the quit waited past the grace').toBeLessThan(5_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('the quit waits no longer than the commands it ends (QA on 0b06f80969)', () => {
  it.skipIf(skipOnWindows(SIGNALS_REASON))('10. a command that ends at once on SIGTERM does not hold the quit for the grace', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = standIn();
    try {
      const end = held.execFileHeldAsync(process.execPath, [script], { timeout: 60_000 }).catch(() => undefined);
      await untilStarted(script);
      const began = Date.now();
      await probe.endVersionProbes();
      const waited = Date.now() - began;
      await end;
      expect(waited, 'the quit waited the grace for a command already gone').toBeLessThan(probe.END_GRACE_MS / 2);
      await nothingWritesAfter(script, 'the quit');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
