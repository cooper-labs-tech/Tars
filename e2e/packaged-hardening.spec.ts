import { test, expect } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { recordValues } from './fixture.mjs';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const asar = require('@electron/asar') as { getRawHeader(a: string): { headerSize: number }; statFile(a: string, f: string): { offset: string; size: number } };

/**
 * A packaged Tars runs only its own code (the Audit's H5 on #591): each way in, tried on a packaged build.
 *
 * Run on a build, never on the development app: TARS_PACKAGED_APP names the .app (macOS; `npm run electron:pack` makes
 * release/mac-arm64/Tars Sandbox.app). Without it the spec skips, saying so. Playwright cannot drive such a build (it
 * attaches through --inspect and the remote debugging port, which the build refuses), so each case starts the binary
 * itself, on a throwaway HOME and userData, and watches from outside: Tars's API port answering /api/health means it
 * started; a debugging port answering means a door opened.
 *
 * How it can fail, written before the code:
 * K1. As built, it does not start (the manifest does not match what was packed, out/ is not served from the archive).
 * K2. `--inspect=<port>` opens an inspector on the main process, even for a moment.
 * K3. `NODE_OPTIONS=--require <file>` loads that file.
 * K4. A byte changed in a file of app.asar that Tars reads at start (electron/dist/main.js), and it starts.
 * K5. `--remote-debugging-port=<port>` answers, even for a moment, or the build starts.
 * K6. A byte changed in an unpacked hook, and it starts; or it quits without naming the file.
 * K7. An MCP bundle no longer runs on ELECTRON_RUN_AS_NODE (RunAsNode must stay on).
 * K8. The manifest beside the archive changed, and it starts (macOS: Info.plist names another hash).
 * And from the Audit's NO-MERGE on #864 at 0cb65501c6:
 * K9 (M1). A native module re-signed after packing, as the Developer ID signing does to every Mach-O, and it refuses to
 *     start: the signed build would never start.
 * K1 (M2). A packaged build keeps a compiled-code cache in userData (Node's compile-cache, Chromium's Code Cache for
 *     app://), which any process of the account could plant code in for the next start.
 * K3 (S1). An option NODE_OPTIONS carries that a packaged Electron honours when the fuse lets it read the variable
 *     takes effect. A packaged Electron honours only a few (measured on 2.0.6: --require and --title change nothing),
 *     among them --max-http-header-size: at 200 bytes, Tars's API would answer a request with a 1 KB header 431.
 * N1. What the start check costs is not said (the guard logs its count and time; values.json keeps it).
 * Red on the build of #591's head 9f67b84e7e (no fuses, no guard). The artefact: values.json (each case's ports,
 * exit, stderr lines).
 */

const APP = process.env.TARS_PACKAGED_APP ?? '';
test.skip(!APP || process.platform !== 'darwin', 'TARS_PACKAGED_APP names no packaged macOS build: run `npm run electron:pack` and point it at release/mac-arm64/<name>.app');

const binaryOf = (app: string) => path.join(app, 'Contents', 'MacOS', path.basename(app, '.app'));
const resourcesOf = (app: string) => path.join(app, 'Contents', 'Resources');
const values: Record<string, unknown> = { app: APP };
const keep = (k: string, v: unknown) => { values[k] = v; recordValues(values); };

function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });
}

function answers(port: number, pathName: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathName, timeout: 400 }, (res) => { res.resume(); resolve((res.statusCode ?? 0) > 0); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

interface Run { child: ChildProcess; stderr: () => string; stdout: () => string; exited: () => number | null | 'running' }

function start(app: string, args: string[], env: Record<string, string> = {}): Run & { home: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-packaged-'));
  let err = '';
  let out = '';
  let code: number | null | 'running' = 'running';
  const child = spawn(binaryOf(app), [`--user-data-dir=${path.join(home, 'userData')}`, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: home, CFFIXED_USER_HOME: home, TMPDIR: os.tmpdir(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d) => { out += String(d); });
  child.stderr?.on('data', (d) => { err += String(d); });
  child.on('exit', (c) => { code = c; });
  return { child, home, stderr: () => err, stdout: () => out, exited: () => code };
}

async function stop(run: Run & { home: string }) {
  if (run.exited() === 'running' && run.child.pid) {
    run.child.kill('SIGTERM');
    for (let i = 0; i < 50 && run.exited() === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
    if (run.exited() === 'running') run.child.kill('SIGKILL');
  }
  fs.rmSync(run.home, { recursive: true, force: true });
}

/** Polls a port every 50 ms for `ms`: whether it ever answered. */
async function everAnswered(port: number, pathName: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await answers(port, pathName)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function startsWithApi(app: string, args: string[], env: Record<string, string> = {}, ms = 60_000) {
  const port = await freePort();
  const run = start(app, args, { DOROTHY_API_PORT: String(port), ...env });
  const started = await everAnswered(port, '/api/health', ms);
  return { run, started, port };
}

/** A copy of the app, cloned (APFS), to change one byte of. */
function copyOf(app: string): { app: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-packaged-copy-'));
  const to = path.join(dir, path.basename(app));
  spawnSync('cp', ['-c', '-R', app, to]);
  return { app: to, dir };
}

function flipByte(file: string, at: number) {
  const fd = fs.openSync(file, 'r+');
  const b = Buffer.alloc(1);
  fs.readSync(fd, b, 0, 1, at);
  b[0] ^= 0x01;
  fs.writeSync(fd, b, 0, 1, at);
  fs.closeSync(fd);
}

test('K1. as built, it starts and serves its window from the archive', async () => {
  test.setTimeout(120_000);
  const { run, started } = await startsWithApi(APP, []);
  // The window's code, served on app:// from inside the archive (main.ts logs where it serves from).
  const basePath = /Registering app:\/\/ protocol with basePath: (.*)/.exec(run.stdout())?.[1] ?? null;
  await new Promise((r) => setTimeout(r, 6_000));
  const userData = path.join(run.home, 'userData');
  const caches = {
    compileCache: fs.existsSync(path.join(userData, 'compile-cache')),
    codeCacheJs: fs.existsSync(path.join(userData, 'Code Cache', 'js')) ? fs.readdirSync(path.join(userData, 'Code Cache', 'js')).filter((f) => f !== 'index' && f !== 'index-dir').length : 0,
  };
  const guard = /\[packaged-guard\] checked (\d+) files in (\d+) ms/.exec(run.stdout());
  keep('K1', { started, basePath, caches, guard: guard ? { files: Number(guard[1]), ms: Number(guard[2]) } : null, exit: run.exited(), stderr: run.stderr().split('\n').filter((l) => /packaged-guard|FATAL|Error/.test(l)).slice(0, 10) });
  await stop(run);
  expect(started).toBe(true);
  expect(basePath).toMatch(/app\.asar[\\/]out$/);
  expect(caches).toEqual({ compileCache: false, codeCacheJs: 0 });
  expect(guard, 'the guard says what it checked and how long it took').not.toBeNull();
});

test('K2. --inspect opens no inspector', async () => {
  test.setTimeout(120_000);
  const inspect = await freePort();
  const { run, started } = await startsWithApi(APP, [`--inspect=${inspect}`], {}, 8_000);
  const opened = await everAnswered(inspect, '/json/version', 2_000);
  keep('K2', { inspect, opened, started, stderr: run.stderr().split('\n').filter((l) => /packaged-guard|Debugger/.test(l)).slice(0, 5) });
  await stop(run);
  expect(opened).toBe(false);
  expect(started).toBe(false);
});

test('K3. NODE_OPTIONS is ignored: an option a packaged Electron honours takes no effect', async () => {
  test.setTimeout(120_000);
  const { run, started, port } = await startsWithApi(APP, [], { NODE_OPTIONS: '--max-http-header-size=200' });
  // A request whose headers pass 200 bytes: 431 if the option took effect, 200 if the variable was ignored.
  const status = await new Promise<number>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { 'X-Pad': 'a'.repeat(1_000) }, timeout: 3_000 }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', () => resolve(-1));
    req.on('timeout', () => { req.destroy(); resolve(-2); });
  });
  keep('K3', { started, status });
  await stop(run);
  expect(started).toBe(true);
  expect(status).toBe(200);
});

test('K4. a byte changed in app.asar stops the start', async () => {
  test.setTimeout(120_000);
  const copy = copyOf(APP);
  const archive = path.join(resourcesOf(copy.app), 'app.asar');
  // The last byte of main.js, read at every start: the archive's layout is 8 bytes, its header, then the files.
  const main = asar.statFile(archive, 'electron/dist/main.js');
  flipByte(archive, 8 + asar.getRawHeader(archive).headerSize + Number(main.offset) + main.size - 1);
  const { run, started } = await startsWithApi(copy.app, [], {}, 15_000);
  keep('K4', { started, exit: run.exited(), stderr: run.stderr().split('\n').filter((l) => /integrity|FATAL|asar/i.test(l)).slice(0, 5) });
  await stop(run);
  fs.rmSync(copy.dir, { recursive: true, force: true });
  expect(started).toBe(false);
});

test('K5. --remote-debugging-port never answers, and the build quits', async () => {
  test.setTimeout(120_000);
  const debugPort = await freePort();
  const { run, started } = await startsWithApi(APP, [`--remote-debugging-port=${debugPort}`], {}, 8_000);
  const opened = await everAnswered(debugPort, '/json/version', 1_000);
  keep('K5', { debugPort, opened, started, exit: run.exited(), stderr: run.stderr().split('\n').filter((l) => /packaged-guard|DevTools listening/.test(l)).slice(0, 5) });
  await stop(run);
  expect(opened).toBe(false);
  expect(started).toBe(false);
  expect(run.stderr()).toMatch(/packaged-guard.*--remote-debugging-port/);
});

test('K6. a byte changed in an unpacked hook stops the start, naming the file', async () => {
  test.setTimeout(120_000);
  const copy = copyOf(APP);
  const hooks = path.join(resourcesOf(copy.app), 'app.asar.unpacked', 'hooks');
  const hook = fs.readdirSync(hooks).find((f) => f.endsWith('.sh'))!;
  flipByte(path.join(hooks, hook), 0);
  const { run, started } = await startsWithApi(copy.app, [], {}, 15_000);
  keep('K6', { hook, started, stderr: run.stderr().split('\n').filter((l) => /packaged-guard|changed:/.test(l)).slice(0, 5) });
  await stop(run);
  fs.rmSync(copy.dir, { recursive: true, force: true });
  expect(started).toBe(false);
  expect(run.stderr()).toContain(`changed: app.asar.unpacked/hooks/${hook}`);
});

test('K7. an MCP bundle still runs on ELECTRON_RUN_AS_NODE', async () => {
  test.setTimeout(60_000);
  const bundle = path.join(resourcesOf(APP), 'mcp-orchestrator', 'dist', 'bundle.js');
  const child = spawn(binaryOf(APP), [bundle], { env: { PATH: process.env.PATH ?? '', ELECTRON_RUN_AS_NODE: '1', HOME: os.tmpdir() }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'k7', version: '1' } } })}\n`);
  const end = Date.now() + 20_000;
  while (Date.now() < end && !out.includes('"id":1')) await new Promise((r) => setTimeout(r, 100));
  child.kill('SIGKILL');
  keep('K7', { answered: out.includes('"id":1'), head: out.slice(0, 200) });
  expect(out).toContain('"id":1');
  expect(out).toContain('serverInfo');
});

test('K8. a changed manifest is refused: Info.plist names another hash', async () => {
  test.setTimeout(120_000);
  const copy = copyOf(APP);
  const manifest = path.join(resourcesOf(copy.app), 'unpacked-manifest.json');
  const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const first = Object.keys(m.files)[0];
  m.files[first] = '0'.repeat(64);
  fs.writeFileSync(manifest, `${JSON.stringify(m, null, 2)}\n`);
  const { run, started } = await startsWithApi(copy.app, [], {}, 15_000);
  keep('K8', { started, stderr: run.stderr().split('\n').filter((l) => /packaged-guard|manifest/.test(l)).slice(0, 5) });
  await stop(run);
  fs.rmSync(copy.dir, { recursive: true, force: true });
  expect(started).toBe(false);
  expect(run.stderr()).toMatch(/not the one this build was signed with/);
});

test('K9. a native module re-signed after packing still starts', async () => {
  test.setTimeout(120_000);
  const copy = copyOf(APP);
  const pty = path.join(resourcesOf(copy.app), 'app.asar.unpacked', 'node_modules', 'node-pty', 'build', 'Release', 'pty.node');
  const before = fs.readFileSync(pty);
  // What the Developer ID signing does to every Mach-O of the bundle, here with an ad hoc identity.
  const signed = spawnSync('codesign', ['--force', '--sign', '-', pty], { encoding: 'utf8' });
  const changed = !before.equals(fs.readFileSync(pty));
  const { run, started } = await startsWithApi(copy.app, [], {}, 60_000);
  keep('K9', { signed: signed.status, changed, started, stderr: run.stderr().split('\n').filter((l) => /packaged-guard|changed:/.test(l)).slice(0, 5) });
  await stop(run);
  fs.rmSync(copy.dir, { recursive: true, force: true });
  expect(changed, 're-signing rewrote the file').toBe(true);
  expect(started).toBe(true);
});
