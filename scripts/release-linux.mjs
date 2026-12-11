#!/usr/bin/env node
/**
 * `npm run release:linux`: the Linux half of a release, added to the release `npm run release` has published, built
 * on the team's Linux VM (x64; arm64 later), as `npm run release:win` is built on the Windows machine. Never through
 * GitHub Actions, which is off on the repository and stays off (the Audit's NO-MERGE on #431, reports/audit-431.md).
 *
 *   npm run release:linux -- --dry-run   the checks, the artifacts of this version if built; nothing else
 *   npm run release:linux                build the AppImage and add it, then latest-linux.yml, to v<version>
 *
 * In this order, stopping at the first thing that is not as it should be:
 *   1. this is Linux; HEAD is origin/main after a fetch, the tracked tree is clean, the electron installed is the one
 *      locked; and on GitHub, v<version> is released, its tag is on HEAD, it is the latest release, and it carries
 *      none of the Linux files yet (release-win.mjs's checks, for these files);
 *   2. the build: `npm run build:renderer`, the main process, the MCP bundles package.json ships, then electron-builder
 *      --linux AppImage --x64 with the Windows build's config (package.json build, leaving out what the app never
 *      loads), never publishing by itself (no CI, GH_TOKEN, GITHUB_TOKEN; --publish never), and rebuilding nothing:
 *      the native modules are N-API (builderArgs);
 *   3. the artifacts: latest-linux.yml names this version and the AppImage with its size, sha512 and the size of the
 *      block map electron-builder appends to it (what makes an update a difference), the app says this version, feeds
 *      from build.publish, and has node-pty's pty.node (never Windows' conpty.node), better-sqlite3's binary, the hooks
 *      and every MCP bundle unpacked;
 *   4. GitHub asked again, then gh release upload: the AppImage, then latest-linux.yml, never over a file there;
 *   5. what GitHub serves is read back, as release:win does.
 *
 * A Linux update is unsigned: electron-updater 6.8.9 checks no AppImage signature and latest-linux.yml is not signed,
 * so it rests on the GitHub account and HTTPS alone, as a Windows update does (reports/hot-reload/AUDIT.md section 3).
 *
 * Tested in __tests__/scripts/release-linux.test.ts.
 */
import { mkdirSync, openSync, readSync, closeSync, existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { npmCommand } from './npm-command.mjs';
import { publishRepo, run } from './prune-releases.mjs';
import { parseLatestMac, Refusal } from './release.mjs';
import {
  buildEnv, checkCheckout, checkRelease, readAsarFile, readBack, runSteps, RELEASE_BRANCH, WINDOWS_EXCLUDED_FILES,
} from './release-win.mjs';

const ARCH = 'x64';
/** How electron-builder writes x64 in an AppImage's name (electron/platform/linux-artifact-arch.json, read by update-feed.ts). */
const APPIMAGE_ARCH = JSON.parse(readFileSync(new URL('../electron/platform/linux-artifact-arch.json', import.meta.url), 'utf8'));

export function parseArgs(argv) {
  const options = { dryRun: false };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else throw new Refusal(`unknown argument ${arg}: release:linux takes --dry-run and nothing else`);
  }
  return options;
}

/** The files electron-builder names from package.json build.linux.artifactName, and the x64 feed. */
export function artifactNames(pkg, version) {
  const pattern = pkg.build?.linux?.artifactName;
  if (!pattern) throw new Refusal('package.json build.linux.artifactName is not set: the AppImage would be named by electron-builder\'s default');
  const appImage = pattern.replace(/\$\{version\}/g, version).replace(/\$\{arch\}/g, APPIMAGE_ARCH[ARCH]).replace(/\$\{ext\}/g, 'AppImage');
  return { appImage, yml: 'latest-linux.yml' };
}

/**
 * electron-builder's arguments. npmRebuild off, as for Windows (release-win.mjs): better-sqlite3 ships an N-API prebuild
 * for linux-x64 and node-pty is N-API, built by npm ci, so Electron loads both as they are; a rebuild fetches
 * Electron's headers from the network, which the VM's proxy refused (run 20261211T122830Z-772721).
 */
export function builderArgs(configFile) {
  return ['--config', configFile, '--linux', 'AppImage', '--x64', '--publish', 'never', '-c.npmRebuild=false'];
}

/** Where the Linux config is written, in the ignored build/. */
export const LINUX_CONFIG_FILE = join('build', 'electron-builder-linux.json');

/** package.json build with what the app never loads left out, as the Windows build does; the Windows prebuilds too. */
export function linuxBuilderConfig(pkg) {
  return {
    ...pkg.build,
    files: [
      ...(pkg.build.files ?? []),
      ...WINDOWS_EXCLUDED_FILES.filter(p => !p.includes('better-sqlite3/prebuilds')),
      '!node_modules/better-sqlite3/prebuilds/{darwin,win32}-*',
      '!node_modules/node-pty/prebuilds/win32-*/**',
    ],
  };
}

function mcpDirs(pkg) {
  return (pkg.build?.extraResources ?? []).map(e => e.from).filter(from => /^mcp-/.test(from));
}

/** Step 2's commands, each an argv, never a shell string. */
export function buildSteps(root, { npmCommand: findNpm = npmCommand } = {}) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const resolve = id => {
    try {
      return createRequire(join(root, 'package.json')).resolve(id);
    } catch {
      return join(root, 'node_modules', ...id.split('/'));
    }
  };
  const npm = (args, cwd, label) => {
    try {
      return { label, cwd, ...findNpm('npm', args) };
    } catch (err) {
      throw new Refusal(err.message);
    }
  };
  return [
    npm(['run', 'build:renderer'], root, 'npm run build:renderer'),
    { label: 'tsc -p electron/tsconfig.json', cwd: root, command: process.execPath, args: [resolve('typescript/bin/tsc'), '-p', join('electron', 'tsconfig.json')] },
    ...mcpDirs(pkg).flatMap(mcp => [
      npm(['install'], join(root, mcp), `${mcp}: npm install`),
      npm(['run', 'build'], join(root, mcp), `${mcp}: npm run build`),
    ]),
    { label: `electron-builder ${builderArgs(LINUX_CONFIG_FILE).join(' ')}`, cwd: root, command: process.execPath, args: [resolve('electron-builder/cli.js'), ...builderArgs(join(root, LINUX_CONFIG_FILE))] },
  ];
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => join(e.parentPath ?? e.path, e.name));
}

function sha512Base64(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64');
}

/**
 * The block map electron-builder appends to an AppImage: the map in raw deflate (differentialUpdateInfoBuilder.js
 * appendBlockmap), then its length on 4 bytes, big-endian. AppImageUpdater reads it from the end of the file, by the
 * blockMapSize latest-linux.yml gives, with inflateRawSync.
 */
function appendedBlockMap(file, size) {
  const fd = openSync(file, 'r');
  try {
    const tail = Buffer.alloc(4);
    if (size < 4 || readSync(fd, tail, 0, 4, size - 4) !== 4) return undefined;
    const length = tail.readUInt32BE(0);
    if (length === 0 || length > size - 4) return undefined;
    const body = Buffer.alloc(length);
    readSync(fd, body, 0, length, size - 4 - length);
    try {
      return { length, map: JSON.parse(inflateRawSync(body).toString('utf8')) };
    } catch {
      return undefined;
    }
  } finally {
    closeSync(fd);
  }
}

/** Step 3. Returns the files the release gets, in the order they are uploaded. */
export async function verifyLinuxArtifacts(releaseDir, version, { repo, pkg }) {
  const names = artifactNames(pkg, version);
  const yml = join(releaseDir, names.yml);
  if (!existsSync(yml)) throw new Refusal(`${yml} does not exist`);
  const manifest = parseLatestMac(readFileSync(yml, 'utf8'));
  if (manifest.version !== version) throw new Refusal(`${names.yml} is for ${manifest.version}, not ${version}`);
  const entry = manifest.files.length === 1 ? manifest.files[0] : undefined;
  if (entry?.url !== names.appImage) throw new Refusal(`${names.yml} does not name exactly ${names.appImage}`);
  const appImage = join(releaseDir, names.appImage);
  if (!existsSync(appImage)) throw new Refusal(`${appImage} is named in ${names.yml} and does not exist`);
  const { size } = statSync(appImage);
  if (Number(entry.size) !== size) throw new Refusal(`${names.yml} gives ${names.appImage} ${entry.size} bytes, the file has ${size}`);
  if (entry.sha512 !== sha512Base64(appImage)) throw new Refusal(`the sha512 in ${names.yml} is not that of ${names.appImage}`);
  if (manifest.path !== names.appImage || manifest.sha512 !== entry.sha512) {
    throw new Refusal(`the top-level path and sha512 of ${names.yml} are not those of the AppImage`);
  }
  if (!entry.blockMapSize) throw new Refusal(`${names.yml} gives ${names.appImage} no blockMapSize: every Linux update would be downloaded whole`);
  const appended = appendedBlockMap(appImage, size);
  const covered = appended?.map?.files?.[0]?.sizes?.reduce((a, b) => a + b, 0);
  if (!appended || appended.length !== Number(entry.blockMapSize) || covered !== size - 4 - appended.length) {
    throw new Refusal(`the block map appended to ${names.appImage} is not the one ${names.yml} names`);
  }

  const resources = join(releaseDir, 'linux-unpacked', 'resources');
  const feed = existsSync(join(resources, 'app-update.yml'))
    ? Object.fromEntries(readFileSync(join(resources, 'app-update.yml'), 'utf8').split('\n')
      .map(line => /^(\w+):\s*(.*)$/.exec(line.trim())).filter(Boolean).map(m => [m[1], m[2].replace(/^['"]|['"]$/g, '')]))
    : {};
  if (feed.provider !== 'github' || `${feed.owner}/${feed.repo}` !== repo) {
    throw new Refusal(`resources/app-update.yml feeds ${feed.provider ?? 'nothing'} ${feed.owner}/${feed.repo}, not github ${repo}`);
  }
  const shown = JSON.parse(readAsarFile(join(resources, 'app.asar'), 'package.json').toString('utf8')).version;
  if (shown !== version) throw new Refusal(`the built app says ${shown}, not ${version}`);

  const unpacked = join(resources, 'app.asar.unpacked');
  const pty = filesUnder(join(unpacked, 'node_modules', 'node-pty'));
  if (!pty.some(f => basename(f) === 'pty.node')) throw new Refusal('node-pty in app.asar.unpacked has no pty.node: no terminal can start');
  if (pty.some(f => basename(f) === 'conpty.node')) throw new Refusal('node-pty in app.asar.unpacked carries the Windows conpty.node: not a Linux build');
  const sqlite = filesUnder(join(unpacked, 'node_modules', 'better-sqlite3'));
  if (!sqlite.some(f => [`linux-${ARCH}.node`, 'better_sqlite3.node'].includes(basename(f)))) {
    throw new Refusal('better-sqlite3 in app.asar.unpacked has no Linux binary');
  }
  if (!existsSync(join(unpacked, 'hooks'))) throw new Refusal('hooks/ is not in app.asar.unpacked: the agents\' hooks cannot run');
  for (const e of pkg.build.extraResources ?? []) {
    if (!(e.filter ?? []).includes('dist/bundle.js')) continue;
    if (!existsSync(join(resources, e.to, 'dist', 'bundle.js'))) throw new Refusal(`resources/${e.to}/dist/bundle.js is missing: that MCP server cannot start`);
  }
  return { appImage, yml };
}

function builtVersion(releaseDir) {
  const yml = join(releaseDir, 'latest-linux.yml');
  return existsSync(yml) ? parseLatestMac(readFileSync(yml, 'utf8')).version : undefined;
}

export async function main(argv = process.argv.slice(2), {
  cwd = process.cwd(), log = console.log, build = runSteps, npmCommand: findNpm = npmCommand, platform = process.platform,
} = {}) {
  try {
    if (platform !== 'linux') throw new Refusal(`release:linux builds on Linux only (the team's VM), and this is ${platform}`);
    const { dryRun } = parseArgs(argv);
    const toplevel = await run('git', ['rev-parse', '--show-toplevel'], { cwd });
    if (toplevel.code !== 0) throw new Refusal(`${cwd} is not inside a git checkout`);
    const root = toplevel.stdout.trim();
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const version = pkg.version;
    let repo;
    try {
      repo = publishRepo(root);
    } catch (err) {
      throw new Refusal(err.message);
    }
    const names = artifactNames(pkg, version);
    log(`release:linux: the Linux build of v${version}, added to its release on ${repo}, from ${root}${dryRun ? ', dry run' : ''}`);

    const { head, electron } = await checkCheckout(root);
    await checkRelease({ repo, version, head, names, platformName: 'Linux' });
    log(`1. checks passed: HEAD ${head.slice(0, 7)} is origin/${RELEASE_BRANCH}, tracked tree clean, electron ${electron} installed as locked, v${version} released on that commit, the latest release, without the Linux files`);

    const releaseDir = join(root, 'release');
    if (dryRun) {
      log('2. would build for Linux, without CI, GH_TOKEN or GITHUB_TOKEN:');
      for (const step of buildSteps(root, { npmCommand: findNpm })) log(`   ${step.label}`);
    } else {
      log('2. build for Linux, without CI, GH_TOKEN or GITHUB_TOKEN:');
      const steps = buildSteps(root, { npmCommand: findNpm });
      mkdirSync(join(root, 'build'), { recursive: true });
      writeFileSync(join(root, LINUX_CONFIG_FILE), `${JSON.stringify(linuxBuilderConfig(pkg), null, 2)}\n`);
      await build(steps, { root, env: buildEnv(process.env), log });
    }

    let artifacts;
    const built = builtVersion(releaseDir);
    if (dryRun && built !== version) {
      log(built
        ? `3. ${releaseDir} holds the Linux build of ${built}: would check the artifacts of ${version} once built`
        : `3. no Linux build in ${releaseDir} yet: would check the artifacts once built`);
    } else {
      artifacts = await verifyLinuxArtifacts(releaseDir, version, { repo, pkg });
      log(`3. artifacts checked: ${basename(artifacts.appImage)} and latest-linux.yml agree, its block map is appended, the app says ${version}, feeds from ${repo}, and its native modules, hooks and MCP bundles are unpacked`);
    }

    const fileOf = name => (artifacts ? artifacts[name] : join(releaseDir, names[name]));
    const first = ['release', 'upload', `v${version}`, fileOf('appImage'), '--repo', repo];
    const last = ['release', 'upload', `v${version}`, fileOf('yml'), '--repo', repo];
    if (dryRun) {
      log(`4. would run gh ${first.join(' ')}, then gh ${last.join(' ')}`);
      log(`5. would check that v${version} still points at ${head.slice(0, 7)}, that each Linux asset's digest is the local file's, that the served latest-linux.yml is this one, and that /releases/latest is still v${version}`);
      return 0;
    }

    await checkRelease({ repo, version, head, names, platformName: 'Linux' });
    for (const args of [first, last]) {
      const uploaded = await run('gh', args);
      if (uploaded.code !== 0) throw new Refusal(`gh ${args.slice(0, 3).join(' ')} failed: ${(uploaded.stderr ?? '').trim().split('\n')[0]}`);
    }
    log(`4. uploaded ${basename(artifacts.appImage)}, then ${basename(artifacts.yml)} to v${version}`);

    await readBack({ repo, version, head, files: [artifacts.appImage, artifacts.yml], yml: artifacts.yml });
    log('5. GitHub serves exactly what was built');
    log(`   ${artifacts.appImage}`);
    log(`   https://github.com/${repo}/releases/tag/v${version}`);
    return 0;
  } catch (err) {
    if (err instanceof Refusal) {
      log(`release:linux: stopped. ${err.message}`);
      return 1;
    }
    throw err;
  }
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().then(code => process.exit(code));
}
