import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A git that never ends by itself, first on the PATH while `run` runs, for the tests of a git call past its bound
 * (safe-git.test.ts G12, workspace-snapshot.test.ts 7). A bound of 1 ms is no hang: on Linux git often ends first
 * (QA's red on #896, 12/12).
 * - `hang` dies of the signal it is stopped with;
 * - `clean` stops cleanly when told: it exits 0 having printed nothing, as a git ending just as its bound falls does.
 * Both write their pids, so a test can show nothing is left running. A `#!/bin/sh` script: not for Windows, where
 * gitCommand() looks for git.exe on the PATH.
 */
export const STAND_IN_REASON = 'a #!/bin/sh stand-in for git cannot run on Windows, where gitCommand() looks for git.exe on '
  + 'the PATH; the bound is the same Node timer on every system, and these run on macOS, Linux and CI';

export async function withGitStandIn<T>(root: string, kind: 'hang' | 'clean', run: () => Promise<T>): Promise<{ result: T; leftRunning: () => Promise<{ started: number; alive: number[] }> }> {
  const bin = fs.mkdtempSync(path.join(root, `git-${kind}-`));
  const pids = path.join(bin, 'pids');
  const body = kind === 'hang'
    ? `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 30\n`
    : `#!/bin/sh\necho $$ >> '${pids}'\ntrap 'kill "$p" 2>/dev/null; exit 0' TERM\nsleep 30 &\np=$!\necho $p >> '${pids}'\nwait "$p"\n`;
  fs.writeFileSync(path.join(bin, 'git'), body, { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was ?? ''}`;
  let result: T;
  try {
    result = await run();
  } finally {
    process.env.PATH = was;
  }
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  /** How many processes the stand-in started, and those still there after up to 2 s (a killed child is reaped a moment later). */
  const leftRunning = async () => {
    const all = fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [];
    for (let waited = 0; waited < 2000 && all.some(alive); waited += 50) await new Promise(r => setTimeout(r, 50));
    return { started: all.length, alive: all.filter(alive) };
  };
  return { result, leftRunning };
}
