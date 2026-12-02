import { test, expect, _electron as electron } from '@playwright/test';
import { getCurrentFuseWire, FuseV1Options } from '@electron/fuses';
import { extractFile } from '@electron/asar';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';
import { inheritable, launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { apiPort } from './ports.mjs';

/**
 * A test build never passes for the maintainer's Tars (the plan's point 13, 19/10). On 18/10 two Uncaught
 * Exception boxes from the QA's copy, a Tars like any other in the Dock, looked like his own Tars looping.
 * `npm run electron:pack` (the build scripts/sandbox.sh starts, never a release's) is "Tars Sandbox":
 *
 * 1. the bundle: named "Tars Sandbox", its own bundle id (macOS keeps its settings, its notifications and its
 *    Application Support folder apart from Tars's), and its own icon, build/sandbox-icon.icns, not Tars's;
 * 2. launched, it calls itself "Tars Sandbox", and its menu bar item's menu says so ("Quit Tars Sandbox");
 * 3. (the Audit's M1 on #477) started on the account's own home, as the Finder, the Dock or `open` start it, it
 *    refuses: it exits with 1, says why and how to start it, opens no window, and writes nothing in that home. The
 *    real home cannot be handed to a test, so the home the password database names is a stand-in here
 *    (DOROTHY_E2E_PASSWD_HOME, read under DOROTHY_E2E only), set to the temporary HOME it runs on.
 * 4. (#729, its fuses and the Audit's M1) What makes 2 possible stays out of a release: a pack of the release config
 *    (TARS_RELEASE_PACKED_APP: electron:build's electron-builder arguments, --dir, unsigned, none of electron:pack's mark
 *    or fuse) keeps the main process's inspector off (its inspect fuse), carries no mark, and quits when Chromium is asked
 *    for remote debugging (--remote-debugging-port, -pipe, -address), alone, beside Playwright's --inspect=0, or with a
 *    test build's mark claimed in its arguments and environment: exit 1 and the guard's line, no DevTools line, nothing
 *    of Tars written in its home. Skipped without it. It is packed under a product name and app id of its own, never
 *    Tars's: Chromium on macOS asks the login keychain for "<product name> Safe Storage" at boot, and the bundle id is
 *    registered with LaunchServices. Every packed launch here passes --use-mock-keychain, the fixture's included.
 *    (#735) That switch, which weakens the secret store, is refused too, alone, even with the fuse check's mark claimed
 *    in the arguments and the environment (--tars-fuse-check, TARS_FUSE_CHECK=1): the guard names use-mock-keychain.
 *    electron:pack's build, for its part, turns that fuse back on and carries the mark the guard reads (2 launches it).
 *
 * Needs the packed app: TARS_PACKED_APP=<path to the .app> (npm run electron:pack writes
 * release/mac-arm64/Tars Sandbox.app). Skipped without it, as a live spec is. macOS only: electron:pack is --mac.
 * Red on main (e2363ae0), whose electron:pack builds release/mac-arm64/Tars.app: Tars's name, id and icon.
 * 3 red on 615b16ff's build: it starts on that home, and writes its data folder there.
 * The artefact: values.json (the bundle's Info.plist as read, the icon's digest, the names read in the app).
 */

const APP = process.env.TARS_PACKED_APP;
const RELEASE = process.env.TARS_RELEASE_PACKED_APP;
const sha = (file: string) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);
/** The inspect fuse as the binary holds it (a char code or a character, as scripts/check-release-fuses.mjs reads it). */
const inspectFuse = async (app: string): Promise<string> => {
  const v: unknown = (await getCurrentFuseWire(app))[FuseV1Options.EnableNodeCliInspectArguments];
  return v === 49 || v === '1' ? 'on' : v === 48 || v === '0' ? 'off' : String(v);
};

test.skip(!APP || process.platform !== 'darwin', 'TARS_PACKED_APP names the app npm run electron:pack built (macOS)');

test('a test build is Tars Sandbox: its name, its bundle id, its icon, and what it calls itself', async () => {
  test.setTimeout(120_000);
  const app = APP!;
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })) as Record<string, string>;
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

  // 2. Launched, on a sandbox HOME and profile, as scripts/sandbox.sh starts it.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-packed-'));
  // Through the fixture, as every launch: HOME, CFFIXED_USER_HOME and the profile in the sandbox, and none of the caller's
  // CLAUDE_, DOROTHY_, ANTHROPIC_ or TARS_ variables (an agent running this spec would hand the app its live token).
  const launched = await launchSandboxed(electron, home, {
    executablePath: path.join(app, 'Contents', 'MacOS', info.CFBundleExecutable),
    env: { DOROTHY_API_PORT: apiPort(31388), DOROTHY_E2E: '1' },
  });
  try {
    const seen = await launched.evaluate(({ app }) => {
      const req = process.mainModule!.require;
      const { join, dirname } = req('path') as typeof import('path');
      const tray = req(join(dirname(process.mainModule!.filename), 'core', 'tray-manager.js'));
      return { name: app.getName(), trayMenu: tray.trayContextMenu().items.map((i: { label: string }) => i.label) as string[] };
    });
    Object.assign(values, { seen });
    recordValues(values);
    expect.soft(seen.name).toBe('Tars Sandbox');
    expect.soft(seen.trayMenu).toContain('Quit Tars Sandbox');
  } finally {
    await launched.close().catch(() => undefined);
    await removeHome(home);
  }
});

test('a test build started on the account\'s own home refuses to start, and touches nothing there', async () => {
  test.setTimeout(60_000);
  const app = APP!;
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })) as Record<string, string>;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-packed-own-home-'));
  const child = spawn(path.join(app, 'Contents', 'MacOS', info.CFBundleExecutable), ['--use-mock-keychain', `--user-data-dir=${path.join(home, 'electron-profile')}`], {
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
  if (code === 'still running') child.kill('SIGTERM');
  // What Tars itself writes in a home: Electron's own folders (its profile, macOS's Library) are not Tars's to hold.
  const left = fs.readdirSync(home).filter((n) => ['.tars', '.tars', '.tars-private', '.claude', '.claude.json'].includes(n)).sort();
  recordValues({ app, code, said: said.slice(-2000), left });
  try {
    expect.soft(code, 'its exit').toBe(1);
    expect.soft(said).toContain('scripts/sandbox.sh');
    expect.soft(left, 'written in the home it refused').toEqual([]);
  } finally {
    await removeHome(home);
  }
});

test('a release-config pack keeps the inspect fuse off and quits when asked for remote debugging (4)', async () => {
  test.skip(!RELEASE, 'TARS_RELEASE_PACKED_APP names a pack of the release config (electron-builder --dir --mac, unsigned)');
  test.setTimeout(120_000);
  const app = RELEASE!;
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })) as Record<string, string>;
  const mark = (JSON.parse(extractFile(path.join(app, 'Contents', 'Resources', 'app.asar'), 'package.json').toString()) as { tarsSandbox?: unknown }).tarsSandbox;
  const values: Record<string, unknown> = {
    app, bundle: { CFBundleName: info.CFBundleName, CFBundleIdentifier: info.CFBundleIdentifier }, mark: mark ?? null,
    inspectFuse: { release: await inspectFuse(app), testBuild: APP ? await inspectFuse(APP) : null },
  };
  recordValues(values);
  expect.soft(info.CFBundleIdentifier, 'the release config, not electron:pack\'s').not.toBe('xyz.cooperlabs.tars.sandbox');
  expect.soft(info.CFBundleIdentifier, 'never Tars\'s own id: Chromium would reach for the owner\'s keychain item').not.toBe('xyz.cooperlabs.tars');
  expect.soft(mark, 'no test build\'s mark in its checked asar').toBeUndefined();
  expect.soft((values.inspectFuse as { release: string }).release, 'the main process\'s inspector stays off in a release').toBe('off');

  // Each switch alone; Playwright's own pair (a mark taken from what Playwright passes would let it through); and a mark
  // claimed where the guard must not look, the arguments and the environment (the mark is read from the checked asar alone).
  const asked: Array<{ args: string[]; env?: Record<string, string>; refused: string }> = [
    { args: ['--remote-debugging-port=0'], refused: 'remote-debugging-port' },
    { args: ['--remote-debugging-pipe'], refused: 'remote-debugging-pipe' },
    { args: ['--remote-debugging-address=127.0.0.1'], refused: 'remote-debugging-address' },
    { args: ['--inspect=0', '--remote-debugging-port=0'], refused: 'remote-debugging-port' },
    { args: ['--tars-sandbox', '--remote-debugging-port=0'], env: { TARS_SANDBOX: '1' }, refused: 'remote-debugging-port' },
    // The switch that weakens the secret store, alone (every launch here carries it), with the fuse check's mark claimed
    // in the arguments and the environment: only the fuse check's build, by its checked asar, may take it.
    { args: ['--tars-fuse-check'], env: { TARS_FUSE_CHECK: '1' }, refused: 'use-mock-keychain' },
  ];
  const runs: Array<{ flag: string; code: number | null | 'still running'; devtools: boolean; said: string; left: string[]; refused: string }> = [];
  for (const a of asked) {
    const flag = a.args.join(' ') + (a.env ? ` (${Object.entries(a.env).map(([k, v]) => `${k}=${v}`).join(' ')})` : '');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-packed-release-'));
    try {
      // --use-mock-keychain: should the guard let it through, a packed build still never asks the login keychain.
      const child = spawn(path.join(app, 'Contents', 'MacOS', info.CFBundleExecutable), [...a.args, '--use-mock-keychain', `--user-data-dir=${path.join(home, 'electron-profile')}`], {
        env: { ...inheritable(process.env), HOME: home, CFFIXED_USER_HOME: home, DOROTHY_API_PORT: apiPort(31386), DOROTHY_E2E: '1', ...a.env },
        // fds 3 and 4: Chromium's --remote-debugging-pipe reads and writes there. Without them, a build that does not
        // quit writes to stderr without end (QA's probe of the fused build at 486d930cc: past a string's length).
        stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
      });
      let said = '';
      let devtools = false;
      const hear = (d: Buffer) => { said = (said + d).slice(-64_000); devtools ||= /DevTools listening on/.test(said); };
      child.stdout!.on('data', hear);
      child.stderr!.on('data', hear);
      const exited = new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
      const code = await Promise.race([exited, new Promise<'still running'>((resolve) => setTimeout(() => resolve('still running'), 20_000))]);
      if (code === 'still running') {
        child.kill('SIGTERM');
        if (await Promise.race([exited.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), 8_000))]) === false) child.kill('SIGKILL');
      }
      const left = fs.readdirSync(home).filter((n) => ['.tars', '.tars-private', '.claude', '.claude.json'].includes(n)).sort();
      runs.push({ flag, code, devtools, said: said.slice(-1000), left, refused: a.refused });
    } finally {
      await removeHome(home);
    }
  }
  Object.assign(values, { runs });
  recordValues(values);
  for (const r of runs) {
    // The guard (electron/core/debugging-guard.ts, main.ts's first import) ends the process with 1, and says why.
    expect.soft(r.code, `${r.flag}: it quits, with the guard's 1`).toBe(1);
    // Its fixed parts: the switch it names (each run's debugging switch, checked before any other a release refuses) and
    // that it quits. The words between are the guard's to change.
    expect.soft(r.said, `${r.flag}: the guard's line`).toMatch(new RegExp(`\\[tars\\] started with --${r.refused}: [^\\n]*, and quits`));
    expect.soft(r.devtools, `${r.flag}: no DevTools port opened`).toBe(false);
    expect.soft(r.left, `${r.flag}: nothing of Tars written in its home`).toEqual([]);
  }
});
