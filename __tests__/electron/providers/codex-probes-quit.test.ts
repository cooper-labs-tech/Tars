import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import { CMD_SHIM_NODE } from '../services/cli-updater-windows-fakes';
import { skipOnWindows } from '../../setup/platform-limits';

/**
 * What Tars asks codex at an agent's launch ends with the quit (BAC-670).
 *
 * A codex agent's launch asks codex whether its home is signed in (`codex login status`, codexSignedIn) and which
 * flags it has (`codex --help`, readCodexFlags), and may ask the user's login shell for the CODEX_HOME it sets
 * (`<shell> -ilc`, loginShellCodexHome). The two codex commands ran through execFile with a 10 s timeout, which the
 * quit knew nothing of, unlike the version probes and `claude auth` (#298). Measured on the Linux VM on 11/12 (run
 * 20261211T134421Z-4d9d22, close-hang.json with `ss -xpn`): Tars exited, code 0, 200 ms after app.quit, and two
 * `codex login status` started by its last launches lived on, init's children. Linux starts a child by fork and exec
 * and closes none of the descriptors the parent inherited: those two held the two extra pipes Playwright hands
 * Electron (stdio 3 and 4), whose 'close' its app.close() waits for, and update-agent.spec.ts and
 * create-agent-provider.spec.ts hung there until their 300 s and 240 s. macOS starts children with
 * POSIX_SPAWN_CLOEXEC_DEFAULT: the same orphans run there, and hold nothing of Tars's.
 *
 * How it fails, written before the code (11/12):
 * 1. A `codex login status` running when the quit begins outlives Tars, and what it started too: it writes after the
 *    quit, and holds what it inherited from Tars.
 * 2. The same for `codex --help`.
 * 3. One the quit ended is read as an answer: a codex the quit ended is no answer (undefined), never signed in or
 *    out, and no flags are kept for it.
 * 4. One asked for once the quit has begun is started.
 * 5. The login shell (`<shell> -ilc`) running when the quit begins outlives Tars; one asked for during the quit is
 *    started.
 * 6. Over-correction: a codex that answers in time is no longer read (0 signed in, 1 with "Not logged in" not signed
 *    in, its flags from its --help), or one that hangs is no longer cut at its time. Its other cases are
 *    codex-sign-in.test.ts's and codex-cli.test.ts's, which run unchanged.
 * 7. A codex command in providers/codex-cli.ts goes around the probe the quit ends, through execCli or execFile.
 */

const PROVIDERS = path.join(__dirname, '../../../electron/providers');
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function fresh() {
  const { vi } = await import('vitest');
  vi.resetModules();
  const quit = await import('../../../electron/core/quit-state');
  const probe = await import('../../../electron/core/version-probe');
  const codex = await import('../../../electron/providers/codex-cli');
  return { quit, probe, codex };
}

/**
 * A codex (or a shell) that marks its start, starts a child, and whose child and itself write a second later; with
 * `answer`, it answers at once and exits instead. Node, behind npm's .cmd shim on Windows. Marks are read by `mark`.
 */
function standIn(answer?: { stdout: string; code: number }): { bin: string; dir: string; mark: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-codex-quit-')));
  const script = answer
    ? [
      "require('fs').writeFileSync(__filename + '.ran', process.argv.slice(2).join(' '));",
      `process.stdout.write(${JSON.stringify(answer.stdout)});`,
      `process.exitCode = ${answer.code};`,
      '',
    ].join('\n')
    : [
      "const { spawn } = require('child_process'); const fs = require('fs');",
      "fs.writeFileSync(__filename + '.ran', process.argv.slice(2).join(' '));",
      "spawn(process.execPath, ['-e', 'setTimeout(() => require(\"fs\").writeFileSync(process.argv[1], \"\"), 1000)', __filename + '.child'], { stdio: 'ignore' });",
      "fs.writeFileSync(__filename + '.started', '');",
      "setTimeout(() => { fs.writeFileSync(__filename + '.self', ''); console.log('Logged in using ChatGPT'); }, 1000);",
      '',
    ].join('\n');
  if (process.platform === 'win32') {
    const mark = path.join(dir, 'codex.js');
    fs.writeFileSync(mark, script);
    const bin = path.join(dir, 'codex.cmd');
    fs.writeFileSync(bin, CMD_SHIM_NODE('codex.js'));
    return { bin, dir, mark };
  }
  const bin = path.join(dir, 'codex');
  fs.writeFileSync(bin, `#!${process.execPath}\n${script}`, { mode: 0o755 });
  return { bin, dir, mark: bin };
}

async function untilStarted(mark: string): Promise<void> {
  for (const until = Date.now() + 10_000; !fs.existsSync(`${mark}.started`) && Date.now() < until;) await settle(50);
  expect(fs.existsSync(`${mark}.started`), 'the stand-in never started').toBe(true);
}

/** Nothing the stand-in or its child writes a second after the quit ended them. */
async function nothingWritesAfter(mark: string): Promise<void> {
  await settle(2500);
  expect(fs.existsSync(`${mark}.self`), 'the codex command wrote after the quit').toBe(false);
  expect(fs.existsSync(`${mark}.child`), 'what the codex command started wrote after the quit').toBe(false);
}

const SHELL_REASON = 'Windows runs no rc file: loginShellCodexHome starts no shell there (codex-sign-in.test.ts)';

describe('what Tars asks codex at a launch, at the quit', () => {
  it('1, 3. a `codex login status` running when the quit begins ends with what it started, and is no answer', async () => {
    const { probe, codex } = await fresh();
    const { bin, dir, mark } = standIn();
    try {
      const answer = codex.codexSignedIn(bin, dir);
      await untilStarted(mark);
      expect(fs.readFileSync(`${mark}.ran`, 'utf8')).toBe('login status');
      probe.endVersionProbes();
      expect(await answer).toBeUndefined();
      await nothingWritesAfter(mark);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('2, 3. a `codex --help` running when the quit begins ends with what it started, and no flags are kept', async () => {
    const { probe, codex } = await fresh();
    const { bin, dir, mark } = standIn();
    try {
      const flags = codex.readCodexFlags(bin);
      await untilStarted(mark);
      expect(fs.readFileSync(`${mark}.ran`, 'utf8')).toBe('--help');
      probe.endVersionProbes();
      expect(await flags).toBeUndefined();
      await nothingWritesAfter(mark);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('4. neither is started once the quit has begun', async () => {
    const { quit, codex } = await fresh();
    const { bin, dir, mark } = standIn({ stdout: 'Logged in using ChatGPT\n', code: 0 });
    try {
      quit.beginQuit();
      expect(await codex.codexSignedIn(bin, dir)).toBeUndefined();
      expect(await codex.readCodexFlags(bin)).toBeUndefined();
      await settle(300);
      expect(fs.existsSync(`${mark}.ran`), 'a codex command was started during the quit').toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(skipOnWindows(SHELL_REASON))('5. the login shell running when the quit begins ends with what it started', async () => {
    const { probe, codex } = await fresh();
    const { bin, dir, mark } = standIn();
    try {
      const home = codex.loginShellCodexHome(bin, 'linux');
      await untilStarted(mark);
      probe.endVersionProbes();
      expect(await home).toBeUndefined();
      await nothingWritesAfter(mark);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it.skipIf(skipOnWindows(SHELL_REASON))('5. the login shell is not started once the quit has begun', async () => {
    const { quit, codex } = await fresh();
    const { bin, dir, mark } = standIn({ stdout: '\n__TARS_CODEX_HOME__=/somewhere\n', code: 0 });
    try {
      quit.beginQuit();
      expect(await codex.loginShellCodexHome(bin, 'linux')).toBeUndefined();
      await settle(300);
      expect(fs.existsSync(`${mark}.ran`), 'the login shell was started during the quit').toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('6. a codex that answers in time is still read: signed in, not signed in, its flags', async () => {
    const { codex } = await fresh();
    const yes = standIn({ stdout: 'Logged in using ChatGPT (someone@example.com)\n', code: 0 });
    const no = standIn({ stdout: 'Not logged in\n', code: 1 });
    const help = standIn({ stdout: 'Usage: codex [OPTIONS]\n\nOptions:\n      --dangerously-bypass-approvals-and-sandbox\n  -m, --model <MODEL>\n', code: 0 });
    try {
      expect(await codex.codexSignedIn(yes.bin, yes.dir)).toBe(true);
      expect(await codex.codexSignedIn(no.bin, no.dir)).toBe(false);
      const flags = await codex.readCodexFlags(help.bin);
      expect(flags?.has('--model')).toBe(true);
    } finally {
      for (const s of [yes, no, help]) fs.rmSync(s.dir, { recursive: true, force: true });
    }
  });
});

describe('in the source', () => {
  it('7. no codex command in providers/codex-cli.ts goes around the probe the quit ends', () => {
    const file = path.join(PROVIDERS, 'codex-cli.ts');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf-8'), ts.ScriptTarget.ES2022, true);
    const around: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && /^(execCli|execCliSync|execFile|execFileSync|exec|execSync)$/.test(node.expression.getText(source))) {
        around.push(`${node.expression.getText(source)} at line ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(around).toEqual([]);
  });
});
