import { spawn } from 'child_process';
import { killTree } from '../platform/kill-tree';
import { loadStepEnv, egressEnv } from './load-session';

/**
 * A load task's steps (trace feature C3, part 3): its setup lines before its session and its test_cmd after it, from
 * the approved snapshot only (load-engine.ts holds the heavy-run slot around them, this runs the process).
 *
 * - Through the system's shell (`/bin/sh -c`, `cmd.exe /d /s /c`): the pool writes them as command lines.
 * - Unattended: its standard input closed, so a step that asks waits on nothing; its output not kept (a step's output
 *   can hold anything, and nothing reads it).
 * - In its worktree, in a process group of its own on macOS and Linux, so the whole tree goes at its cap or at a stop
 *   (`kill(-pid)`); on Windows, `taskkill /PID <pid> /T /F` by its absolute path (platform/kill-tree.ts).
 * - In the environment load-session.ts gives a step (the Audit's I-1 on #697): Tars's own by an allowlist, none of its
 *   tokens and identities nor any login of the owner's, HOME the arrival's own, gh with no config, git with no system
 *   config, no credential helper, no prompt and the push block; and CI=1.
 */

export interface StepResult {
  /** The step's exit code; null when it was killed. */
  exitCode: number | null;
  /** Killed at its cap, its whole tree. */
  atCap: boolean;
  /** Killed by a stop of the window. */
  aborted: boolean;
  durationMs: number;
  /** Never started: its sandbox refused it (load-sandbox.ts), why. */
  refused?: string;
}

/** What runs a step's shell: the same, in its arrival's sandbox (load-sandbox.ts sandboxedCommand). */
export type StepWrap = (file: string, args: string[]) => { file: string; args: string[] };

/** A step's environment, from the one given (Tars's own, its PATH completed by the caller), in the arrival's home. */
export function stepEnv(base: Record<string, string | undefined>, home: string, egressPort?: number): Record<string, string> {
  return { ...loadStepEnv(base, home), ...egressEnv(egressPort), CI: '1' };
}

/** Ends the step and everything under it. */
function killStepTree(pid: number): void {
  if (process.platform === 'win32') {
    void killTree(pid).catch(err => console.error(`[load] the step ${pid} was not killed: ${(err as Error).message}`));
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* the group is gone */ }
}

/**
 * Runs one step to its end, its cap, or a stop, in what its wrap says (its arrival's sandbox, the sandbox plan's C1):
 * never without one. A wrap that refuses (no sandbox on this machine) starts nothing, and the result says why.
 */
export function runStep(o: { command: string; cwd: string; env: Record<string, string>; capMs: number; signal?: AbortSignal; wrap: StepWrap }): Promise<StepResult> {
  const started = Date.now();
  const win = process.platform === 'win32';
  let shell: { file: string; args: string[] };
  try {
    if (typeof o.wrap !== 'function') throw new Error('a step runs in its arrival\'s sandbox, and it was given none');
    shell = win ? o.wrap(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', o.command]) : o.wrap('/bin/sh', ['-c', o.command]);
  } catch (err) {
    return Promise.resolve({ exitCode: null, atCap: false, aborted: false, durationMs: 0, refused: (err as Error).message });
  }
  return new Promise((resolve) => {
    // Exactly the step's environment: what stepEnv kept, nothing of Tars's own added by spawn.
    const env = o.env as NodeJS.ProcessEnv;
    const child = win
      ? spawn(shell.file, shell.args, { cwd: o.cwd, env, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
      : spawn(shell.file, shell.args, { cwd: o.cwd, env, stdio: 'ignore', detached: true });
    let atCap = false;
    let aborted = false;
    let settled = false;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(cap);
      o.signal?.removeEventListener('abort', onAbort);
      // The group's last member may outlive the shell: what it started goes with it.
      if (!win && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
      resolve({ exitCode: atCap || aborted ? null : exitCode, atCap, aborted, durationMs: Date.now() - started });
    };
    const kill = () => { if (child.pid) killStepTree(child.pid); };
    const cap = setTimeout(() => { atCap = true; kill(); }, Math.max(0, o.capMs));
    const onAbort = () => { aborted = true; kill(); };
    if (o.signal?.aborted) onAbort();
    else o.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', () => finish(null));
    child.on('exit', (code) => finish(code));
  });
}
