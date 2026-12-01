#!/usr/bin/env node
/**
 * Reads a packaged Tars's Electron fuses from its binary and probes what they should stop, then does the same on the
 * stock Electron of node_modules as the witness that each probe can fail.
 *
 *   node scripts/check-release-fuses.mjs <path to Tars.app, or to its executable> [--json out.json]
 *
 * For each binary:
 * - the fuse wire, as @electron/fuses reads it;
 * - run as Node (ELECTRON_RUN_AS_NODE=1): does a one-line script run? (Tars needs it: its MCP servers);
 * - NODE_OPTIONS=--require <script>: does that script run inside it? (it must not);
 * - --inspect on a free loopback port: does a debugger port open? (it must not).
 * Library validation is not probed here: a test build is not signed, so it is not enforced. It is the owner's check on
 * his signed build (the PR says how).
 *
 * Exit 0 when the packaged app passes every check, 1 otherwise. Nothing is written but the probes' own temp files.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');

const [target, flag, jsonOut] = process.argv.slice(2);
if (!target) { console.error('usage: check-release-fuses.mjs <Tars.app or executable> [--json out.json]'); process.exit(2); }

/** The executable inside an .app, or the path as given. */
function executableOf(p) {
  if (!p.endsWith('.app')) return p;
  const dir = path.join(p, 'Contents', 'MacOS');
  const name = fs.readdirSync(dir).find(f => !f.startsWith('.'));
  return path.join(dir, name);
}

async function freePort() {
  return new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

function listening(port) {
  return new Promise(resolve => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
}

/** A clean environment: nothing of the caller's reaches the probe but what each probe sets. */
const baseEnv = { PATH: '/usr/bin:/bin', HOME: os.tmpdir(), TMPDIR: os.tmpdir() };

async function probe(exe) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-probe-'));
  const marker = path.join(dir, 'required-ran');
  const script = path.join(dir, 'require.cjs');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran');`);
  const out = {};
  try {
    out.runAsNode = execFileSync(exe, ['-e', 'process.stdout.write("ran")'], { env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20_000 }).toString() === 'ran';
  } catch { out.runAsNode = false; }
  try {
    execFileSync(exe, ['-e', '0'], { env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: `--require=${script}` }, timeout: 20_000 });
  } catch { /* a refusal is fine: what matters is whether the script ran */ }
  out.nodeOptionsRan = fs.existsSync(marker);
  const port = await freePort();
  const child = spawn(exe, [`--inspect=127.0.0.1:${port}`, '-e', 'setTimeout(() => {}, 3000)'], { env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 1500));
  out.inspectPortOpened = await listening(port);
  if (child.exitCode === null) child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

async function fusesOf(p) {
  try {
    const wire = await getCurrentFuseWire(p);
    const named = {};
    for (const [k, v] of Object.entries(FuseV1Options)) if (typeof v === 'number') named[k] = wire[v] === 49 || wire[v] === '1' ? 'on' : wire[v] === 48 || wire[v] === '0' ? 'off' : String(wire[v]);
    return named;
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const tarsExe = executableOf(target);
const stockExe = require('electron');
const result = {
  tars: { path: target, fuses: await fusesOf(target), probes: await probe(tarsExe) },
  stockElectron: { path: stockExe, fuses: await fusesOf(stockExe), probes: await probe(stockExe) },
};
const want = { RunAsNode: 'on', EnableNodeOptionsEnvironmentVariable: 'off', EnableNodeCliInspectArguments: 'off', EnableEmbeddedAsarIntegrityValidation: 'on', OnlyLoadAppFromAsar: 'on' };
const failures = [];
for (const [k, v] of Object.entries(want)) if (result.tars.fuses[k] !== v) failures.push(`fuse ${k} is ${result.tars.fuses[k]}, want ${v}`);
if (!result.tars.probes.runAsNode) failures.push('Tars no longer runs as Node: its MCP servers would not start');
if (result.tars.probes.nodeOptionsRan) failures.push('NODE_OPTIONS --require ran a script inside Tars');
if (result.tars.probes.inspectPortOpened) failures.push('--inspect opened a debugger port on Tars');
// The witness: on stock Electron each probe must see what it looks for, or the probe proves nothing.
const witness = result.stockElectron.probes;
if (!witness.nodeOptionsRan || !witness.inspectPortOpened || !witness.runAsNode) failures.push(`the witness did not bite: ${JSON.stringify(witness)}`);
result.failures = failures;
console.log(JSON.stringify(result, null, 2));
if (flag === '--json' && jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2));
process.exit(failures.length ? 1 : 0);
