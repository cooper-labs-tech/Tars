import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { skipOnWindows } from '../../setup/platform-limits';

/**
 * QA, 12/12 (#906 at ef01481fd8, t-3194bebc): the quit now stops waiting as soon as a command's group has ended,
 * instead of the whole grace. Written before looking for a test of it, from the ways that can fail:
 * 1. The wait ends once the command itself has ended on SIGTERM, while what it started, deaf to SIGTERM, still runs:
 *    no SIGKILL is sent, and the child outlives the quit (the orphan of BAC-670, by another road).
 * 2. The quit then waits past the grace for that child.
 * Red with QA's mutant `leaderonly` (the wait ends with the command alone, its group not looked at).
 * Not on Windows: no process groups and no signal a console program can catch there (held-exec-quit.test.ts).
 */

const REASON = 'Windows has no process groups and no signal a console program can catch';
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function fresh() {
  const { vi } = await import('vitest');
  vi.resetModules();
  const probe = await import('../../../electron/core/version-probe');
  const held = await import('../../../electron/core/held-exec');
  return { probe, held };
}

/** A command that ends at once on SIGTERM, having started a child deaf to it, whose pid it writes down. */
function deafChild(): { script: string; dir: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-qa-deaf-child-')));
  const script = path.join(dir, 'cmd.js');
  fs.writeFileSync(script, [
    "const { spawn } = require('child_process'); const fs = require('fs');",
    "const child = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1 << 30);\"], { stdio: 'ignore' });",
    "setTimeout(() => fs.writeFileSync(__filename + '.child', String(child.pid)), 300);",
    'setInterval(() => {}, 1 << 30);',
    '',
  ].join('\n'));
  return { script, dir };
}

describe('the quit and a command whose child is deaf to SIGTERM (QA on ef01481fd8)', () => {
  it.skipIf(skipOnWindows(REASON))('1, 2. the command ends on SIGTERM, its deaf child is ended all the same, within the grace and a little', async () => {
    const { probe, held } = await fresh();
    const { script, dir } = deafChild();
    let child = 0;
    try {
      const end = held.execFileHeldAsync(process.execPath, [script], { timeout: 60_000 }).catch(() => undefined);
      for (const until = Date.now() + 10_000; !fs.existsSync(`${script}.child`) && Date.now() < until;) await settle(50);
      child = Number(fs.readFileSync(`${script}.child`, 'utf8'));
      expect(alive(child), 'the deaf child never ran').toBe(true);
      const began = Date.now();
      await probe.endVersionProbes();
      const waited = Date.now() - began;
      await end;
      await settle(300);
      expect(alive(child), 'the child deaf to SIGTERM outlived the quit').toBe(false);
      expect(waited, 'the quit waited past the grace').toBeLessThan(5_000);
    } finally {
      if (child && alive(child)) process.kill(child, 'SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
