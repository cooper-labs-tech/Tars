import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { recordValues } from './fixture.mjs';

/**
 * The fuse check's own reading of the pack (scripts/native-binaries.mjs, which check-release-fuses.mjs calls), run by
 * Node as the ES module it is: Playwright's loader would take it for CommonJS.
 */
const fuseCheckReading = (app: string): { native: string[]; allowed: string[]; allowedPaths: string[] } =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'const m = await import(process.argv[1]); console.log(JSON.stringify({ native: m.nativeBinaries(process.argv[2]), allowed: m.ALLOWED_NATIVE, allowedPaths: m.ALLOWED_NATIVE_PATHS }))',
        path.join(__dirname, '..', 'scripts', 'native-binaries.mjs'),
        app,
      ],
      { encoding: 'utf8' },
    ),
  );

/**
 * The account proxy Tars ships (CLIProxyAPI, the CLIProxyAPI plan's PR 1): a packaged Tars carries Tars's own build of
 * it, from the pinned source with Tars's patch (scripts/cliproxy/build.mjs), where extraResources puts it, signed with
 * the hardened runtime as electron-builder signs every nested binary.
 *
 * How it fails, written before the spec ran:
 *  1. The pack carries no proxy: the build was refused (a pin whose sha256 differs, a patch that does not apply) and
 *     left build/cliproxy empty, or extraResources does not copy it. Nothing at Resources/cliproxy/cli-proxy-api.
 *  2. It lands at another path, or another native file comes with it: the fuse check (scripts/native-binaries.mjs,
 *     the same function check-release-fuses.mjs calls) would list a native file it does not allow.
 *  3. It is not for the host: another platform's or arch's binary in this platform's pack.
 *  4. It is not Tars's build: the upstream release binary, or a build of another commit, in its place. Its management
 *     answers say so: X-CPA-VERSION is 8.1.11 (upstream's), not 8.1.11-tars, or X-CPA-COMMIT is not the pin's.
 *  5. It is not signed with the hardened runtime: the upstream release binary (ad hoc, as Go's linker signs it), or a
 *     pack whose signing skipped the nested binaries. codesign shows no runtime flag.
 *  6. It does not start from where it lands, on a config of Tars's shape (loopback, a management key, the seal key on
 *     stdin): no answer on its port.
 *
 * Needs a release-config pack that carries it:
 *   npm run cliproxy:build   (or scripts/cliproxy/build.mjs on a bench: build/cliproxy/<os>-<arch>/)
 *   CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --dir -c <a config file: package.json's build with
 *     mac.identity null, and a product name and app id of its own>
 *   TARS_CLIPROXY_PACKED_APP=<the .app> npx playwright test e2e/cliproxy-binary.spec.ts
 * An agent's pack is unsigned, so 5 is asserted only on a signed one, the owner's (TARS_CLIPROXY_SIGNED=1), where
 * electron-builder signs the nested binaries with the hardened runtime. Never mac.identity "-" for an ad hoc pack:
 * electron-builder 26.15 finds an identity by a substring of `security find-identity`'s lines, and "-" can be in a
 * Developer ID's name, which it then signs with.
 * The app itself is never launched here: only the proxy, on a throwaway HOME, under a sandbox that refuses every
 * outbound connection but loopback. Skipped without it, and off macOS (the signature is read with codesign).
 * Red: the same pack with the upstream release binary at that path (4 or 6, and 5 when signed); a pack built while the pin's sha256 was
 * wrong (1). The artefact: values.json (the binary's path, sha256, arch, signature flags, the headers read, the
 * native files the fuse check lists).
 */

const APP = process.env.TARS_CLIPROXY_PACKED_APP;
/** The pack is signed (the owner's, in npm run release): the runtime flag is asserted (5). */
const SIGNED = process.env.TARS_CLIPROXY_SIGNED === '1';
const PIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'cliproxy', 'pin.json'), 'utf8')) as {
  version: string;
  commit: string;
};
/** The version Tars's build stamps (pin.json's, "8.1.11-tars"): upstream's own says "8.1.11". */
const TARS_VERSION = PIN.version;
if (!TARS_VERSION.endsWith('-tars')) throw new Error(`pin.json's version ${TARS_VERSION} is not Tars's build's`);
/** Every outbound connection refused but loopback's; names still resolve through the system's resolver socket. */
const SANDBOX = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';

test.skip(!APP || process.platform !== 'darwin', 'TARS_CLIPROXY_PACKED_APP names a signed release-config pack (macOS)');

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

const get = (port: number, route: string, key?: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: route, timeout: 2000, headers: key ? { authorization: `Bearer ${key}` } : {} }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });

test('a packaged Tars carries its own build of the proxy, where the fuse check allows it, signed with the hardened runtime', async () => {
  test.setTimeout(90_000);
  const resources = path.join(APP!, 'Contents', 'Resources');
  const bin = path.join(resources, 'cliproxy', 'cli-proxy-api');
  const values: Record<string, unknown> = { app: APP, bin, pin: PIN };

  // 1. It is there, and executable.
  expect(fs.existsSync(bin), `no proxy at ${bin}`).toBe(true);
  expect(fs.statSync(bin).mode & 0o111).not.toBe(0);
  values.sha256 = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');

  // 2. The fuse check lists it by its exact path, and nothing native it does not allow.
  const { native, allowed, allowedPaths } = fuseCheckReading(APP!);
  values.nativeFiles = native;
  expect(native).toContain('cliproxy/cli-proxy-api');
  expect(native.filter(p => !allowed.includes(p) && !allowedPaths.includes(p))).toEqual([]);

  // 3. For the host's arch.
  const archs = execFileSync('lipo', ['-archs', bin], { encoding: 'utf8' }).trim().split(/\s+/);
  values.archs = archs;
  expect(archs).toEqual([process.arch === 'arm64' ? 'arm64' : 'x86_64']);

  // 5. Signed with the hardened runtime.
  // codesign -d writes its details to stderr, and exits 1 on an unsigned file: the flags are then missing.
  const shown = spawnSync('codesign', ['-d', '--verbose=2', bin], { encoding: 'utf8' });
  const details = `${shown.stdout}${shown.stderr}`;
  const flags = /flags=(0x[0-9a-f]+)\(([^)]*)\)/.exec(details);
  values.signature = { flags: flags?.[0] ?? null, identifier: /Identifier=(.*)/.exec(details)?.[1] ?? null };
  if (SIGNED) {
    // Soft, so a binary that fails here is still started and its version read (4 and 6), and the run says all it found.
    expect.soft(flags?.[2].split(',') ?? [], details).toContain('runtime');
  } else {
    test.info().annotations.push({ type: 'signature', description: 'not asserted: an unsigned bench pack; TARS_CLIPROXY_SIGNED=1 on a signed one' });
  }

  // 4 and 6. Started from there on a config of Tars's shape, its management answers name Tars's build of the pin.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-cliproxy-'));
  const port = await freePort();
  const key = crypto.randomBytes(24).toString('hex');
  const dir = path.join(home, '.tars-private', 'cliproxy');
  fs.mkdirSync(path.join(dir, 'auth'), { recursive: true, mode: 0o700 });
  const config = path.join(dir, 'config.yaml');
  fs.writeFileSync(
    config,
    [
      'config-version: 8',
      'server:',
      '  host: "127.0.0.1"',
      `  port: ${port}`,
      '  discovery:',
      '    enabled: false',
      'management:',
      '  allow-remote: false',
      `  secret-key: "${key}"`,
      '  disable-control-panel: true',
      '  disable-auto-update-panel: true',
      'access:',
      '  api-keys:',
      `    - "${crypto.randomBytes(24).toString('hex')}"`,
      'oauth:',
      `  auth-dir: "${path.join(dir, 'auth')}"`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  const out: Buffer[] = [];
  const child = spawn('sandbox-exec', ['-p', SANDBOX, bin, '-config', config, '-local-model', '-seal-key-stdin'], {
    cwd: dir,
    env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: dir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => out.push(d));
  child.stderr.on('data', d => out.push(d));
  child.stdin.end(`${crypto.randomBytes(32).toString('base64')}\n`);
  try {
    let health = 0;
    for (const until = Date.now() + 30_000; Date.now() < until && health !== 200 && child.exitCode === null; ) {
      health = await get(port, '/healthz').then(r => r.status, () => 0);
      if (health !== 200) await new Promise(r => setTimeout(r, 250));
    }
    values.health = health;
    expect(health, Buffer.concat(out).toString().slice(-2000)).toBe(200);
    const unauthorized = await get(port, '/v0/management/config');
    const authorized = await get(port, '/v0/management/config', key);
    values.management = {
      withoutKey: unauthorized.status,
      withKey: authorized.status,
      version: authorized.headers['x-cpa-version'],
      commit: authorized.headers['x-cpa-commit'],
    };
    expect(unauthorized.status).toBe(401);
    expect(authorized.status).toBe(200);
    expect(authorized.headers['x-cpa-version']).toBe(TARS_VERSION);
    expect(PIN.commit.startsWith(String(authorized.headers['x-cpa-commit']))).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise(r => setTimeout(r, 500));
    fs.writeFileSync(test.info().outputPath('proxy.out'), Buffer.concat(out));
    recordValues(values);
    fs.rmSync(home, { recursive: true, force: true });
  }
});
