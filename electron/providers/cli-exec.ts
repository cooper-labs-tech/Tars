import {
  execFileSync, spawn, type ChildProcess, type ExecFileOptionsWithStringEncoding, type ExecFileSyncOptionsWithStringEncoding,
} from 'child_process';
import { endProbe, watchProbe } from '../core/version-probe';
import { refuseWhileQuitting } from '../core/quit-state';
import {
  cliEnv, realFs, resolveCliBinary,
  type CliBinaryFailure, type Env, type FsProbe,
} from '../platform';

/**
 * How Tars runs a CLI outside an agent's PTY, and finds one on Windows.
 *
 * Registering an MCP server (`claude mcp add`, `codex mcp add`, ...), asking
 * `claude mcp list`, the kanban's one-shot `claude -p`, `gws auth status`:
 * each used to hand a bare name to execFile, or a whole line to a shell. On
 * Windows the bare name finds only a .exe (libuv skips PATHEXT), so every npm
 * install (claude.cmd, codex.cmd) was ENOENT and the error was swallowed; and
 * a line handed to cmd.exe is split and expanded. Here the name goes through
 * the platform layer's resolveCliBinary and the CLI is started with execFile
 * and an argv: `file` is a .exe or node.exe, and an npm shim's script goes in
 * front of the arguments, with no console window (windowsHide): Tars is a
 * GUI program, and each CLI started from it would flash one. darwin and linux
 * get the name as given and the options as given, which is what execFile got
 * before, byte for byte.
 *
 * The environment (cliEnv), the MCP stdio command (stdioServerCommand,
 * nodeServerCommand) and the Windows lookup (windowsCliFile, findWindowsCli,
 * windowsCliDirs, windowsGcloudDirs) live in electron/platform, and are
 * re-exported here for the callers that import them from this file.
 */
export {
  cliEnv, stdioServerCommand, nodeServerCommand,
  windowsCliFile, findWindowsCli, windowsCliDirs, windowsGcloudDirs, type CliLookup,
} from '../platform';

/** Why a CLI cannot be started: the resolver's answer, kept whole for the log. */
export class CliNotRunnableError extends Error {
  readonly failure: CliBinaryFailure;
  constructor(failure: CliBinaryFailure) {
    super(`${failure.name} cannot be started (${failure.reason}): ${failure.detail}`);
    this.name = 'CliNotRunnableError';
    this.failure = failure;
  }
}

/** The file to start for `name` and the argv it gets. Throws CliNotRunnableError. */
export function cliInvocation(
  name: string, args: readonly string[], env: Env, platform: NodeJS.Platform = process.platform, fs: FsProbe = realFs,
): { file: string; args: string[] } {
  const binary = resolveCliBinary(name, env, platform, fs);
  if (!binary.ok) throw new CliNotRunnableError(binary);
  return { file: binary.file, args: [...binary.prefixArgs, ...args] };
}

function prepare<O extends { env?: NodeJS.ProcessEnv }>(name: string, args: readonly string[], options: O) {
  const platform = process.platform;
  const env = options.env ?? (cliEnv(platform) as NodeJS.ProcessEnv | undefined);
  const invocation = cliInvocation(name, args, env ?? process.env, platform);
  if (platform === 'win32') return { ...invocation, options: { ...options, env, windowsHide: true } };
  return { ...invocation, options: env === options.env ? options : { ...options, env } };
}

/** execFileSync for a CLI named or configured by the user. Throws CliNotRunnableError before any spawn. */
export function execCliSync(name: string, args: readonly string[], options: ExecFileSyncOptionsWithStringEncoding): string {
  const run = prepare(name, args, options);
  return execFileSync(run.file, run.args, run.options);
}

/** The CLIs execCli started and has not heard the end of, each with what ends it: the quit ends them all (endCliProbes). */
const running = new Map<ChildProcess, (why: string) => void>();

/** What execFile holds of an answer by default, which execCli keeps. */
const MAX_BUFFER = 1024 * 1024;

type CliError = Error & { code?: number | string | null; signal?: NodeJS.Signals | null; killed?: boolean; stdout?: string; stderr?: string };

/**
 * A CLI asked something outside a terminal (`codex login status`, `codex --help`, `claude mcp list`, `gws auth status`),
 * answered as execFile answered: stdout and stderr, or an error with the exit code, stdout and stderr. It runs in a
 * process group of its own (macOS, Linux), so its timeout and the quit end it with what it started (endProbe: the
 * group, or taskkill /T on Windows, by its own id). execFile's timeout signalled the CLI alone, with SIGTERM, and its
 * timer died with the app: QA found stand-in CLIs alive 15 h after Tars quit mid-probe. Rejects with
 * CliNotRunnableError before any spawn, and once the quit has begun (core/quit-state.ts).
 */
export async function execCli(
  name: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding,
): Promise<{ stdout: string; stderr: string }> {
  refuseWhileQuitting(`${name} ${args[0] ?? ''}`.trim());
  const run = prepare(name, args, options);
  const { timeout, maxBuffer = MAX_BUFFER, encoding, cwd, env, windowsHide } = run.options;
  return new Promise((resolve, reject) => {
    // detached: a group of its own, which endProbe signals whole. Not on Windows, where it would open a console of its
    // own and taskkill ends the tree.
    const child = spawn(run.file, run.args, { cwd, env, windowsHide, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    // At its exit, its group ended once and its pipes closed after a drain; never signalled after (the Audit's M1).
    watchProbe(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let held = 0;
    let endedBecause: string | undefined;
    const end = (why: string) => {
      endedBecause ??= why;
      endProbe(child);
    };
    running.set(child, end);
    const timer = timeout ? setTimeout(() => end(`did not answer in ${timeout} ms`), timeout) : undefined;
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      held += chunk.length;
      if (held > maxBuffer) end(`answered more than ${maxBuffer} bytes`);
      else into.push(chunk);
    };
    child.stdout?.on('data', take(out));
    child.stderr?.on('data', take(err));
    let settled = false;
    const settle = (error: CliError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      const stdout = Buffer.concat(out).toString(encoding ?? 'utf8');
      const stderr = Buffer.concat(err).toString(encoding ?? 'utf8');
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    };
    child.on('error', error => settle(error));
    child.on('close', (code, signal) => {
      if (endedBecause) settle(Object.assign(new Error(`${name} ${args.join(' ')} ${endedBecause}`), { code: null, signal, killed: true }));
      else if (code === 0) settle(null);
      else settle(Object.assign(new Error(`Command failed: ${[run.file, ...run.args].join(' ')}\n${Buffer.concat(err).toString(encoding ?? 'utf8')}`), { code, signal, killed: false }));
    });
  });
}

/** Ends every CLI execCli started that is still running, with what it started. For the quit (main.ts). */
export function endCliProbes(): void {
  for (const end of [...running.values()]) end('was ended by the quit');
}

/** One line for a log: the resolver's reason, or the first line of the spawn error. */
export function cliFailureText(err: unknown): string {
  if (err instanceof CliNotRunnableError) return err.message;
  const text = err instanceof Error ? err.message : String(err);
  return text.split('\n')[0];
}

