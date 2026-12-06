import { realFs, type Env, type FsProbe } from './fs-probe';
import { getPath, withPath } from './path-env';
import { readPosixWords, PosixWordsError } from './posix-words';
import { resolveCliBinary, type CliBinaryFailure } from './cli-binary';
import { quoteWindowsArg, windowsCommandLineRefusal } from './windows-command-line';
import { Refusal } from '../utils/answer-error';

/**
 * A provider's command as the thing an agent's PTY runs.
 *
 * darwin/linux: today's shape, byte for byte, nothing parsed. The API path
 * (agent-routes.ts spawnAgentSession) spawns `/bin/bash -l -c "cd '<dir>' &&
 * exec <cmd>"`; the typed paths (ipc-handlers.ts agent:start, bot-core.ts
 * typeLaunch) type `cd '<dir>' && <cmd>` into a shell already running. Both
 * are returned, the caller picks the one it uses today.
 *
 * win32: no shell, no `cd`, nothing typed. The command is read back into argv
 * (posix-words.ts), its binary resolved against the env the child gets
 * (cli-binary.ts: a .exe, or node.exe plus an npm shim's script), and the
 * Windows command line built by us (windows-command-line.ts) for node-pty,
 * which starts the CLI itself in `cwd` through ConPTY. A prompt's newlines
 * therefore stay inside one argument and never reach a shell as lines. The
 * caller spawns `spawnPty(file, commandLine, { cwd, env })` (core/pty-spawn.ts).
 */

export interface PosixLaunch {
  platform: 'posix';
  shell: '/bin/bash';
  /** For a PTY spawned to run the CLI: `-l -c "cd '<dir>' && exec <cmd>"`. */
  args: ['-l', '-c', string];
  /** For a shell already running: `cd '<dir>' && <cmd>`, typed. */
  typedLine: string;
  cwd: string;
  /** The env passed in, the same object. */
  env: Env;
}

export interface DirectLaunch {
  platform: 'win32';
  /** The executable, absolute: node-pty's `file`. */
  file: string;
  /** The arguments as one string, quoted: node-pty's `args`, appended as is after `file`. */
  commandLine: string;
  /** [file, ...arguments], what the CLI receives, for logs and tests. */
  argv: string[];
  cwd: string;
  /** A copy of the env with PATH under one key (see path-env.ts withPath). */
  env: Env;
  /** The PTY's process is the CLI: what spawnAgentPty records, as `-c` said it before. */
  runsCommand: true;
}

export type Launch = PosixLaunch | DirectLaunch;

export type LaunchErrorCode = 'command-grammar' | 'binary' | 'command-line';

/**
 * A CLI command Windows cannot start as it is configured, said in Tars's words: a refusal, which answerError passes
 * to the window and the agent as it is. `reason` says which: its kind, not an ErrorCode, so not Refusal's `code`.
 */
export class LaunchError extends Refusal {
  constructor(
    readonly reason: LaunchErrorCode,
    message: string,
    cause?: unknown,
    /** The resolver's answer, for reason 'binary'. */
    readonly binary?: CliBinaryFailure,
  ) {
    super(message);
    if (cause !== undefined) this.cause = cause;
    this.name = 'LaunchError';
  }
}

export function toLaunch(
  cliCommand: string,
  cwd: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  deps: { fs?: FsProbe } = {},
): Launch {
  if (platform !== 'win32') {
    const quotedDir = cwd.replace(/'/g, "'\\''");
    return {
      platform: 'posix',
      shell: '/bin/bash',
      args: ['-l', '-c', `cd '${quotedDir}' && exec ${cliCommand}`],
      typedLine: `cd '${quotedDir}' && ${cliCommand}`,
      cwd,
      env,
    };
  }

  const words = readPosixWords(cliCommand);
  if (words instanceof PosixWordsError) {
    throw new LaunchError('command-grammar', `The CLI command cannot be launched without a shell: ${words.message}`, words);
  }

  const childPath = getPath(env, 'win32');
  const childEnv = childPath === undefined ? { ...env } : withPath(env, childPath, 'win32');
  const binary = resolveCliBinary(words[0], childEnv, 'win32', deps.fs ?? realFs);
  if (!binary.ok) throw new LaunchError('binary', `Cannot start ${words[0]}: ${binary.detail}`, undefined, binary);

  const args = [...binary.prefixArgs, ...words.slice(1)];
  const refused = windowsCommandLineRefusal([binary.file, ...args]);
  if (refused) throw new LaunchError('command-line', refused.message, refused);

  return {
    platform: 'win32',
    file: binary.file,
    commandLine: args.map(quoteWindowsArg).join(' '),
    argv: [binary.file, ...args],
    cwd,
    env: childEnv,
    runsCommand: true,
  };
}
