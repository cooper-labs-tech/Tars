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
 * - --inspect on a free loopback port, run as Node: said, not failed (the inspect fuse covers the main process only);
 * - SIGUSR1 on a Tars run as Node as Tars runs its MCP servers (--disable-sigusr1): does an inspector open? (it must not).
 * - started as an app with --inspect: does the main process's inspector port open? (it must not: the inspect fuse);
 * - started as an app with Chromium's --remote-debugging-port (no fuse covers it): does /json/version answer? (it must
 *   not: a packaged Tars quits on that switch, core/debugging-guard.ts). The Tars run uses a throwaway HOME, profile
 *   and API port.
 * And for the packaged app, the packages that carry a native binary, in its asar and beside it: better-sqlite3 and
 * node-pty, and nothing else.
 * Library validation is not probed here: a test build is not signed, so it is not enforced. It is the owner's check on
 * his signed build (the PR says how).
 *
 * Exit 0 when the packaged app passes every check, 1 otherwise. Nothing is written but the probes' own temp files.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
  // Run as Node, --inspect is Node's own flag: the inspect fuse covers Electron's main process only. Said, not failed:
  // a process an agent starts itself can run any script anyway.
  const port = await freePort();
  const child = spawn(exe, [`--inspect=127.0.0.1:${port}`, '-e', 'setTimeout(() => {}, 3000)'], { env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 1500));
  try {
    out.runAsNodeInspectOpened = await listening(port);
  } finally {
    await stopApp(child);
  }
  // What matters is a process Tars starts: its MCP servers run with --disable-sigusr1, so a signal from another
  // process of the user opens no inspector on them.
  out.sigusr1InspectorAsTarsRunsIt = await sigusr1Opens(exe, ['--disable-sigusr1']);
  out.sigusr1InspectorWithoutFlag = await sigusr1Opens(exe, []);
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

/**
 * Stops a probe's app, which it started, by its own pid: TERM, then KILL if it has not ended in 5 s (an app still
 * starting can leave TERM unanswered: two probes' apps once outlived the check by two hours). Resolves once it has ended.
 */
async function stopApp(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = new Promise(resolve => setTimeout(() => resolve('late'), 5000));
  if (await Promise.race([ended, timer]) === 'late') {
    child.kill('SIGKILL');
    await ended;
  }
}

/**
 * Starts `exe` as an app (not as Node) with Chromium's --remote-debugging-port on a free loopback port, on a throwaway
 * HOME, profile and API port, and says whether /json/version ever answered within 8 s, and how the process ended.
 * `appArgs` names the app for stock Electron (an empty main script); a packaged Tars runs its own.
 */
async function remoteDebuggingAnswers(exe, appArgs) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-rdp-'));
  const port = await freePort();
  const apiPort = await freePort();
  const child = spawn(exe, [...appArgs, `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'profile')}`], {
    env: { ...baseEnv, HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: String(apiPort), DOROTHY_E2E: '1' },
    stdio: 'ignore',
  });
  let answered = false;
  let exit = 'running';
  try {
    const until = Date.now() + 8000;
    while (Date.now() < until && !answered) {
      answered = await new Promise(resolve => {
        const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1000 }, res => {
          let got = '';
          res.on('data', d => { got += d; });
          res.on('end', () => resolve(/"Browser"/.test(got)));
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
      });
      if (!answered) await new Promise(r => setTimeout(r, 200));
    }
    exit = child.exitCode ?? child.signalCode ?? 'running';
  } finally {
    await stopApp(child);
    fs.rmSync(home, { recursive: true, force: true });
  }
  return { answered, exit };
}

/**
 * Starts `exe` as an app (the main process, not run as Node) with `--inspect` on a free loopback port, on a throwaway
 * HOME, profile and API port, and says whether that port ever listened within 8 s. The inspect fuse is what must keep
 * it shut on a release; the fuse's byte alone is not the proof.
 */
async function mainInspectorOpens(exe, appArgs) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-inspect-'));
  const port = await freePort();
  const apiPort = await freePort();
  const child = spawn(exe, [...appArgs, `--inspect=127.0.0.1:${port}`, `--user-data-dir=${path.join(home, 'profile')}`], {
    env: { ...baseEnv, HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: String(apiPort), DOROTHY_E2E: '1' },
    stdio: 'ignore',
  });
  let opened = false;
  try {
    const until = Date.now() + 8000;
    while (Date.now() < until && !opened) {
      opened = await listening(port);
      if (!opened) await new Promise(r => setTimeout(r, 200));
    }
  } finally {
    await stopApp(child);
    fs.rmSync(home, { recursive: true, force: true });
  }
  return opened;
}

/** Starts `exe` as Node with `flags`, sends it SIGUSR1 once it is up, and says whether an inspector opened. */
function sigusr1Opens(exe, flags) {
  return new Promise(resolve => {
    const child = spawn(exe, [...flags, '-e', 'process.stdout.write("ready"); setTimeout(() => {}, 5000)'], { env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += String(d); });
    child.stdout.on('data', () => {
      process.kill(child.pid, 'SIGUSR1');
      setTimeout(() => { const opened = /Debugger listening/.test(stderr); if (child.exitCode === null) child.kill(); resolve(opened); }, 1200);
    });
    child.on('error', () => resolve(null));
  });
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

/**
 * Every native binary the packaged app carries (.node, .dylib, .so, .dll), inside its asar and unpacked beside it, by
 * package. Only better-sqlite3 and node-pty may carry one: under library validation the release signs every binary of
 * the bundle with Tars's Team ID, so any other would load in a Tars run as Node.
 */
function nativeBinaries(app) {
  const resources = app.endsWith('.app') ? path.join(app, 'Contents', 'Resources') : path.join(path.dirname(app), 'resources');
  const native = /\.(node|dylib|so(\.\d+)*|dll)$/;
  const files = [];
  const asarFile = path.join(resources, 'app.asar');
  if (fs.existsSync(asarFile)) for (const f of require('@electron/asar').listPackage(asarFile)) if (native.test(f)) files.push(f.replace(/^[\\/]/, ''));
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, `${rel}${e.name}/`);
      else if (native.test(e.name)) files.push(`${rel}${e.name}`);
    }
  };
  const unpacked = path.join(resources, 'app.asar.unpacked');
  if (fs.existsSync(unpacked)) walk(unpacked, '');
  const packageOf = f => { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f.split(path.sep).join('/')); return m ? m[1] : f; };
  return [...new Set(files.map(packageOf))].sort();
}

const tarsExe = executableOf(target);
const stockExe = require('electron');
// Stock Electron's app for the remote-debugging witness: an empty main script, so it opens no window.
const emptyApp = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-empty-app-'));
fs.writeFileSync(path.join(emptyApp, 'package.json'), JSON.stringify({ name: 'fuse-witness', main: 'main.js' }));
fs.writeFileSync(path.join(emptyApp, 'main.js'), '');
const result = {
  tars: { path: target, fuses: await fusesOf(target), probes: { ...await probe(tarsExe), remoteDebugging: await remoteDebuggingAnswers(tarsExe, []), mainInspectorOpened: await mainInspectorOpens(tarsExe, []) }, nativePackages: nativeBinaries(target) },
  stockElectron: { path: stockExe, fuses: await fusesOf(stockExe), probes: { ...await probe(stockExe), remoteDebugging: await remoteDebuggingAnswers(stockExe, [emptyApp]), mainInspectorOpened: await mainInspectorOpens(stockExe, [emptyApp]) } },
};
fs.rmSync(emptyApp, { recursive: true, force: true });
const want = { RunAsNode: 'on', EnableNodeOptionsEnvironmentVariable: 'off', EnableNodeCliInspectArguments: 'off', EnableEmbeddedAsarIntegrityValidation: 'on', OnlyLoadAppFromAsar: 'on' };
const failures = [];
for (const [k, v] of Object.entries(want)) if (result.tars.fuses[k] !== v) failures.push(`fuse ${k} is ${result.tars.fuses[k]}, want ${v}`);
if (!result.tars.probes.runAsNode) failures.push('Tars no longer runs as Node: its MCP servers would not start');
const foreign = result.tars.nativePackages.filter(p => p !== 'better-sqlite3' && p !== 'node-pty');
if (foreign.length) failures.push(`native code Tars does not load ships: ${foreign.join(', ')}`);
if (!result.tars.nativePackages.includes('better-sqlite3') || !result.tars.nativePackages.includes('node-pty')) failures.push(`better-sqlite3 or node-pty is missing: ${result.tars.nativePackages.join(', ')}`);
if (result.tars.probes.nodeOptionsRan) failures.push('NODE_OPTIONS --require ran a script inside Tars');
if (result.tars.probes.sigusr1InspectorAsTarsRunsIt !== false) failures.push('SIGUSR1 opened an inspector on Tars run as Node as Tars runs its MCP servers');
// The witness: on stock Electron each probe must see what it looks for, or the probe proves nothing.
const witness = result.stockElectron.probes;
if (result.tars.probes.remoteDebugging.answered) failures.push('--remote-debugging-port served DevTools on Tars');
if (result.tars.probes.mainInspectorOpened) failures.push('--inspect opened an inspector on Tars\'s main process');
if (!witness.nodeOptionsRan || !witness.runAsNode || !witness.sigusr1InspectorWithoutFlag || !witness.remoteDebugging.answered || !witness.mainInspectorOpened) failures.push(`the witness did not bite: ${JSON.stringify(witness)}`);
result.failures = failures;
console.log(JSON.stringify(result, null, 2));
if (flag === '--json' && jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2));
process.exit(failures.length ? 1 : 0);
