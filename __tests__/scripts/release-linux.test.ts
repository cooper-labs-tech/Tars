import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { artifactNames, builderArgs, main, verifyLinuxArtifacts } from '../../scripts/release-linux.mjs';

/**
 * BAC-664, option A, part 3 (BAC-681): a Linux package that updates itself (AppImage, electron-updater's
 * AppImageUpdater, feed latest-linux.yml), built on the team's Linux VM and added to the same GitHub release as the
 * mac and Windows files, as release:win adds the Windows ones from the Windows machine. Never through GitHub Actions,
 * which is off on the repository (the Audit's NO-MERGE on #431, reports/audit-431.md). What #431 got right is kept:
 * its feed choice per platform (update-feed.test.ts) and its checks of each artefact.
 *
 * What the Audit said (reports/hot-reload/AUDIT.md, section 3): electron-updater 6.8.9 checks no AppImage signature
 * and latest-linux.yml is not signed, so a Linux update rests on the GitHub account and HTTPS alone, as Windows does;
 * and an AppImage mounts at a new path on every run, which the MCP servers' start (~/.tars/bin/tars-mcp-node,
 * process.resourcesPath) has to survive: measured on the VM before it is promised (audit-431.md section 2).
 *
 * Every way it can fail, written before the code (ed6a6b2d28):
 * L1. The build has no AppImage, no latest-linux.yml, or a latest-linux.yml whose version, size or sha512 is not the
 *     AppImage's; or the unpacked app says another version, feeds from another repository, has no pty.node, carries
 *     the Windows conpty.node, has no better-sqlite3 binary, no hooks or an MCP bundle missing; and it is published.
 * L2. The AppImage's block map, which electron-builder appends to the file and names by its size in
 *     latest-linux.yml, is missing or not its own, so every Linux update is whole (as B1, B2 of release.test.ts).
 * L3. The Linux files are added to a release of another version or another commit, or before the mac release exists,
 *     or over files already there.
 * L4. latest-linux.yml is uploaded before the AppImage, so an updater reads a manifest whose file is not there yet.
 * L5. What GitHub serves is not what was built (digests, the manifest byte for byte), and it reads back as good.
 * L6. The release runs anywhere but Linux, or from a tree that is not origin/main.
 * L7. The packaged app feeds from another repository than build.publish, or the GitHub-API fallback (update-feed.ts)
 *     offers a Linux user a file that is not the AppImage (update-feed.test.ts).
 * L8. A packaged AppImage starts its MCP servers, its hooks or tars-slot from the previous run's mount path, or not
 *     at all (the measured run on the VM, audit-431.md section 2).
 */

const ROOT = path.join(__dirname, '..', '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const REPO = `${PKG.build.publish.owner}/${PKG.build.publish.repo}`;
const VERSION = '9.1.2';
const MCPS = (PKG.build.extraResources as Array<{ from: string; to: string; filter?: string[] }>)
  .filter(e => (e.filter ?? []).includes('dist/bundle.js')).map(e => e.to);
const BLOCKMAP_MODULE = createRequire(import.meta.url).resolve('app-builder-lib/out/targets/blockmap/blockmap');

/** An asar with these files, in the format @electron/asar writes (as release-win.test.ts lays one out). */
function writeAsar(file: string, files: Record<string, string>) {
  type Node = { files?: Record<string, Node>; size?: number; offset?: string };
  const header: Node = { files: {} };
  const bodies: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content);
    const parts = name.split('/');
    let dir = header;
    for (const part of parts.slice(0, -1)) dir = (dir.files![part] ??= { files: {} });
    dir.files![parts.at(-1)!] = { size: body.length, offset: String(offset) };
    bodies.push(body);
    offset += body.length;
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = Math.ceil(json.length / 4) * 4;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(pickle.length, 4);
  fs.writeFileSync(file, Buffer.concat([size, pickle, ...bodies]));
}

/**
 * electron-builder's own blockmap, appended to the file as it does for an AppImage (differentialUpdateInfoBuilder.js
 * appendBlockmap: raw deflate, which AppImageUpdater reads back with inflateRawSync): { size, sha512, blockMapSize }.
 * It was gzip here until the first real build on the VM (run 20261211T125839Z-3962ac) showed otherwise.
 */
function appendBlockMap(file: string): { size: number; sha512: string; blockMapSize: number } {
  const out = execFileSync(process.execPath, ['-e',
    'require(process.argv[1]).buildBlockMap(process.argv[2], "deflate").then(i => process.stdout.write(JSON.stringify(i)))',
    BLOCKMAP_MODULE, file], { encoding: 'utf8' });
  return JSON.parse(out);
}

type Breakage = {
  noAppImage?: boolean; ymlVersion?: string; wrongSize?: boolean; wrongSha?: boolean; noBlockMap?: boolean;
  wrongBlockMapSize?: boolean; appVersion?: string; feedOwner?: string; noPty?: boolean; conpty?: boolean;
  noSqlite?: boolean; noHooks?: boolean; noMcp?: string;
  /** better-sqlite3 as npm ci leaves it on Linux: its N-API prebuild, prebuilds/linux-x64.node, with no build/. */
  sqlitePrebuild?: boolean;
};

function linuxBuild(releaseDir: string, version: string, broken: Breakage = {}) {
  const names = artifactNames(PKG, version);
  fs.mkdirSync(releaseDir, { recursive: true });
  const appImage = path.join(releaseDir, names.appImage);
  fs.writeFileSync(appImage, `AppImage of ${version} `.repeat(200));
  const info = broken.noBlockMap
    ? { size: fs.statSync(appImage).size, sha512: '', blockMapSize: 0 }
    : appendBlockMap(appImage);
  if (broken.noBlockMap) info.sha512 = execFileSync(process.execPath, ['-e',
    'process.stdout.write(require("crypto").createHash("sha512").update(require("fs").readFileSync(process.argv[1])).digest("base64"))', appImage], { encoding: 'utf8' });
  const sha = broken.wrongSha ? 'b3RoZXI=' : info.sha512;
  fs.writeFileSync(path.join(releaseDir, names.yml), [
    `version: ${broken.ymlVersion ?? version}`,
    'files:',
    `  - url: ${names.appImage}`,
    `    sha512: ${sha}`,
    `    size: ${broken.wrongSize ? info.size + 1 : info.size}`,
    ...(broken.noBlockMap ? [] : [`    blockMapSize: ${broken.wrongBlockMapSize ? info.blockMapSize + 1 : info.blockMapSize}`]),
    `path: ${names.appImage}`,
    `sha512: ${sha}`,
    "releaseDate: '2026-12-11T10:00:00.000Z'",
    '',
  ].join('\n'));
  if (broken.noAppImage) fs.rmSync(appImage);

  const res = path.join(releaseDir, 'linux-unpacked', 'resources');
  const unpacked = path.join(res, 'app.asar.unpacked');
  fs.mkdirSync(res, { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'linux-unpacked', 'tars'), 'elf');
  fs.writeFileSync(path.join(res, 'app-update.yml'),
    `owner: ${broken.feedOwner ?? PKG.build.publish.owner}\nrepo: ${PKG.build.publish.repo}\nprovider: github\nupdaterCacheDirName: tars-updater\n`);
  writeAsar(path.join(res, 'app.asar'), { 'package.json': JSON.stringify({ name: 'tars', version: broken.appVersion ?? version }) });
  const put = (rel: string) => {
    fs.mkdirSync(path.dirname(path.join(unpacked, rel)), { recursive: true });
    fs.writeFileSync(path.join(unpacked, rel), 'x');
  };
  if (!broken.noPty) put('node_modules/node-pty/build/Release/pty.node');
  if (broken.conpty) put('node_modules/node-pty/build/Release/conpty.node');
  if (!broken.noSqlite) put(broken.sqlitePrebuild ? 'node_modules/better-sqlite3/prebuilds/linux-x64.node' : 'node_modules/better-sqlite3/build/Release/better_sqlite3.node');
  if (!broken.noHooks) put('hooks/session-start.sh');
  for (const mcp of MCPS) {
    if (mcp === broken.noMcp) continue;
    fs.mkdirSync(path.join(res, mcp, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(res, mcp, 'dist', 'bundle.js'), '//');
  }
  return names;
}

describe('the Linux build it checks', () => {
  let dir: string;
  const verify = () => verifyLinuxArtifacts(dir, VERSION, { repo: REPO, pkg: PKG });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-release-linux-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('names the x64 AppImage as electron-builder writes it, x86_64, and its feed latest-linux.yml', () => {
    expect(artifactNames(PKG, VERSION)).toEqual({ appImage: `Tars-${VERSION}-x86_64.AppImage`, yml: 'latest-linux.yml' });
  });

  // npmRebuild off, as for Windows: better-sqlite3 ships an N-API prebuild for linux-x64 and node-pty is N-API, built by
  // npm ci; a rebuild fetches Electron's headers, which the VM's proxy refused (run 20261211T122830Z-772721).
  it('builds the AppImage for x64 with electron-builder, never publishing by itself, nothing rebuilt', () => {
    expect(builderArgs('/c.json')).toEqual(['--config', '/c.json', '--linux', 'AppImage', '--x64', '--publish', 'never', '-c.npmRebuild=false']);
  });

  it('accepts the build as the harness lays it out, so each refusal below is its own check', async () => {
    const names = linuxBuild(dir, VERSION);
    await expect(verify()).resolves.toEqual({ appImage: path.join(dir, names.appImage), yml: path.join(dir, names.yml) });
  });

  it.each<[string, Breakage, string | RegExp]>([
    ['no AppImage', { noAppImage: true }, /Tars-9\.1\.2-x86_64\.AppImage is named in latest-linux\.yml and does not exist/],
    ['a feed of another version', { ymlVersion: '9.1.1' }, 'latest-linux.yml is for 9.1.1, not 9.1.2'],
    ['a size that is not the file', { wrongSize: true }, /latest-linux\.yml gives Tars-9\.1\.2-x86_64\.AppImage \d+ bytes, the file has \d+/],
    ['a sha512 that is not the file', { wrongSha: true }, 'the sha512 in latest-linux.yml is not that of Tars-9.1.2-x86_64.AppImage'],
    ['an app of another version', { appVersion: '9.1.1' }, 'the built app says 9.1.1, not 9.1.2'],
    ['a feed of another repository', { feedOwner: 'someone' }, /resources\/app-update\.yml feeds github someone\//],
    ['no pty.node', { noPty: true }, 'node-pty in app.asar.unpacked has no pty.node: no terminal can start'],
    ["Windows' conpty.node", { conpty: true }, 'node-pty in app.asar.unpacked carries the Windows conpty.node: not a Linux build'],
    ['no better-sqlite3 binary', { noSqlite: true }, 'better-sqlite3 in app.asar.unpacked has no Linux binary'],
    ['no hooks', { noHooks: true }, "hooks/ is not in app.asar.unpacked: the agents' hooks cannot run"],
  ])('L1. refuses %s', async (_, broken, refusal) => {
    linuxBuild(dir, VERSION, broken);
    await expect(verify()).rejects.toThrow(refusal);
  });

  it('accepts better-sqlite3\'s own N-API prebuild for linux-x64, which Electron loads as it is', async () => {
    const names = linuxBuild(dir, VERSION, { sqlitePrebuild: true });
    await expect(verify()).resolves.toEqual({ appImage: path.join(dir, names.appImage), yml: path.join(dir, names.yml) });
  });

  it('L1. refuses an MCP bundle missing', async () => {
    linuxBuild(dir, VERSION, { noMcp: MCPS[0] });
    await expect(verify()).rejects.toThrow(`resources/${MCPS[0]}/dist/bundle.js is missing: that MCP server cannot start`);
  });

  it('L2. refuses an AppImage with no block map: every update would be downloaded whole', async () => {
    linuxBuild(dir, VERSION, { noBlockMap: true });
    await expect(verify()).rejects.toThrow('latest-linux.yml gives Tars-9.1.2-x86_64.AppImage no blockMapSize: every Linux update would be downloaded whole');
  });

  it('L2. refuses a block map size that is not the one appended to the AppImage', async () => {
    linuxBuild(dir, VERSION, { wrongBlockMapSize: true });
    await expect(verify()).rejects.toThrow('the block map appended to Tars-9.1.2-x86_64.AppImage is not the one latest-linux.yml names');
  });
});

describe('where it runs', () => {
  it('L6. refuses to run anywhere but Linux, before it reads anything', async () => {
    const lines: string[] = [];
    const code = await main([], { cwd: os.tmpdir(), log: (l: string) => lines.push(l), platform: 'darwin' });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('release:linux builds on Linux only (the team\'s VM), and this is darwin');
  });
});

describe('npm run release:linux against GitHub (next, with fake-gh as release-win.test.ts drives it)', () => {
  it.todo('L3. adds its files only to the release of this version on this commit, after the mac release, over nothing');
  it.todo('L4. uploads the AppImage first and latest-linux.yml last');
  it.todo('L5. stops when GitHub serves other bytes than were built');
  it.todo('L6. refuses a HEAD that is not origin/main, or a tree that is not clean');
  it.todo('L8. the measured run on the VM: two starts, the MCP servers, the hooks and tars-slot after the second');
});
