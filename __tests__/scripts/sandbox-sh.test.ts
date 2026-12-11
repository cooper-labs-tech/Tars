import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * scripts/sandbox.sh starts the test build beside the real Tars (the plan's
 * point 13, 19/10: a test copy must never pass for the maintainer's Tars; on
 * 18/10 two Uncaught Exception boxes from the QA's copy looked like his Tars
 * looping). `npm run electron:pack` builds it as "Tars Sandbox"
 * (e2e/sandbox-build.packed.spec.ts reads and launches that build).
 *
 * How it fails, written before the code:
 *  S1. With no app named, it looks for release/mac-arm64/Tars.app, the release's
 *      name, which `electron:pack` no longer builds: it starts a release copy
 *      left there, or says to build an app it then does not find.
 *  S2. It touches the sandbox's HOME before it found an app to start.
 *
 * The sandbox's keychain (11/12: signing in to Claude looped in the sandbox,
 * "unable to find a keychain to store" the account). CFFIXED_USER_HOME makes
 * macOS look for the keychains under the sandbox, where there were none, so
 * the claude CLI could neither read a sign-in nor store one. How it fails:
 *  K1. The app starts with no default keychain under the sandbox: nothing can
 *      be stored ("A default keychain could not be found").
 *  K2. The sandbox's search list holds a keychain of the real home, or more
 *      than the sandbox's own: a sandbox agent reads the owner's secrets.
 *  K3. A security call runs outside the sandbox's environment, or the real
 *      default keychain or search list is changed.
 *  K4. A launch makes a new keychain over the one kept, or starts the app
 *      before the keychain is unlocked: the sign-in is lost, or the claude CLI
 *      asks macOS for it and a password window opens on the owner's screen.
 *  K5. The keychain locks after a timeout or on sleep (set-keychain-settings
 *      given -l, -u or -t, or not run): a window opens later, mid-session.
 *  K6. The sandbox's domain answers a default keychain outside the sandbox and
 *      the script replaces that list anyway; or its keychain is not kept as the
 *      default and the app starts anyway.
 *  K7. Off macOS, it calls security at all.
 *
 * No window, ever (11/12: a first version of this test locked a real keychain
 * and read it, and macOS opened "security wants to use the keychain 'sandbox'"
 * on the owner's screen, several times). So K1 to K7 run against a stand-in of
 * security on the PATH, which records its calls and touches no keychain. One
 * real check remains, on macOS: a throwaway keychain, never locked, and nothing
 * stored until the test itself has unlocked it with its password (-p), which
 * never asks.
 */

const script = path.resolve('scripts', 'sandbox.sh');

type Call = { home: string; cffixed: string; args: string };

/**
 * A stand-in for security, uname and the app, in a folder put first on the PATH.
 * security keeps a default keychain in a file and records every call; the app
 * records that it started. seededDefault: the domain already answers that
 * keychain. ignoreSet: it keeps no new default.
 */
function stage(uname: string, seededDefault = '', ignoreSet = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-sandbox-fake-')));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const state = path.join(root, 'state');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  if (seededDefault) fs.writeFileSync(path.join(state, 'default'), seededDefault);
  fs.writeFileSync(path.join(bin, 'uname'), `#!/bin/sh\necho ${uname}\n`);
  fs.writeFileSync(path.join(bin, 'security'), [
    '#!/bin/bash',
    'state="$FAKE_STATE"',
    'printf \'%s|%s|%s\\n\' "$HOME" "$CFFIXED_USER_HOME" "$*" >> "$state/calls"',
    'case "$1" in',
    '  default-keychain)',
    '    if [ "$4" = "-s" ]; then [ -n "$FAKE_IGNORE_SET" ] || printf \'%s\' "$5" > "$state/default"; exit 0; fi',
    '    if [ -s "$state/default" ]; then echo "    \\"$(cat "$state/default")\\""; exit 0; fi',
    '    echo "security: SecKeychainCopyDomainDefault user: A default keychain could not be found." >&2; exit 1 ;;',
    '  create-keychain) : > "${@: -1}" ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'));
  for (const f of ['uname', 'security']) fs.chmodSync(path.join(bin, f), 0o755);
  const app = path.join(root, 'Probe.app');
  const appBin = path.join(app, 'Contents', 'MacOS', 'Probe');
  fs.mkdirSync(path.dirname(appBin), { recursive: true });
  fs.writeFileSync(appBin, '#!/bin/bash\nprintf \'%s|%s|APP\\n\' "$HOME" "$CFFIXED_USER_HOME" >> "$FAKE_STATE/calls"\n');
  fs.chmodSync(appBin, 0o755);
  const sandbox = path.join(home, 'Tars-sandbox');
  const launch = () => spawnSync('bash', [script, app], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HOME: home,
      FAKE_STATE: state,
      ...(ignoreSet ? { FAKE_IGNORE_SET: '1' } : {}),
    },
    encoding: 'utf8',
  });
  const calls = (waitForApp: boolean): Call[] => {
    const file = path.join(state, 'calls');
    const deadline = Date.now() + 10_000;
    // The app is started in the background: wait for its line when it is expected.
    while (waitForApp && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('|APP\n'))) {
      if (Date.now() > deadline) throw new Error('the app never started');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => {
      const [h, c, ...rest] = line.split('|');
      return { home: h, cffixed: c, args: rest.join('|') };
    });
  };
  const reset = () => fs.rmSync(path.join(state, 'calls'), { force: true });
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  return { sandbox, keychain: path.join(sandbox, 'Library', 'Keychains', 'sandbox.keychain-db'), launch, calls, reset, done };
}

describe('scripts/sandbox.sh', () => {
  it.skipIf(process.platform === 'win32')('S1 S2. with no app named, looks for release/mac-arm64/Tars Sandbox.app, and touches nothing when it is not there', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-sandbox-sh-'));
    // A copy of the script in a checkout with no build: the path it looks for is its own folder's.
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-sandbox-checkout-'));
    fs.mkdirSync(path.join(checkout, 'scripts'));
    fs.copyFileSync(script, path.join(checkout, 'scripts', 'sandbox.sh'));
    const run = spawnSync('bash', [path.join(checkout, 'scripts', 'sandbox.sh')], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain(path.join('release', 'mac-arm64', 'Tars Sandbox.app'));
    expect(run.stdout).not.toMatch(/mac-arm64\/Tars\.app/);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('K1 to K5. on macOS, makes the sandbox\'s keychain once, its default and only one, unlocked and set never to lock, before the app starts', () => {
    const s = stage('Darwin');
    try {
      const K = s.keychain;
      const first = s.launch();
      expect(first.status, first.stdout + first.stderr).toBe(0);
      const calls1 = s.calls(true);
      // K3: every call in the sandbox's environment.
      for (const c of calls1) expect([c.home, c.cffixed]).toEqual([s.sandbox, s.sandbox]);
      expect(calls1.map((c) => c.args)).toEqual([
        'default-keychain -d user',
        `create-keychain -p  ${K}`,
        `list-keychains -d user -s ${K}`, // K2: the sandbox's own, alone
        `default-keychain -d user -s ${K}`, // K1
        `unlock-keychain -p  ${K}`, // K4
        `set-keychain-settings ${K}`, // K5: no -l, -u or -t, and only once unlocked
        'default-keychain -d user',
        'APP', // K4: last, after the unlock
      ]);
      // security keeps the list in Library/Preferences, and silently keeps nothing without it.
      expect(fs.statSync(path.join(s.sandbox, 'Library', 'Preferences')).isDirectory()).toBe(true);

      s.reset();
      const second = s.launch();
      expect(second.status, second.stdout + second.stderr).toBe(0);
      // K4: the keychain kept is not made anew, and is unlocked again before the app.
      expect(s.calls(true).map((c) => c.args)).toEqual([
        `default-keychain -d user`,
        `list-keychains -d user -s ${K}`,
        `default-keychain -d user -s ${K}`,
        `unlock-keychain -p  ${K}`,
        `set-keychain-settings ${K}`,
        'default-keychain -d user',
        'APP',
      ]);
    } finally {
      s.done();
    }
  });

  it.skipIf(process.platform === 'win32')('K6. refuses when the sandbox\'s domain answers a keychain outside it, and when its own is not kept as the default: no list replaced, no app', () => {
    const outside = stage('Darwin', '/Users/someone/Library/Keychains/login.keychain-db');
    try {
      const run = outside.launch();
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('Refused');
      expect(outside.calls(false).map((c) => c.args)).toEqual(['default-keychain -d user']);
    } finally {
      outside.done();
    }
    const unkept = stage('Darwin', '', true);
    try {
      const run = unkept.launch();
      expect(run.status).toBe(1);
      expect(run.stdout).toContain('could not be made its default');
      expect(unkept.calls(false).map((c) => c.args)).not.toContain('APP');
    } finally {
      unkept.done();
    }
  });

  it.skipIf(process.platform === 'win32')('K7. off macOS, never calls security', () => {
    const s = stage('Linux');
    try {
      const run = s.launch();
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(s.calls(true).map((c) => c.args)).toEqual(['APP']);
    } finally {
      s.done();
    }
  });

  // The one real check: macOS's own security, a throwaway keychain never locked. Nothing reads or
  // stores a keychain's content until the test has unlocked it with its password (-p, never a
  // window), and only once it is the sandbox's default (storing with none opens a window too).
  // The real keychains are never searched (a locked one would ask): only their default and list are
  // read, before and after, and put back if they moved.
  it.skipIf(process.platform !== 'darwin')('K1 K2 K3, for real: what the sandbox stores lands in its own keychain, and the real default and list do not move', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-sandbox-kc-')));
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const sandbox = path.join(home, 'Tars-sandbox');
    const keychain = path.join(sandbox, 'Library', 'Keychains', 'sandbox.keychain-db');
    const app = path.join(root, 'Probe.app');
    const appBin = path.join(app, 'Contents', 'MacOS', 'Probe');
    fs.mkdirSync(path.dirname(appBin), { recursive: true });
    fs.writeFileSync(appBin, '#!/bin/bash\ntouch "$HOME/started"\n');
    fs.chmodSync(appBin, 0o755);
    const realEnv: NodeJS.ProcessEnv = { ...process.env, HOME: os.userInfo().homedir };
    delete realEnv.CFFIXED_USER_HOME;
    const real = (...args: string[]) => spawnSync('security', args, { env: realEnv, encoding: 'utf8' }).stdout;
    const asSandbox = (...args: string[]) => spawnSync('security', args, {
      env: { PATH: process.env.PATH ?? '', HOME: sandbox, CFFIXED_USER_HOME: sandbox }, encoding: 'utf8',
    });
    const realDefault = real('default-keychain', '-d', 'user');
    const realList = real('list-keychains', '-d', 'user');
    try {
      const run = spawnSync('bash', [script, app], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(asSandbox('default-keychain', '-d', 'user').stdout.trim()).toBe(`"${keychain}"`); // K1
      expect(asSandbox('list-keychains', '-d', 'user').stdout.trim()).toBe(`"${keychain}"`); // K2
      // Only now, and only after an unlock that cannot ask: store into that keychain, then read back.
      expect(asSandbox('unlock-keychain', '-p', '', keychain).status).toBe(0);
      const service = `tars-sandbox-test-${process.pid}-${Date.now()}`;
      expect(asSandbox('add-generic-password', '-s', service, '-a', 'probe', '-w', 'stored', keychain).status).toBe(0);
      expect(asSandbox('find-generic-password', '-s', service, '-a', 'probe', '-w', keychain).stdout.trim()).toBe('stored');
    } finally {
      // The app runs in the background: let it end before its folder goes.
      const deadline = Date.now() + 10_000;
      while (!fs.existsSync(path.join(sandbox, 'started')) && Date.now() < deadline) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
      // K3: the real default keychain and list as they were before; put back before failing if not.
      const nowDefault = real('default-keychain', '-d', 'user');
      const nowList = real('list-keychains', '-d', 'user');
      if (nowDefault !== realDefault || nowList !== realList) {
        const paths = (out: string) => out.split('\n').map((l) => l.trim().replace(/^"|"$/g, '')).filter(Boolean);
        spawnSync('security', ['list-keychains', '-d', 'user', '-s', ...paths(realList)], { env: realEnv });
        const before = paths(realDefault)[0];
        if (before) spawnSync('security', ['default-keychain', '-d', 'user', '-s', before], { env: realEnv });
      }
      fs.rmSync(root, { recursive: true, force: true });
      expect(nowDefault).toBe(realDefault);
      expect(nowList).toBe(realList);
    }
  }, 30_000);
});
