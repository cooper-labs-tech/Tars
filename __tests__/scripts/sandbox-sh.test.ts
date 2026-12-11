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
 *  K3. Something stored in the sandbox lands in the real keychain, or the
 *      real default keychain or search list is changed.
 *  K4. A second launch makes a new keychain, or leaves it locked: the sign-in
 *      made at the first launch is lost or unreadable.
 */

const script = path.resolve('scripts', 'sandbox.sh');

/** `security` as the real user sees it: no CFFIXED_USER_HOME, the real home's domain. */
function realSecurity(...args: string[]) {
  const env = { ...process.env, HOME: os.userInfo().homedir };
  delete env.CFFIXED_USER_HOME;
  return spawnSync('security', args, { env, encoding: 'utf8' });
}

/** A stand-in for the app: it reports the keychains it is started with, and stores one item. */
function fakeApp(root: string): string {
  const app = path.join(root, 'Probe.app');
  const bin = path.join(app, 'Contents', 'MacOS', 'Probe');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, [
    '#!/bin/bash',
    'out="$HOME/probe-$PROBE_RUN.txt"',
    '{',
    '  default="$(security default-keychain -d user 2>&1 | tr -d \'" \')"',
    '  echo "default=$default"',
    '  echo "list=$(security list-keychains -d user 2>&1 | tr -d \'" \' | tr \'\\n\' \' \')"',
    // With no keychain, storing opens macOS\'s "cannot find a keychain" window and waits, and a
    // locked one asks for its password: only read and store into one there and unlocked.
    '  info="$(security show-keychain-info "$default" </dev/null 2>&1)" && unlocked=yes || unlocked=no',
    '  echo "unlocked=$unlocked"',
    '  echo "settings=${info##*\\" }"',
    '  case "$default$unlocked" in',
    '    /*yes)',
    '      echo "found=$(security find-generic-password -s "$PROBE_SERVICE" -a probe -w 2>&1)"',
    '      security add-generic-password -U -s "$PROBE_SERVICE" -a probe -w stored >/dev/null 2>&1 && echo "added=yes" || echo "added=no" ;;',
    '    *) echo "added=no usable keychain" ;;',
    '  esac',
    '} > "$out.tmp"',
    'mv "$out.tmp" "$out"',
    '',
  ].join('\n'));
  fs.chmodSync(bin, 0o755);
  return app;
}

function readProbe(file: string): Record<string, string> {
  const deadline = Date.now() + 20_000;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`the app never wrote ${file}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  return Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1).trim()];
  }));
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

  it.skipIf(process.platform !== 'darwin')('K1 to K4. the app starts on the sandbox\'s own keychain, unlocked at each launch, and the real one never sees it', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-sandbox-kc-')));
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const sandbox = path.join(home, 'Tars-sandbox');
    const keychain = path.join(sandbox, 'Library', 'Keychains', 'sandbox.keychain-db');
    const app = fakeApp(root);
    const service = `tars-sandbox-test-${process.pid}-${Date.now()}`;
    const realDefault = realSecurity('default-keychain', '-d', 'user').stdout;
    const realList = realSecurity('list-keychains', '-d', 'user').stdout;
    try {
      const launch = (n: number) => {
        const run = spawnSync('bash', [script, app], {
          env: { PATH: process.env.PATH ?? '', HOME: home, PROBE_SERVICE: service, PROBE_RUN: String(n) },
          encoding: 'utf8',
        });
        expect(run.status, run.stdout + run.stderr).toBe(0);
        return readProbe(path.join(sandbox, `probe-${n}.txt`));
      };

      const first = launch(1);
      expect(first.default).toBe(keychain); // K1
      expect(first.unlocked).toBe('yes');
      expect(first.settings).toBe('no-timeout'); // K4: no lock after a timeout or on sleep
      expect(first.list).toBe(keychain); // K2: the sandbox's own, alone
      expect(first.found).not.toBe('stored');
      expect(first.added).toBe('yes');

      // Between launches: locked, as after a restart of the Mac, and another keychain in the sandbox's list.
      const asSandbox = (...args: string[]) => spawnSync('security', args, { env: { PATH: process.env.PATH ?? '', HOME: sandbox, CFFIXED_USER_HOME: sandbox } });
      const intruder = path.join(root, 'intruder.keychain-db');
      expect(asSandbox('create-keychain', '-p', '', intruder).status).toBe(0);
      expect(asSandbox('list-keychains', '-d', 'user', '-s', keychain, intruder).status).toBe(0);
      expect(asSandbox('lock-keychain', keychain).status).toBe(0);

      const second = launch(2);
      expect(second.default).toBe(keychain);
      expect(second.list).toBe(keychain); // K2: the intruder is out of it
      // K4: unlocked again, and kept (a keychain made anew would not hold it).
      expect(second.unlocked).toBe('yes');
      expect(second.found).toBe('stored');

      // K3: the real keychains as they were, and blind to what the sandbox stored.
      expect(realSecurity('find-generic-password', '-s', service).status).not.toBe(0);
      expect(realSecurity('default-keychain', '-d', 'user').stdout).toBe(realDefault);
      expect(realSecurity('list-keychains', '-d', 'user').stdout).toBe(realList);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
