import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Every probe Tars runs on a CLI outside a terminal goes through execCli (providers/cli-exec.ts), which ends it with
 * what it started at its timeout and at the quit (cli-exec-probes.test.ts). Two were left around it: the Tasmania
 * status's `claude mcp list` (ipc-handlers.ts), a shell line on macOS and Linux and a bare execFile on Windows, and
 * Tailscale's `status --json` and `serve status` (hermes-handlers.ts), a bare execFile. Each had a timeout that signals
 * the CLI alone with SIGTERM, which a hung CLI may ignore, and nothing ended it at the quit: it outlived Tars.
 *
 * How it fails, written before the code (2026-12-06):
 * 1. A probe of a CLI in electron/ is started around execCli: a shell line or a bare execFile, execFileAsync or spawn
 *    with a probe's arguments (`--help`, `login status`, `auth status`, `mcp list`, `status --json`, `serve status`).
 * 2. The scan proves nothing: it flags a probe that goes through execCli, or misses a shell line or a bare execFile.
 */

const ELECTRON = path.join(__dirname, '../../../electron');

/** A probe's arguments, in an argv or in a shell line. */
const PROBE_ARGS = /'--help'|'login',\s*'status'|'auth',\s*'status'|'mcp',\s*'list'|'status',\s*'--json'|'serve',\s*'status'|\bmcp list\b|\bauth status\b/;
/** A process started by something other than execCli. */
const AROUND = /\b(exec|execAsync|execSync|execFile|execFileAsync|execFileSync|spawn|spawnSync)\(/;

/** The lines of `text` that start a probe around execCli. */
function probesAround(text: string): number[] {
  const lines: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (AROUND.test(line) && PROBE_ARGS.test(line)) lines.push(i + 1);
  });
  return lines;
}

describe('the probes of a CLI in electron/', () => {
  it('1. go through execCli: no shell line and no bare execFile asks a CLI about itself', () => {
    const around: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'dist') walk(p); continue; }
        if (!e.name.endsWith('.ts')) continue;
        for (const line of probesAround(fs.readFileSync(p, 'utf-8'))) around.push(`${path.relative(ELECTRON, p)}:${line}`);
      }
    };
    walk(ELECTRON);
    expect(around).toEqual([]);
  });

  it('2. the scan flags a shell line and a bare execFile, and never a probe through execCli', () => {
    expect(probesAround("exec('claude mcp list', { timeout: 3000 }, done);")).toEqual([1]);
    expect(probesAround("execFile(claude.file, [...claude.prefixArgs, 'mcp', 'list'], { timeout: 3000 }, done);")).toEqual([1]);
    expect(probesAround("await execFileAsync(bin, ['status', '--json'], { timeout: 4000 });")).toEqual([1]);
    expect(probesAround("await execCli('claude', ['mcp', 'list'], { encoding: 'utf-8', timeout: 3000 });")).toEqual([]);
    expect(probesAround("await execCli(bin, ['serve', 'status'], { encoding: 'utf-8', timeout: 4000 });")).toEqual([]);
  });
});
