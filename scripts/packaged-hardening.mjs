/**
 * The release gate reads back what makes a packaged Tars run only its own code (the Audit's H4 on #591): the
 * Electron fuses of the built binary, the archive's integrity hash in Info.plist, and beside it the hash of the
 * manifest of the unpacked files (scripts/unpacked-manifest.cjs). A release whose fuses or
 * integrity differ from what Tars ships is refused (scripts/release.mjs, step 3c). A check that cannot run is a
 * failure, never a pass. Its failures: __tests__/scripts/packaged-hardening.test.ts.
 *
 * usage: node scripts/packaged-hardening.mjs verify <Tars.app>
 */
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What Tars ships (package.json build.electronFuses), by FuseV1Options name. */
export const EXPECTED_FUSES = {
  RunAsNode: true,
  EnableCookieEncryption: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  LoadBrowserProcessSpecificV8Snapshot: false,
  GrantFileProtocolExtraPrivileges: false,
};

const FUSE_INDEX = {
  RunAsNode: 0, EnableCookieEncryption: 1, EnableNodeOptionsEnvironmentVariable: 2, EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4, OnlyLoadAppFromAsar: 5, LoadBrowserProcessSpecificV8Snapshot: 6,
  GrantFileProtocolExtraPrivileges: 7,
};
const STATE = { 48: 'off', 49: 'on', 114: 'removed', 144: 'inherit' };

/** The fuses that differ from EXPECTED_FUSES, in words; `wire` is @electron/fuses' getCurrentFuseWire. */
export function fusesProblems(wire) {
  const problems = [];
  for (const [name, on] of Object.entries(EXPECTED_FUSES)) {
    const state = STATE[wire?.[FUSE_INDEX[name]]] ?? 'absent';
    const want = on ? 'on' : 'off';
    if (state !== want) problems.push(`${name} is ${state}, expected ${want}`);
  }
  return problems;
}

/** ElectronAsarIntegrity for Resources/app.asar in an Info.plist's XML, SHA256 with a hash. */
export function integrityProblems(plistText) {
  const block = /<key>ElectronAsarIntegrity<\/key>\s*<dict>\s*<key>Resources\/app\.asar<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(plistText);
  if (!block) return ['Info.plist has no ElectronAsarIntegrity for Resources/app.asar'];
  const algorithm = /<key>algorithm<\/key>\s*<string>([^<]*)<\/string>/.exec(block[1])?.[1];
  const hash = /<key>hash<\/key>\s*<string>([^<]*)<\/string>/.exec(block[1])?.[1];
  if (algorithm !== 'SHA256') return [`ElectronAsarIntegrity is ${algorithm ?? 'without an algorithm'}, expected SHA256`];
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) return ['ElectronAsarIntegrity holds no SHA256 hash'];
  return [];
}

/** Info.plist's TarsUnpackedManifestSHA256 against the manifest's own bytes. */
export function anchorProblems(plistText, manifestBytes) {
  const anchor = /<key>TarsUnpackedManifestSHA256<\/key>\s*<string>([0-9a-f]{64})<\/string>/.exec(plistText)?.[1];
  if (!anchor) return ['Info.plist names no manifest of the unpacked files'];
  if (manifestBytes == null) return ['the app has no manifest of the unpacked files'];
  if (createHash('sha256').update(manifestBytes).digest('hex') !== anchor) return ['the manifest of the unpacked files is not the one Info.plist names'];
  return [];
}

const require = createRequire(import.meta.url);

function binaryOf(app) {
  return join(app, 'Contents', 'MacOS', basename(app, '.app'));
}

/** Both read back from a built app. `readFuses` and `readPlist` are a test's own. */
export async function verifyHardening({
  app,
  readFuses = async (binary) => require('@electron/fuses').getCurrentFuseWire(binary),
  readPlist = (file) => readFileSync(file, 'utf8'),
  readManifest = (file) => readFileSync(file),
  log = () => {},
}) {
  const failures = [];
  const passed = [];
  try {
    const problems = fusesProblems(await readFuses(binaryOf(app)));
    if (problems.length) failures.push(...problems.map((p) => `fuse: ${p}`));
    else passed.push('the fuses are as Tars ships them');
  } catch (err) {
    failures.push(`could not read the fuses of ${binaryOf(app)}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const plist = readPlist(join(app, 'Contents', 'Info.plist'));
    const problems = integrityProblems(plist);
    if (problems.length) failures.push(...problems);
    else passed.push('Info.plist carries the archive\'s SHA256 integrity');
    let manifest = null;
    try { manifest = readManifest(join(app, 'Contents', 'Resources', 'unpacked-manifest.json')); } catch { /* none */ }
    const anchored = anchorProblems(plist, manifest);
    if (anchored.length) failures.push(...anchored);
    else passed.push('Info.plist names the manifest of the unpacked files');
  } catch (err) {
    failures.push(`could not read Info.plist: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const line of passed) log(line);
  return { ok: failures.length === 0, failures, passed };
}

async function cli([command, app]) {
  if (command === 'verify' && app) {
    const r = await verifyHardening({ app, log: (l) => console.log(`ok: ${l}`) });
    for (const f of r.failures) console.error(`FAIL: ${f}`);
    return r.ok ? 0 : 1;
  }
  console.error('usage: node scripts/packaged-hardening.mjs verify <Tars.app>');
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMain) cli(process.argv.slice(2)).then((code) => process.exit(code));
