import { spawn, type ChildProcess, type ExecFileException, type ExecFileOptions } from 'child_process';
import { isQuitting } from './quit-state';
import { endProbe, holdForQuit } from './version-probe';

/**
 * execFile for every command Tars runs outside an agent's terminal, held for the quit (BAC-670).
 *
 * A command Tars started with a bare execFile ran on after the quit: its timeout was a timer of Tars's, gone with
 * it, and nothing else ended it. On Linux it also held the descriptors Tars had inherited (Linux closes none when it
 * starts a child): two `codex login status` left by a quit held the pipes Playwright hands Electron, and app.close()
 * never ended. macOS and Windows pass no such descriptor, and the orphans ran on there, holding nothing of Tars's.
 *
 * Each command now runs as the version probes do (version-probe.ts): in a process group of its own on macOS and
 * Linux, so what it starts ends with it; ended whole at its timeout, not only the binary; ended whole by the quit
 * (endVersionProbes, main.ts), SIGTERM first and SIGKILL after a grace (END_GRACE_MS: git removes its index.lock); and not started once the quit has begun, its callback told so. One the quit ended is
 * an error, never an answer. On Windows, where there are no groups and `detached` would open a console, taskkill
 * ends its tree (endProbe), with no console window (windowsHide).
 *
 * The same signature as execFile, a string out (utf8 unless the options say otherwise), so a call site changes by
 * its name alone, and the same errors: the exit code in `code`, `killed` at the timeout, ENOENT for a missing binary.
 * A shell line goes as `shell: true`, which runs it as exec did (execHeldAsync).
 * __tests__/electron/process-launches.test.ts keeps every launch of the main process on it, or named with its
 * reason.
 */

/** execFile's options; the output is always a string (utf8 unless another text encoding is named). */
export type HeldOptions = Omit<ExecFileOptions, 'encoding'> & { encoding?: string | null };

export type HeldCallback = (err: ExecFileException | null, stdout: string, stderr: string) => void;

/** The error a command gets when the quit refused it or ended it: never its answer. */
function quitError(line: string, ended: boolean): ExecFileException {
  const err = new Error(ended ? `${line} was ended by the quit` : `Tars is quitting: ${line} is not started`) as ExecFileException;
  err.code = 'TARS_QUITTING';
  return err;
}

const MAX_BUFFER = 1024 * 1024;

export function execFileHeld(
  file: string,
  args: readonly string[],
  options: HeldOptions,
  callback: HeldCallback,
): ChildProcess | undefined {
  const line = [file, ...args].join(' ');
  if (isQuitting()) {
    setImmediate(() => callback(quitError(line, false), '', ''));
    return undefined;
  }
  const { timeout, maxBuffer = MAX_BUFFER, cwd, env, shell, windowsVerbatimArguments } = options;
  const encoding = (options.encoding && options.encoding !== 'buffer' ? options.encoding : 'utf8') as BufferEncoding;
  // spawn, not execFile: execFile hands spawn a fixed list of options, and `detached` is not on it. A group of its
  // own, which endProbe() signals whole; not on Windows, where it would open a console of its own. stdin a pipe left
  // open, as execFile leaves it.
  const child = spawn(file, [...args], {
    cwd, env, shell, windowsVerbatimArguments, windowsHide: true, detached: process.platform !== 'win32',
  });
  const release = holdForQuit(child);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let size = 0;
  let ended: 'timeout' | 'maxBuffer' | undefined;
  let settled = false;
  const collect = (into: Buffer[]) => (chunk: Buffer) => {
    size += chunk.length;
    if (size > maxBuffer && !ended) { ended = 'maxBuffer'; void endProbe(child); return; }
    into.push(chunk);
  };
  child.stdout?.on('data', collect(out));
  child.stderr?.on('data', collect(err));
  const timer = timeout ? setTimeout(() => { if (!ended) ended = 'timeout'; void endProbe(child); }, timeout) : undefined;
  const settle = (spawnError: (Error & { code?: unknown }) | null, code: number | null, signal: NodeJS.Signals | null) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    const held = release();
    void endProbe(child);
    const stdout = Buffer.concat(out).toString(encoding);
    const stderr = Buffer.concat(err).toString(encoding);
    let end: ExecFileException | null = null;
    if (spawnError) {
      end = spawnError as ExecFileException;
    } else if (ended === 'maxBuffer') {
      end = new Error(`${line}: stdout or stderr past ${maxBuffer} bytes`) as ExecFileException;
      end.code = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
    } else if (ended === 'timeout') {
      end = new Error(`${line} did not answer in ${timeout} ms`) as ExecFileException;
      end.killed = true;
      end.signal = signal ?? 'SIGKILL';
    } else if (!held) {
      end = quitError(line, true);
    } else if (code !== 0 || signal) {
      end = new Error(`Command failed: ${line}${stderr ? `\n${stderr}` : ''}`) as ExecFileException;
      end.code = code ?? undefined;
      end.signal = signal ?? undefined;
    }
    if (end) end.cmd = line;
    callback(end, stdout, stderr);
  };
  child.on('error', e => settle(e, null, null));
  child.on('close', (code, signal) => settle(null, code, signal));
  return child;
}

/** execFileHeld as promisify(execFile) gives it: the error carries what the command wrote. */
export function execFileHeldAsync(
  file: string,
  args: readonly string[] = [],
  options: HeldOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileHeld(file, args, options, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

/** A shell line, as promisify(exec) ran it (/bin/sh -c, cmd.exe on Windows), held the same way. */
export function execHeldAsync(command: string, options: HeldOptions = {}): Promise<{ stdout: string; stderr: string }> {
  return execFileHeldAsync(command, [], { ...options, shell: true });
}
