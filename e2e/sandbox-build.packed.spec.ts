import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process';
import { inheritable, recordValues, removeHome } from './fixture.mjs';
import { apiPort } from './ports.mjs';

/**
 * A test build never passes for the maintainer's Tars (the plan's point 13, 19/10). On 18/10 two Uncaught
 * Exception boxes from the QA's copy, a Tars like any other in the Dock, looked like his own Tars looping.
 * `npm run electron:pack` (the build scripts/sandbox.sh starts, never a release's) is "Tars Sandbox":
 *
 * 1. the bundle: named "Tars Sandbox", its own bundle id (macOS keeps its settings, its notifications and its
 *    Application Support folder apart from Tars's), and its own icon, build/sandbox-icon.icns, not Tars's;
 * 2. launched, it calls itself "Tars Sandbox": macOS registers the running process under that name (the Dock, the
 *    app switcher, a crash box: what the 18/10 boxes showed), and the name Electron gives the app, which its menu bar
 *    item's menu says ("Quit <name>"), is the archive's productName, read from that archive by the build itself;
 * 3. (the Audit's M1 on #477) started on the account's own home, as the Finder, the Dock or `open` start it, it
 *    refuses: it exits with 1, says why and how to start it, opens no window, and writes nothing in that home. The
 *    real home cannot be handed to a test, so the home the password database names is a stand-in here
 *    (DOROTHY_E2E_PASSWD_HOME, read under DOROTHY_E2E only), set to the temporary HOME it runs on.
 *
 * Every case starts the binary itself and watches it from outside. Playwright cannot attach to a packaged build since
 * #864: it attaches through --inspect and the remote debugging port, and the build refuses both and quits
 * (core/packaged-guard.ts, e2e/packaged-hardening.spec.ts). The archive is read by the build's own binary with
 * ELECTRON_RUN_AS_NODE, which a packaged Tars keeps (its MCP bundles run on it).
 *
 * Needs the packed app: TARS_PACKED_APP=<path to the .app> (npm run electron:pack writes
 * release/mac-arm64/Tars Sandbox.app). Skipped without it, as a live spec is. macOS only: electron:pack is --mac.
 * Red on a copy of Tars 2.0.6 as released (a Tars, not a test build): its name, id and icon, the name it runs under
 * and its archive's productName, and it starts on the account's own home.
 * The artefact: values.json (the bundle's Info.plist as read, the icon's digest, the names read from the running
 * build and its archive, the refusal's exit and words).
 */

const APP = process.env.TARS_PACKED_APP;
const sha = (file: string) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);
const plist = (app: string) => JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })) as Record<string, string>;
const binaryOf = (app: string, info: Record<string, string>) => path.join(app, 'Contents', 'MacOS', info.CFBundleExecutable);

test.skip(!APP || process.platform !== 'darwin', 'TARS_PACKED_APP names the app npm run electron:pack built (macOS)');

/** Whether the build's API answers /api/health within `ms`: it started. */
async function apiAnswers(port: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise<boolean>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: Number(port), path: '/api/health', timeout: 500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** The name macOS registered the running process under (LaunchServices' display name), or null. */
function registeredName(pid: number): string | null {
  const asn = spawnSync('lsappinfo', ['find', `pid=${pid}`], { encoding: 'utf8' }).stdout.trim();
  if (!asn) return null;
  const line = spawnSync('lsappinfo', ['info', '-only', 'name', asn], { encoding: 'utf8' }).stdout;
  return /"LSDisplayName"="([^"]*)"/.exec(line)?.[1] ?? null;
}

async function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((r) => setTimeout(r, 100));
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

test('a test build is Tars Sandbox: its name, its bundle id, its icon, and what it calls itself', async () => {
  test.setTimeout(120_000);
  const app = APP!;
  const info = plist(app);
  const iconName = info.CFBundleIconFile.endsWith('.icns') ? info.CFBundleIconFile : `${info.CFBundleIconFile}.icns`;
  const icon = sha(path.join(app, 'Contents', 'Resources', iconName));
  const values: Record<string, unknown> = {
    app, bundle: { CFBundleName: info.CFBundleName, CFBundleDisplayName: info.CFBundleDisplayName, CFBundleIdentifier: info.CFBundleIdentifier, CFBundleExecutable: info.CFBundleExecutable, CFBundleIconFile: info.CFBundleIconFile },
    icon, sandboxIcon: sha(path.resolve('build', 'sandbox-icon.icns')), tarsIcon: sha(path.resolve('public', 'icon.icns')),
  };
  recordValues(values);

  // 1. The bundle.
  expect.soft(info.CFBundleName).toBe('Tars Sandbox');
  expect.soft(info.CFBundleIdentifier).toBe('xyz.cooperlabs.tars.sandbox');
  expect.soft(values.sandboxIcon, 'build/sandbox-icon.icns').not.toBeNull();
  expect.soft(icon, 'its icon is the sandbox\'s').toBe(values.sandboxIcon);
  expect.soft(icon, 'its icon is not Tars\'s').not.toBe(values.tarsIcon);

  // 2a. The name Electron gives it: its archive's productName, read by the build itself (as its MCP bundles run).
  const archive = path.join(app, 'Contents', 'Resources', 'app.asar');
  const read = spawnSync(binaryOf(app, info), ['-e', 'const p = require(process.argv[1]); console.log(JSON.stringify({ productName: p.productName ?? null, name: p.name ?? null, tarsSandbox: p.tarsSandbox ?? null }))', path.join(archive, 'package.json')], {
    env: { PATH: process.env.PATH ?? '', ELECTRON_RUN_AS_NODE: '1', HOME: os.tmpdir() }, encoding: 'utf8', timeout: 30_000,
  });
  let archived: { productName: string | null; name: string | null; tarsSandbox: boolean | null } | null = null;
  try { archived = JSON.parse(read.stdout.trim()); } catch { archived = null; }
  Object.assign(values, { archived, archiveRead: { status: read.status, stderr: (read.stderr ?? '').slice(0, 500) } });
  recordValues(values);
  expect.soft(archived?.productName, 'the archive\'s productName, which app.getName() and "Quit <name>" take').toBe('Tars Sandbox');
  expect.soft(archived?.tarsSandbox, 'the archive marks a test build').toBe(true);

  // 2b. Launched on a sandbox HOME and profile, as scripts/sandbox.sh starts it: the name macOS runs it under. None of
  // the caller's CLAUDE_, DOROTHY_, ANTHROPIC_ or TARS_ variables (an agent running this spec would hand the app its
  // live token): inheritable() drops them, as launchSandboxed does.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-packed-'));
  const port = apiPort(31388);
  const child = spawn(binaryOf(app, info), [`--user-data-dir=${path.join(home, 'electron-profile')}`], {
    env: { ...inheritable(process.env), HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  child.stdout?.on('data', (d) => { said += d; });
  child.stderr?.on('data', (d) => { said += d; });
  try {
    const started = await apiAnswers(port, 60_000);
    const runsAs = started && child.pid ? registeredName(child.pid) : null;
    Object.assign(values, { launched: { started, runsAs, said: said.slice(-1500) } });
    recordValues(values);
    expect.soft(started, 'it starts on a sandbox home (its API answers)').toBe(true);
    expect.soft(runsAs, 'the name macOS runs it under').toBe('Tars Sandbox');
  } finally {
    await stopped(child);
    await removeHome(home);
  }
});

test('a test build started on the account\'s own home refuses to start, and touches nothing there', async () => {
  test.setTimeout(60_000);
  const app = APP!;
  const info = plist(app);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-packed-own-home-'));
  const child = spawn(binaryOf(app, info), [`--user-data-dir=${path.join(home, 'electron-profile')}`], {
    // None of the caller's CLAUDE_, DOROTHY_, ANTHROPIC_ or TARS_ variables, as launchSandboxed hands none (the Audit's Low on train 1).
    env: { ...inheritable(process.env), HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: apiPort(31387), DOROTHY_E2E: '1', DOROTHY_E2E_PASSWD_HOME: home },
  });
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  child.stderr.on('data', (d) => { said += d; });
  const code = await new Promise<number | null | 'still running'>((resolve) => {
    const timer = setTimeout(() => resolve('still running'), 20_000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  if (code === 'still running') await stopped(child);
  // What Tars itself writes in a home: Electron's own folders (its profile, macOS's Library) are not Tars's to hold.
  const left = fs.readdirSync(home).filter((n) => ['.tars', '.tars-private', '.claude', '.claude.json'].includes(n)).sort();
  recordValues({ app, code, said: said.slice(-2000), left });
  try {
    expect.soft(code, 'its exit').toBe(1);
    expect.soft(said).toContain('scripts/sandbox.sh');
    expect.soft(left, 'written in the home it refused').toEqual([]);
  } finally {
    await removeHome(home);
  }
});
