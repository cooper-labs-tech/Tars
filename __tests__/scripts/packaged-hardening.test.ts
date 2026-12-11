import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { EXPECTED_FUSES, anchorProblems, fusesProblems, integrityProblems, nativeProblems, verifyHardening } from '../../scripts/packaged-hardening.mjs';
import { minimatch } from 'minimatch';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const manifestTools = require('../../scripts/unpacked-manifest.cjs') as {
  packedFiles: (resources: string, build: Record<string, unknown>, platform?: string) => Map<string, string>;
  manifestText: (packed: Map<string, string>) => string;
  afterPack: (context: Record<string, unknown>, run?: (file: string, args: string[]) => unknown) => Promise<void>;
};

/**
 * The release gate reads back what makes a packaged Tars run only its own code, and the build checks its manifest of
 * the unpacked files (the Audit's H1, H2, H4 and H8 on #591).
 *
 * How it can fail, written before the code:
 * G1. A fuse in the built binary differs from what Tars ships and the gate passes: NODE_OPTIONS or --inspect on, the
 *     archive check or only-from-archive off, file:// privileges on; or RunAsNode off, which would stop every MCP server
 *     and tars-slot; a fuse removed or left to inherit counts as differing.
 * G2. Info.plist has no ElectronAsarIntegrity for Resources/app.asar, or not SHA256, or a hash that is not one, and the
 *     gate passes.
 * G3. A tool the gate needs cannot run (the binary missing, the plist unreadable) and the gate passes.
 * G4. The manifest misses a file packed outside the archive: a hook, a file of electron/resources, a file of a package
 *     smart unpack took out (better-sqlite3, node-pty, sharp's), an MCP bundle or its package.json, a file of the state
 *     mod; or it names a path the packaged app does not have (it must be relative to the resources folder).
 * G5. The same files do not always give the same manifest bytes, so its hash in Info.plist would not hold.
 * G6. On macOS, Info.plist does not name the manifest's hash (TarsUnpackedManifestSHA256) after packing, or names
 *     another; on Windows and Linux plutil is asked anyway.
 * G7. The release gate passes an app whose Info.plist names no manifest, names another, or that has none.
 * And from the Audit's NO-MERGE on #864 at 0cb65501c6 (M1), written before the fix:
 * G8. On macOS the manifest hashes Mach-O files (the native modules and their dylibs), which signing rewrites after
 *     afterPack: a signed build would find them changed and refuse to start. Their own signatures cover them there
 *     (sealed by the app's, checked at load by library validation). On Windows and Linux they stay in the manifest.
 * G9. The release gate never starts the signed app as itself (only as Node, where the guard does not run), so an app
 *     that would quit at start is published; or a start that cannot be tried passes.
 * And from the Audit's review of #729 (11/12), its two pieces not on main, written before the code:
 * G10. A package other than better-sqlite3 and node-pty carries native code in the built app (a new dependency's
 *     prebuilt binary, sharp's libvips, next's swc) and the gate passes: under library validation the release signs
 *     every binary with Tars's Team ID, so it would load in a Tars run as Node unnoticed. Or one of the two is missing
 *     and it passes, or the app's files cannot be read and it passes.
 * G11. The build packs the native code only Tars's build scripts use: sharp (scripts/sandbox-icon.mjs) and its
 *     @img/sharp-* binaries, and next's swc compiler. "!node_modules/@next/swc*" names the folder, not its files, so
 *     2.0.6 shipped next-swc.darwin-arm64.node, and sharp's .node and libvips beside it (read in /Applications/Tars.app
 *     on 11/12). G10 would refuse every release until they are out. The negations below, one matching the files inside
 *     each package, are #729's, measured there on a packed build (QA's pack-2: better-sqlite3 and node-pty alone).
 * (A first version hashed the project's files before packing; the first pack refused it: smart unpack had taken out
 * @img/sharp-*, which no rule of the project names. G4 to G6 replace its cases.)
 */

const TWO = ['better-sqlite3', 'node-pty'];
const ENABLE = 49;
const DISABLE = 48;
const wire = (overrides: Record<number, number> = {}) => {
  const w: Record<number, number> = { 0: ENABLE, 1: DISABLE, 2: DISABLE, 3: DISABLE, 4: ENABLE, 5: ENABLE, 6: DISABLE, 7: DISABLE };
  return { version: '1', ...w, ...overrides };
};

describe('G1. the fuses', () => {
  it('as Tars ships them: nothing to say', () => {
    expect(fusesProblems(wire())).toEqual([]);
  });
  it('each one that differs is named', () => {
    expect(fusesProblems(wire({ 2: ENABLE }))).toEqual(['EnableNodeOptionsEnvironmentVariable is on, expected off']);
    expect(fusesProblems(wire({ 3: ENABLE }))).toEqual(['EnableNodeCliInspectArguments is on, expected off']);
    expect(fusesProblems(wire({ 4: DISABLE }))).toEqual(['EnableEmbeddedAsarIntegrityValidation is off, expected on']);
    expect(fusesProblems(wire({ 5: DISABLE }))).toEqual(['OnlyLoadAppFromAsar is off, expected on']);
    expect(fusesProblems(wire({ 7: ENABLE }))).toEqual(['GrantFileProtocolExtraPrivileges is on, expected off']);
    expect(fusesProblems(wire({ 0: DISABLE }))).toEqual(['RunAsNode is off, expected on']);
  });
  it('a fuse removed or inheriting counts as differing', () => {
    expect(fusesProblems(wire({ 3: 114 }))).toEqual(['EnableNodeCliInspectArguments is removed, expected off']);
    expect(fusesProblems(wire({ 4: 144 }))).toEqual(['EnableEmbeddedAsarIntegrityValidation is inherit, expected on']);
  });
  it('the expectation is the one package.json gives electron-builder', () => {
    const fuses = JSON.parse(fs.readFileSync('package.json', 'utf8')).build.electronFuses;
    for (const [name, on] of Object.entries(EXPECTED_FUSES)) {
      const key = name.charAt(0).toLowerCase() + name.slice(1);
      expect(fuses[key], name).toBe(on);
    }
  });
});

const plist = (dict: string) => `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>xyz.cooperlabs.tars</string>${dict}</dict></plist>`;
const integrity = (algorithm: string, hash: string) => `<key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>${algorithm}</string><key>hash</key><string>${hash}</string></dict></dict>`;

describe('G2. the archive integrity in Info.plist', () => {
  it('present, SHA256, a hash: nothing to say', () => {
    expect(integrityProblems(plist(integrity('SHA256', 'a'.repeat(64))))).toEqual([]);
  });
  it('absent', () => {
    expect(integrityProblems(plist(''))).toEqual(['Info.plist has no ElectronAsarIntegrity for Resources/app.asar']);
  });
  it('another algorithm, or not a hash', () => {
    expect(integrityProblems(plist(integrity('MD5', 'a'.repeat(64))))).toEqual(['ElectronAsarIntegrity is MD5, expected SHA256']);
    expect(integrityProblems(plist(integrity('SHA256', 'nothex')))).toEqual(['ElectronAsarIntegrity holds no SHA256 hash']);
  });
});

describe('G3. a tool that cannot run fails the gate', () => {
  it('the binary or the plist unreadable', async () => {
    const r = await verifyHardening({ app: '/nowhere/Tars.app', readFuses: async () => { throw new Error('ENOENT'); }, readPlist: () => { throw new Error('ENOENT'); } });
    expect(r.ok).toBe(false);
    expect(r.failures.join(' ')).toMatch(/could not read the fuses/);
    expect(r.failures.join(' ')).toMatch(/could not read Info\.plist/);
  });
  it('all as shipped: passes', async () => {
    const manifest = Buffer.from('{"version":1,"files":{}}\n');
    const anchor = `<key>TarsUnpackedManifestSHA256</key><string>${createHash('sha256').update(manifest).digest('hex')}</string>`;
    const r = await verifyHardening({ app: '/x/Tars.app', readFuses: async () => wire(), readPlist: () => plist(integrity('SHA256', 'b'.repeat(64)) + anchor), readManifest: () => manifest, startApp: async () => ({ reachedApi: true, ms: 1 }), readNative: () => TWO });
    expect(r).toMatchObject({ ok: true, failures: [] });
  });
  it('a manifest Info.plist does not name fails the gate (sharpened after the mutation bench: h7 survived)', async () => {
    const r = await verifyHardening({ app: '/x/Tars.app', readFuses: async () => wire(), readPlist: () => plist(integrity('SHA256', 'b'.repeat(64))), readManifest: () => Buffer.from('{}'), startApp: async () => ({ reachedApi: true, ms: 1 }), readNative: () => TWO });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual(['Info.plist names no manifest of the unpacked files']);
  });
});

describe('G7. the manifest\'s anchor, read back by the gate', () => {
  const manifest = Buffer.from('{"version":1,"files":{"a":"b"}}\n');
  const hash = createHash('sha256').update(manifest).digest('hex');
  it('named and matching: nothing to say', () => {
    expect(anchorProblems(plist(`<key>TarsUnpackedManifestSHA256</key><string>${hash}</string>`), manifest)).toEqual([]);
  });
  it('not named, another one, or no manifest', () => {
    expect(anchorProblems(plist(''), manifest)).toEqual(['Info.plist names no manifest of the unpacked files']);
    expect(anchorProblems(plist(`<key>TarsUnpackedManifestSHA256</key><string>${'c'.repeat(64)}</string>`), manifest)).toEqual(['the manifest of the unpacked files is not the one Info.plist names']);
    expect(anchorProblems(plist(`<key>TarsUnpackedManifestSHA256</key><string>${hash}</string>`), null)).toEqual(['the app has no manifest of the unpacked files']);
  });
});

describe('G4 to G6. the manifest of what was packed outside the archive', () => {
  const build = JSON.parse(fs.readFileSync('package.json', 'utf8')).build;
  // A packed resources folder with one file of every kind, and Tars's own build config.
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-resources-'));
  const put = (rel: string, body = rel) => { const p = path.join(resources, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  for (const rel of ['app.asar', 'app.asar.unpacked/hooks/on-stop.sh', 'app.asar.unpacked/electron/resources/tars-slot.cjs',
    'app.asar.unpacked/node_modules/better-sqlite3/lib/index.js', 'app.asar.unpacked/node_modules/@img/sharp-darwin-arm64/index.cjs',
    'mcp-orchestrator/package.json', 'mcp-orchestrator/dist/bundle.js', 'mods/tars-state/index.mjs', 'icon.icns']) put(rel);
  const packed = manifestTools.packedFiles(resources, build);
  const keys = [...packed.keys()];

  it('G4. names every file packed outside the archive, relative to the resources folder, and nothing else', () => {
    expect(keys.sort()).toEqual([
      'app.asar.unpacked/electron/resources/tars-slot.cjs', 'app.asar.unpacked/hooks/on-stop.sh',
      'app.asar.unpacked/node_modules/@img/sharp-darwin-arm64/index.cjs', 'app.asar.unpacked/node_modules/better-sqlite3/lib/index.js',
      'mcp-orchestrator/dist/bundle.js', 'mcp-orchestrator/package.json', 'mods/tars-state/index.mjs',
    ]);
  });
  it('G5. the same files give the same bytes, keys sorted, each file\'s SHA256', () => {
    const text = manifestTools.manifestText(packed);
    expect(manifestTools.manifestText(new Map([...packed].reverse()))).toBe(text);
    const parsed = JSON.parse(text);
    expect(parsed.version).toBe(1);
    expect(parsed.files['app.asar.unpacked/hooks/on-stop.sh']).toBe(createHash('sha256').update('app.asar.unpacked/hooks/on-stop.sh').digest('hex'));
  });
  it('G6. after packing, the manifest is written, and on macOS Info.plist names its hash', async () => {
    const appOut = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-app-'));
    const res = path.join(appOut, 'Tars.app', 'Contents', 'Resources');
    fs.mkdirSync(path.join(res, 'app.asar.unpacked', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(res, 'app.asar.unpacked', 'hooks', 'a.sh'), 'a');
    const calls: Array<[string, string[]]> = [];
    const context = { appOutDir: appOut, electronPlatformName: 'darwin', packager: { appInfo: { productFilename: 'Tars' }, config: { extraResources: [] } } };
    await manifestTools.afterPack(context, (file, args) => { calls.push([file, args]); return ''; });
    const written = fs.readFileSync(path.join(res, 'unpacked-manifest.json'));
    expect(calls).toEqual([['plutil', ['-replace', 'TarsUnpackedManifestSHA256', '-string', createHash('sha256').update(written).digest('hex'), path.join(res, '..', 'Info.plist')]]]);

    const linuxOut = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-linux-'));
    fs.mkdirSync(path.join(linuxOut, 'resources'), { recursive: true });
    const none: unknown[] = [];
    await manifestTools.afterPack({ appOutDir: linuxOut, electronPlatformName: 'linux', packager: { appInfo: { productFilename: 'tars' }, config: {} } }, (...a) => { none.push(a); return ''; });
    expect(none).toEqual([]);
    expect(fs.existsSync(path.join(linuxOut, 'resources', 'unpacked-manifest.json'))).toBe(true);
  });
});

describe('G8. Mach-O files on macOS', () => {
  const build = { extraResources: [] };
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'packed-macho-'));
  const put = (rel: string, body: Buffer) => { const p = path.join(resources, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  put('app.asar.unpacked/node_modules/node-pty/build/Release/pty.node', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2, 3]));
  put('app.asar.unpacked/node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips.dylib', Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]));
  put('app.asar.unpacked/node_modules/node-pty/lib/index.js', Buffer.from('module.exports = 1;'));
  put('app.asar.unpacked/hooks/on-stop.sh', Buffer.from('#!/bin/sh\n'));
  it('macOS: left out, their signatures cover them; the rest kept', () => {
    expect([...manifestTools.packedFiles(resources, build, 'darwin').keys()].sort()).toEqual([
      'app.asar.unpacked/hooks/on-stop.sh', 'app.asar.unpacked/node_modules/node-pty/lib/index.js',
    ]);
  });
  it('Windows and Linux: kept, nothing signs them in place', () => {
    for (const platform of ['win32', 'linux']) expect(manifestTools.packedFiles(resources, build, platform).size).toBe(4);
  });
});

describe('G9. the gate starts the app as itself', () => {
  const manifest = Buffer.from('{"version":1,"files":{}}\n');
  const anchor = `<key>TarsUnpackedManifestSHA256</key><string>${createHash('sha256').update(manifest).digest('hex')}</string>`;
  const shipped = { app: '/x/Tars.app', readFuses: async () => wire(), readPlist: () => plist(integrity('SHA256', 'b'.repeat(64)) + anchor), readManifest: () => manifest, readNative: () => TWO };
  it('an app that quits at start fails the gate, saying why', async () => {
    const r = await verifyHardening({ ...shipped, startApp: async () => ({ reachedApi: false, why: 'it quit: changed: app.asar.unpacked/hooks/a.sh' }) });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual(['the app did not reach its API when started as itself: it quit: changed: app.asar.unpacked/hooks/a.sh']);
  });
  it('a start that cannot be tried fails the gate', async () => {
    const r = await verifyHardening({ ...shipped, startApp: async () => { throw new Error('spawn ENOENT'); } });
    expect(r.ok).toBe(false);
    expect(r.failures.join(' ')).toMatch(/could not start the app: spawn ENOENT/);
  });
  it('an app that reaches its API passes', async () => {
    const r = await verifyHardening({ ...shipped, startApp: async () => ({ reachedApi: true, ms: 4200 }) });
    expect(r).toMatchObject({ ok: true, failures: [] });
    expect(r.passed.join(' ')).toMatch(/reached its API/);
  });
});

describe('G10. the native code the built app carries', () => {
  it('only better-sqlite3 and node-pty: nothing to say', () => {
    expect(nativeProblems(TWO)).toEqual([]);
  });
  it('a third package is named, and fails the gate', async () => {
    expect(nativeProblems(['@img/sharp-darwin-arm64', 'better-sqlite3', 'node-pty'])).toEqual(['native code Tars does not load ships: @img/sharp-darwin-arm64']);
    const manifest = Buffer.from('{"version":1,"files":{}}\n');
    const anchor = `<key>TarsUnpackedManifestSHA256</key><string>${createHash('sha256').update(manifest).digest('hex')}</string>`;
    const r = await verifyHardening({
      app: '/x/Tars.app', readFuses: async () => wire(), readPlist: () => plist(integrity('SHA256', 'b'.repeat(64)) + anchor),
      readManifest: () => manifest, startApp: async () => ({ reachedApi: true, ms: 1 }), readNative: () => [...TWO, 'some-tool'],
    });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual(['native code Tars does not load ships: some-tool']);
  });
  it('one of the two missing fails', () => {
    expect(nativeProblems(['node-pty'])).toEqual(['better-sqlite3 carries no native code in the app: Tars cannot run without it']);
    expect(nativeProblems([])).toHaveLength(2);
  });
  it('an app whose files cannot be read fails the gate', async () => {
    const r = await verifyHardening({
      app: '/x/Tars.app', readFuses: async () => wire(), readPlist: () => { throw new Error('ENOENT'); },
      startApp: async () => ({ reachedApi: true, ms: 1 }), readNative: () => { throw new Error('ENOENT: app.asar'); },
    });
    expect(r.failures.join(' ')).toMatch(/could not read the app's native code: ENOENT: app\.asar/);
  });
  it('the real reading is the default: a folder that is no app fails, not passes', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'no-app-'));
    try {
      const r = await verifyHardening({ app: path.join(empty, 'Tars.app'), readFuses: async () => wire(), readPlist: () => '', startApp: async () => ({ reachedApi: true, ms: 1 }) });
      expect(r.failures.some(f => /native|better-sqlite3/.test(f))).toBe(true);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('G11. what the build packs of node_modules', () => {
  const files = (JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { build: { files: string[] } }).build.files;
  /** electron-builder's rule: the last pattern that matches a path decides, a negated one leaving it out. */
  const packed = (file: string) => {
    let inside = false;
    for (const pattern of files) {
      const negated = pattern.startsWith('!');
      if (minimatch(file, negated ? pattern.slice(1) : pattern, { dot: true })) inside = !negated;
    }
    return inside;
  };
  it('leaves out sharp, its @img binaries and next\'s swc, files and folders alike', () => {
    for (const file of [
      'node_modules/@next/swc-darwin-arm64/next-swc.darwin-arm64.node',
      'node_modules/@img/sharp-darwin-arm64/lib/sharp-darwin-arm64-0.35.5.node',
      'node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.7.dylib',
      'node_modules/sharp/lib/index.js',
    ]) expect([file, packed(file)]).toEqual([file, false]);
  });
  it('keeps the two Tars loads, and the rest of node_modules', () => {
    for (const file of [
      'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
      'node_modules/node-pty/build/Release/pty.node',
      'node_modules/node-pty/build/Release/spawn-helper',
      'node_modules/@slack/socket-mode/package.json',
      'electron/dist/main.js',
    ]) expect([file, packed(file)]).toEqual([file, true]);
  });
});
