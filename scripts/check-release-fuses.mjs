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
 * - started as an app, always with --use-mock-keychain so that no login keychain is reached, on a throwaway HOME,
 *   profile and API port:
 *   - with that switch alone: a release refuses it and quits (core/debugging-guard.ts); the fuse check's build runs;
 *   - with Chromium's --remote-debugging-port (no fuse covers it): does /json/version answer? (it must not);
 *   - on the fuse check's build only, with --inspect: does the main process's inspector port open (it must not: the
 *     inspect fuse), with the app still running at the end of the window? On a release, a running app could reach
 *     the login keychain, so that port is left to the owner's signed build, and said.
 * The build's mark is read from its asar (`tarsFuseCheck`, `tarsSandbox`, or none: a release); scripts/fuse-verdict.mjs
 * decides. And for the packaged app, the packages that carry native code, by its first bytes, in its resources:
 * better-sqlite3 and node-pty, and nothing else.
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
import { nativeBinaries, resourcesOf } from './native-binaries.mjs';
import { verdict } from './fuse-verdict.mjs';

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

/**
 * Given to every app the script starts (not to a Tars run as Node, which is no Chromium): on macOS, Chromium can reach
 * for the login keychain's "<product name> Safe Storage" at boot, and a check must never touch the keychain.
 */
const APP_SWITCHES = ['--use-mock-keychain'];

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
  const child = spawn(exe, [...appArgs, ...APP_SWITCHES, `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'profile')}`], {
    env: { ...baseEnv, HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: String(apiPort), DOROTHY_E2E: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const said = stderrOf(child);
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
  return { answered, exit, refused: refusedIn(said()) };
}

/** Everything a child writes on its standard error, read as it comes (the pipe drained, so the child never blocks). */
function stderrOf(child) {
  let text = '';
  child.stderr.on('data', d => { text += d; });
  return () => text;
}

/** The switch the guard named on its way out (core/debugging-guard.ts: "[tars] started with --<switch>: ..."), or null. */
function refusedIn(stderr) {
  return /\[tars\] started with --([a-z-]+):/.exec(stderr)?.[1] ?? null;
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
  const child = spawn(exe, [...appArgs, ...APP_SWITCHES, `--inspect=127.0.0.1:${port}`, `--user-data-dir=${path.join(home, 'profile')}`], {
    env: { ...baseEnv, HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: String(apiPort), DOROTHY_E2E: '1' },
    stdio: 'ignore',
  });
  let opened = false;
  let stillRunning = false;
  try {
    const until = Date.now() + 8000;
    while (Date.now() < until && !opened) {
      opened = await listening(port);
      if (!opened) await new Promise(r => setTimeout(r, 200));
    }
    // A shut port proves something only of an app still running at the end of the window (the Audit's I-6).
    stillRunning = child.exitCode === null && child.signalCode === null;
  } finally {
    await stopApp(child);
    fs.rmSync(home, { recursive: true, force: true });
  }
  return { opened, stillRunning };
}

/**
 * Starts `exe` as an app with --use-mock-keychain alone (APP_SWITCHES), and says how it ended within 8 s: a release
 * refuses that switch and quits with 1; the fuse check's build allows it and runs. Chromium takes the switch before
 * Tars's own code runs, so even the release's refusal reaches no login keychain.
 */
async function weakeningSwitch(exe, appArgs) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-weak-'));
  const apiPort = await freePort();
  const child = spawn(exe, [...appArgs, ...APP_SWITCHES, `--user-data-dir=${path.join(home, 'profile')}`], {
    env: { ...baseEnv, HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: String(apiPort), DOROTHY_E2E: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const said = stderrOf(child);
  let exit = 'running';
  try {
    const until = Date.now() + 8000;
    while (Date.now() < until && child.exitCode === null && child.signalCode === null) await new Promise(r => setTimeout(r, 200));
    exit = child.exitCode ?? child.signalCode ?? 'running';
  } finally {
    await stopApp(child);
    fs.rmSync(home, { recursive: true, force: true });
  }
  return { exit, stillRunning: exit === 'running', refused: refusedIn(said()) };
}

/** The build's mark, read from the package.json inside its asar: 'fuseCheck', 'sandbox', or 'none' (a release). */
function buildMarkOf(app) {
  try {
    const meta = JSON.parse(require('@electron/asar').extractFile(path.join(resourcesOf(app), 'app.asar'), 'package.json').toString());
    if (meta.tarsSandbox === true) return 'sandbox';
    if (meta.tarsFuseCheck === true) return 'fuseCheck';
    return 'none';
  } catch {
    return 'none';
  }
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

const tarsExe = executableOf(target);
const stockExe = require('electron');
// Stock Electron's app for the remote-debugging witness: an empty main script, so it opens no window.
const emptyApp = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse-empty-app-'));
fs.writeFileSync(path.join(emptyApp, 'package.json'), JSON.stringify({ name: 'fuse-witness', main: 'main.js' }));
fs.writeFileSync(path.join(emptyApp, 'main.js'), '');
const mark = buildMarkOf(target);
// Every app started here takes --use-mock-keychain. A release refuses it and quits, so on a release only the probes
// that need no running app are made, and the main process's --inspect port is left to the owner's signed build.
const tarsProbes = { ...await probe(tarsExe), weakening: await weakeningSwitch(tarsExe, []), remoteDebugging: await remoteDebuggingAnswers(tarsExe, []) };
tarsProbes.mainInspector = mark === 'fuseCheck' ? await mainInspectorOpens(tarsExe, []) : null;
const result = {
  mark,
  tars: { path: target, fuses: await fusesOf(target), probes: tarsProbes, nativePackages: nativeBinaries(target) },
  stockElectron: { path: stockExe, fuses: await fusesOf(stockExe), probes: { ...await probe(stockExe), weakening: await weakeningSwitch(stockExe, [emptyApp]), remoteDebugging: await remoteDebuggingAnswers(stockExe, [emptyApp]), mainInspector: await mainInspectorOpens(stockExe, [emptyApp]) } },
};
fs.rmSync(emptyApp, { recursive: true, force: true });
// The witness: on stock Electron each probe must see what it looks for, or the probe proves nothing.
Object.assign(result, verdict({ mark, tars: result.tars, witness: result.stockElectron.probes }));
const failures = result.failures;
console.log(JSON.stringify(result, null, 2));
if (flag === '--json' && jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2));
process.exit(failures.length ? 1 : 0);
