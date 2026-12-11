import { spawn, type ChildProcess } from 'child_process';
import { refuseWhileQuitting } from './quit-state';
import { resolveCliBinary, killTree } from '../platform';

/**
 * `<binary> --version`, run so that the quit ends it.
 *
 * Settings asks each CLI for its version (`shell:version`: amp, gemini, codex
 * and the rest) and Settings > System asks claude, with an 8 s timeout. Those
 * were plain execFile calls the quit knew nothing of: amp, started just before
 * a quit, kept writing into the home after Tars was gone (the Audit's gate of
 * #298, measured by QA's bench). Each probe now runs in a process group of its
 * own, so what it starts ends with it, and the quit's first pass ends every
 * group still running (endVersionProbes, main.ts). One asked for during the
 * quit is refused.
 *
 * What codex is asked at an agent's launch (`codex login status`, `codex
 * --help`, providers/codex-cli.ts) goes the same way since BAC-670 (probeCli),
 * and so does the login shell asked for its CODEX_HOME (holdForQuit): two
 * `codex login status` outlived a quit on Linux, init's children, holding the
 * descriptors Tars had inherited.
 */

const running = new Set<ChildProcess>();

/**
 * How long a command Tars ends has to end itself after SIGTERM before SIGKILL. git catches SIGTERM to remove its
 * index.lock; one ended by SIGKILL left it, and every later git in that repository failed until someone removed it
 * by hand (the Audit's NO-MERGE of #906 at 29a9c53afd: execFile's timeout had always sent SIGTERM).
 */
export const END_GRACE_MS = 1_000;

const stillRuns = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** Whether any process of the group led by `pid` is still there (a zombie leader not yet reaped included). */
function groupLives(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How often endProbe looks whether what it asked to end has ended, during the grace. */
const GRACE_LOOK_MS = 25;

/**
 * The probe's whole group, then the probe itself should it have left it: SIGTERM, then SIGKILL to what is left
 * after the grace. Resolves as soon as the group has ended (QA's note on 0b06f80969: a quit waited the whole second
 * for commands already gone), else once the SIGKILL is sent. Also for the other commands Tars runs in a group of
 * their own so the quit ends them (claude-accounts/auth.ts, core/held-exec.ts).
 */
export function endProbe(child: ChildProcess, graceMs = END_GRACE_MS): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  const graceThen = (ended: () => boolean, then: () => Promise<void> | void) => new Promise<void>(resolve => {
    const until = Date.now() + graceMs;
    const look = () => {
      if (ended()) { resolve(); return; }
      if (Date.now() >= until) { void Promise.resolve(then()).catch(() => {}).finally(resolve); return; }
      setTimeout(look, Math.min(GRACE_LOOK_MS, Math.max(until - Date.now(), 0))).unref?.();
    };
    setTimeout(look, 0).unref?.();
  });
  // Windows has no process groups and no signal a console program can catch:
  // taskkill /T without /F asks the tree to close, which a console program
  // ignores, then /F ends it, as execFile's timeout always did. Only while the
  // probe runs: once Node has read its exit, its id is free and Windows may
  // have handed it to another process, whose tree /T would end (as
  // acp/client.ts's endProcessTreeOnWindows; version-probe-windows.test.ts).
  if (process.platform === 'win32') {
    if (!stillRuns(child)) return Promise.resolve();
    void killTree(pid, 'win32', undefined, false).catch(() => {});
    return graceThen(() => !stillRuns(child), async () => { if (stillRuns(child)) await killTree(pid).catch(() => {}); });
  }
  try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
  try { if (stillRuns(child)) child.kill('SIGTERM'); } catch { /* already gone */ }
  return graceThen(() => !stillRuns(child) && !groupLives(pid), () => {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    try { if (stillRuns(child)) child.kill('SIGKILL'); } catch { /* already gone */ }
  });
}

/**
 * Keeps a command Tars started, in a group of its own, for the quit to end (endVersionProbes). The function it
 * returns lets go of it, and says whether it still held it: false once the quit has ended it.
 */
export function holdForQuit(child: ChildProcess): () => boolean {
  running.add(child);
  return () => running.delete(child);
}

/** How a probe ended: its exit code, or the signal that ended it, and what it said. */
export interface ProbeEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * `<binary> <args>`, run so that the quit ends it, in a process group of its own, ended whole at its time and at
 * the quit. Resolves with how it ended; rejects when it could not be started, did not answer in `timeoutMs`, was
 * ended by the quit, or was asked for during it (`what` names it then). Also what codex is asked at an agent's
 * launch (providers/codex-cli.ts, BAC-670: two `codex login status` outlived the quit on Linux).
 */
export function probeCli(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  what: string,
): Promise<ProbeEnd> {
  try {
    refuseWhileQuitting(what);
  } catch (err) {
    return Promise.reject(err);
  }
  // On Windows the binary as the platform layer finds it: an npm .cmd shim
  // cannot be started without a shell (EINVAL), so it is read through to node
  // and its script. Elsewhere it is the binary as given.
  const cli = resolveCliBinary(binary, env, process.platform);
  if (!cli.ok) return Promise.reject(new Error(cli.detail));
  const line = [binary, ...args].join(' ');
  return new Promise((resolve, reject) => {
    // detached: a group of its own, which endProbe() can signal whole; a timeout on
    // the binary alone would leave what it started running. Not on Windows,
    // where it would open a console of its own and taskkill ends the tree.
    const child = spawn(cli.file, [...cli.prefixArgs, ...args], {
      env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const release = holdForQuit(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => { stdout += String(d); });
    child.stderr?.on('data', d => { stderr += String(d); });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; void endProbe(child); }, timeoutMs);
    const settle = (err: Error | null, code: number | null = null, signal: NodeJS.Signals | null = null) => {
      clearTimeout(timer);
      if (!release() && !err) err = new Error(`${line} was ended by the quit`);
      void endProbe(child);
      if (err) reject(err);
      else resolve({ code, signal, stdout, stderr });
    };
    child.on('error', err => settle(err));
    child.on('close', (code, signal) => {
      if (timedOut) settle(new Error(`${line} did not answer in ${timeoutMs} ms`));
      else settle(null, code, signal);
    });
  });
}

export async function probeVersion(
  binary: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 8000,
): Promise<{ stdout: string; stderr: string }> {
  const { code, signal, stdout, stderr } = await probeCli(binary, ['--version'], env, timeoutMs, 'version probe');
  if (code === 0) return { stdout, stderr };
  throw new Error(`${binary} --version ${signal ? `was ended by ${signal}` : `exited with ${code}`}${stderr ? `: ${stderr.trim()}` : ''}`);
}

/**
 * Ends every probe and held command still running, and what each started: SIGTERM, then SIGKILL after the grace.
 * For the quit, which waits on it (main.ts) as it waits on the terminals.
 */
export function endVersionProbes(): Promise<void> {
  const ending = [...running].map(child => endProbe(child));
  running.clear();
  return Promise.all(ending).then(() => undefined);
}
