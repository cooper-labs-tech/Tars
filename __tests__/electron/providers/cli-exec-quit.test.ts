import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CMD_SHIM_NODE } from '../services/cli-updater-windows-fakes';

/**
 * What Tars asks a CLI through execCli ends with the quit (BAC-670, the class).
 *
 * execCli (providers/cli-exec.ts) is how Tars asks `gws auth status` (Settings > Google Workspace), `claude mcp list`
 * (the orchestrator's status) and `claude mcp add` / `remove` (its setup): a bare execFile with a timeout the quit knew
 * nothing of, as `codex login status` was, whose orphans held the pipes Playwright hands Electron on Linux
 * (codex-probes-quit.test.ts).
 *
 * How it fails, written before the code (11/12):
 * 1. A CLI asked through execCli and running when the quit begins outlives Tars, and what it started too.
 * 2. One asked for once the quit has begun is started.
 * 3. Over-correction: a CLI that answers is no longer read (its output; a failing exit still rejects).
 * The stand-in is a CLI found by name as the real ones are: a node script, behind npm's .cmd shim on Windows.
 */

const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function fresh() {
  const { vi } = await import('vitest');
  vi.resetModules();
  const quit = await import('../../../electron/core/quit-state');
  const probe = await import('../../../electron/core/version-probe');
  const cli = await import('../../../electron/providers/cli-exec');
  return { quit, probe, cli };
}

function standIn(answer?: string): { bin: string; dir: string; mark: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-cli-exec-quit-')));
  const script = answer !== undefined
    ? [
      "require('fs').writeFileSync(__filename + '.ran', process.argv.slice(2).join(' '));",
      `process.stdout.write(${JSON.stringify(answer)});`,
      "if (process.argv.includes('fail')) process.exitCode = 2;",
      '',
    ].join('\n')
    : [
      "const { spawn } = require('child_process'); const fs = require('fs');",
      "fs.writeFileSync(__filename + '.ran', process.argv.slice(2).join(' '));",
      "spawn(process.execPath, ['-e', 'setTimeout(() => require(\"fs\").writeFileSync(process.argv[1], \"\"), 1000)', __filename + '.child'], { stdio: 'ignore' });",
      "fs.writeFileSync(__filename + '.started', '');",
      "setTimeout(() => { fs.writeFileSync(__filename + '.self', ''); console.log('{}'); }, 1000);",
      '',
    ].join('\n');
  if (process.platform === 'win32') {
    const mark = path.join(dir, 'cli.js');
    fs.writeFileSync(mark, script);
    const bin = path.join(dir, 'cli.cmd');
    fs.writeFileSync(bin, CMD_SHIM_NODE('cli.js'));
    return { bin, dir, mark };
  }
  const bin = path.join(dir, 'cli');
  fs.writeFileSync(bin, `#!${process.execPath}\n${script}`, { mode: 0o755 });
  return { bin, dir, mark: bin };
}

const ASKED: Array<[string, string[]]> = [
  ['gws auth status', ['auth', 'status', '--json']],
  ['claude mcp list', ['mcp', 'list']],
  ['claude mcp add', ['mcp', 'add', '-s', 'user', 'claude-mgr-orchestrator', 'node', 'bundle.js']],
];

describe('a CLI asked through execCli, at the quit', () => {
  for (const [what, args] of ASKED) {
    it(`1. a \`${what}\` running when the quit begins ends with what it started, and is no answer`, async () => {
      const { probe, cli } = await fresh();
      const { bin, dir, mark } = standIn();
      try {
        const answer = cli.execCli(bin, args, { encoding: 'utf-8', timeout: 30_000 });
        for (const until = Date.now() + 10_000; !fs.existsSync(`${mark}.started`) && Date.now() < until;) await settle(50);
        expect(fs.readFileSync(`${mark}.ran`, 'utf8')).toBe(args.join(' '));
        probe.endVersionProbes();
        await expect(answer, `a ${what} the quit ended was read as an answer`).rejects.toBeTruthy();
        await settle(2500);
        expect(fs.existsSync(`${mark}.self`), `the ${what} wrote after the quit`).toBe(false);
        expect(fs.existsSync(`${mark}.child`), `what the ${what} started wrote after the quit`).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }, 20_000);
  }

  it('2. none is started once the quit has begun', async () => {
    const { quit, cli } = await fresh();
    const { bin, dir, mark } = standIn('{}');
    try {
      quit.beginQuit();
      await expect(cli.execCli(bin, ['auth', 'status', '--json'], { encoding: 'utf-8', timeout: 10_000 })).rejects.toThrow(/quitting/);
      await settle(500);
      expect(fs.existsSync(`${mark}.ran`), 'a CLI was started during the quit').toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('3. a CLI that answers is read, and a failing one still rejects (over-correction)', async () => {
    const { cli } = await fresh();
    const { bin, dir } = standIn('claude-mgr-orchestrator: node bundle.js');
    try {
      await expect(cli.execCli(bin, ['mcp', 'list'], { encoding: 'utf-8', timeout: 10_000 })).resolves.toMatchObject({ stdout: 'claude-mgr-orchestrator: node bundle.js' });
      await expect(cli.execCli(bin, ['mcp', 'list', 'fail'], { encoding: 'utf-8', timeout: 10_000 })).rejects.toMatchObject({ code: 2 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
