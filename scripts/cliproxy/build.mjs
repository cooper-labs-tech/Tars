#!/usr/bin/env node
/**
 * Builds the proxy Tars ships (CLIProxyAPI, scripts/cliproxy/pin.json) from its pinned source with Tars's patch
 * (scripts/cliproxy/tars.patch), never by re-signing a binary Tars did not build (the CLIProxyAPI plan, 2.2, PR 1).
 *
 *   node scripts/cliproxy/build.mjs --src <checkout of the pinned commit> --toolchain <folder holding the pinned Go archive>
 *     --work <a folder of its own> --out <where the binaries go> [--online] [--release]
 *
 * - The Go toolchain is the pin's archive, its sha256 checked at each use and extracted afresh from the checked bytes.
 * - Go runs fenced: HOME, GOPATH and GOCACHE in --work, GOTOOLCHAIN=local, GOFLAGS=-mod=readonly, and GOPROXY=off for
 *   every step but `go mod download`, which runs only with --online. `go mod verify` runs before anything is built.
 * - The source must be the pin's commit with no change of its own; the patch must apply whole.
 * - The patch's own Go tests run (with the `tarstest` tag, the seam that points the usage route at a local stand-in).
 * - The release binaries are built without that tag, `-trimpath -ldflags "-s -w"`, CGO off, for every target. The host's
 *   release binary is checked against a witness built with the tag and the same flags: `go version -m` names no
 *   `tarstest`, and the binary holds neither the seam file's name nor its literals; the witness must show all three.
 * - Each target's binary gets its third-party notice beside it, as NOTICE (scripts/cliproxy/notice.mjs): generated from
 *   its own `go version -m` and the build's module cache, and the build refuses a module whose licence it cannot find.
 * - It signs nothing. --release (release artefacts, which electron-builder signs) runs only inside `npm run release`
 *   with a signing identity present; an agent's build is a bench build.
 * Refusals throw BuildRefused, with why; the command prints it and exits 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeNotice, NoticeRefused } from './notice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export class BuildRefused extends Error {
  constructor(message) { super(message); this.name = 'BuildRefused'; }
}
const refuse = message => { throw new BuildRefused(message); };

export function loadPin(file = path.join(HERE, 'pin.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** The pin's toolchain archive for the host the build runs on; the proxy is built on macOS or Linux. */
export function hostArchive(pin, platform = process.platform, arch = process.arch) {
  const archive = pin.go.archives[`${platform}-${arch}`];
  if (!archive) refuse(`no pinned Go toolchain for this host (${platform}-${arch}): the proxy is built on macOS or Linux, arm64 or x64`);
  return archive;
}

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * The toolchain's GOROOT, extracted afresh into `into` from the archive's bytes once their sha256 is the pin's. Checked
 * at each use, so an archive changed since an earlier use is refused, and an earlier extraction is never reused.
 */
export function verifiedToolchain({ archive, sha256: want, into }) {
  if (!fs.existsSync(archive)) refuse(`the toolchain archive ${archive} is not there`);
  const bytes = fs.readFileSync(archive);
  const got = sha256(bytes);
  if (got !== want) refuse(`the toolchain archive's sha256 is ${got}, the pin says ${want}`);
  fs.rmSync(into, { recursive: true, force: true });
  fs.mkdirSync(into, { recursive: true });
  // Extracted from the bytes just checked, not from the file again.
  const checked = path.join(into, '.checked-archive.tar.gz');
  fs.writeFileSync(checked, bytes);
  execFileSync('tar', ['-xzf', checked, '-C', into]);
  fs.rmSync(checked);
  return path.join(into, 'go');
}

/**
 * Downloads the pinned toolchain archive into `into` (the owner's machine, --fetch). Written whole or not at all, and
 * used only through verifiedToolchain, which checks its sha256.
 */
export async function fetchToolchain({ url, file, into }) {
  fs.mkdirSync(into, { recursive: true });
  const target = path.join(into, file);
  let res;
  try {
    res = await fetch(new URL(file, url));
  } catch (err) {
    refuse(`the toolchain could not be downloaded from ${url}: ${err.message}`);
  }
  if (!res.ok) refuse(`the toolchain download answered ${res.status} for ${file}`);
  const part = `${target}.part`;
  fs.writeFileSync(part, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(part, target);
  return target;
}

/** Clones the pinned repository at its tag into `into` (the owner's machine, --fetch), refused if the tag names another commit. */
export function fetchSource({ repository, tag, commit, into }) {
  fs.rmSync(into, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--branch', tag, '--depth', '1', repository, into], { stdio: ['ignore', 'pipe', 'pipe'] });
  checkSource({ src: into, commit });
  return into;
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

/** The source is the pin's commit and has no change of its own. */
export function checkSource({ src, commit }) {
  const head = git(src, 'rev-parse', 'HEAD');
  if (head !== commit) refuse(`the source is at commit ${head}, the pin says ${commit}`);
  const changes = git(src, 'status', '--porcelain');
  if (changes) refuse(`the source has changes of its own:\n${changes}`);
}

/** Applies the patch whole, or refuses and leaves the source as it was. */
export function applyPatch({ src, patch }) {
  try {
    git(src, 'apply', '--check', patch);
  } catch (err) {
    refuse(`the patch does not apply cleanly: ${String(err.stderr ?? err.message).trim()}`);
  }
  git(src, 'apply', patch);
}

/**
 * The packages whose Go files the patch adds or changes, as `./dir`, sorted: the build runs their tests, not the whole
 * upstream suite (some of it reaches the network, and it is not the patch's to answer for).
 */
export function patchedPackages(patchText) {
  const dirs = new Set();
  for (const m of patchText.matchAll(/^\+\+\+ b\/(\S+\.go)$/gm)) dirs.add(`./${path.posix.dirname(m[1])}`);
  return [...dirs].sort();
}

/** Go's environment for the build: nothing of the caller's, everything Go writes in `dir`. */
export function goEnv({ goroot, dir, offline }) {
  return {
    PATH: [path.join(goroot, 'bin'), '/usr/bin', '/bin'].join(path.delimiter),
    HOME: path.join(dir, 'home'),
    GOROOT: goroot,
    GOPATH: path.join(dir, 'gopath'),
    GOMODCACHE: path.join(dir, 'gopath', 'pkg', 'mod'),
    GOCACHE: path.join(dir, 'gocache'),
    GOTOOLCHAIN: 'local',
    GOFLAGS: '-mod=readonly',
    GOTELEMETRY: 'off',
    CGO_ENABLED: '0',
    ...(offline ? { GOPROXY: 'off' } : {}),
  };
}

/** Refuses an environment that would let Go fetch a toolchain, rewrite go.mod or go.sum, or reach the network offline. */
export function assertSupplyChain(env, { offline }) {
  if (env.GOTOOLCHAIN !== 'local') refuse(`GOTOOLCHAIN is ${env.GOTOOLCHAIN}, not local: Go could fetch another toolchain itself`);
  const mods = (env.GOFLAGS ?? '').split(/\s+/).filter(f => f.startsWith('-mod='));
  if (mods.length !== 1 || mods[0] !== '-mod=readonly') refuse(`GOFLAGS is "${env.GOFLAGS}", without -mod=readonly alone: the build could rewrite go.mod or go.sum`);
  if (offline && env.GOPROXY !== 'off') refuse(`GOPROXY is ${env.GOPROXY}, not off, for an offline step`);
}

function runGo(go, args, { cwd, env }) {
  const [cmd, ...pre] = Array.isArray(go) ? go : [go];
  return execFileSync(cmd, [...pre, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

/** `go mod verify`: every module in the cache must match go.sum, or nothing is built. */
export function modVerify({ go, src, env }) {
  assertSupplyChain(env, { offline: env.GOPROXY === 'off' });
  try {
    runGo(go, ['mod', 'verify'], { cwd: src, env });
  } catch (err) {
    refuse(`go mod verify refused the module cache: ${String(err.stdout ?? '').trim()} ${String(err.stderr ?? '').trim()}`);
  }
}

/** One target's binary. A release build never carries the seam's tag, in its arguments or in GOFLAGS. */
export function buildTarget({ go, src, env, target, out, tags = [], release, version = 'dev', commit = 'none' }) {
  if (release && (tags.includes('tarstest') || /tarstest/.test(env.GOFLAGS ?? ''))) refuse('a release build asked for with the tarstest tag');
  assertSupplyChain(env, { offline: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  runGo(go, [
    'build', '-trimpath',
    `-ldflags=-s -w -X main.Version=${version} -X main.Commit=${commit}`,
    ...(tags.length ? ['-tags', tags.join(',')] : []),
    '-o', out, './cmd/server',
  ], { cwd: src, env: { ...env, GOOS: target.goos, GOARCH: target.goarch } });
  return out;
}

/** What a binary shows of the seam: its tag in `go version -m`, the seam file's name, the seam's literals. */
function seamIn(go, env, bin, seam) {
  let info;
  try {
    info = runGo(go, ['version', '-m', bin], { env });
  } catch {
    refuse(`go version -m could not read ${bin}: its build settings cannot be checked`);
  }
  if (!/^\s*build\t/m.test(info)) refuse(`go version -m shows no build settings for ${bin}`);
  const bytes = fs.readFileSync(bin);
  return {
    tag: info.includes(seam.tag ?? 'tarstest'),
    file: bytes.includes(Buffer.from(seam.file)),
    literals: seam.literals.filter(l => bytes.includes(Buffer.from(l))),
  };
}

/**
 * The release binary carries no seam (the Audit's P1 and P3): checked against the witness, the same build with the
 * tag, which must show all three or the check proves nothing.
 */
export function releaseSeamCheck({ go, env, release, witness, seam }) {
  const w = seamIn(go, env, witness, seam);
  if (!w.tag || !w.file || w.literals.length !== seam.literals.length) {
    refuse(`the witness proves nothing: tag ${w.tag}, seam file name ${w.file}, literals ${w.literals.length} of ${seam.literals.length}`);
  }
  const r = seamIn(go, env, release, seam);
  if (r.tag) refuse(`go version -m names ${seam.tag ?? 'tarstest'} on the release binary ${release}`);
  if (r.file) refuse(`the release binary holds the seam file's name, ${seam.file}`);
  if (r.literals.length) refuse(`the release binary holds the seam's literals: ${r.literals.join(', ')}`);
}

/** Whether the owner's Developer ID is there to sign with (macOS). Only asked inside `npm run release`. */
function developerIdPresent() {
  try {
    return /Developer ID Application/.test(execFileSync('security', ['find-identity', '-v', '-p', 'codesigning']).toString());
  } catch {
    return false;
  }
}

/** Release artefacts are made inside `npm run release` with a signing identity; a bench build asks for neither. */
export function refuseOutsideRelease({ release, lifecycle, hasIdentity = developerIdPresent }) {
  if (!release) return;
  if (lifecycle !== 'release') refuse('release artefacts are built inside npm run release only');
  if (!hasIdentity()) refuse('no signing identity: release artefacts are built where the owner signs them');
}

/**
 * Where a target's binary goes under `out`: named as electron-builder's `${os}-${arch}`, so that the extraResources
 * entry (`build/cliproxy/${os}-${arch}`, to `cliproxy/` in the app's resources) picks the packaged platform's own.
 */
export function outputDir(out, target) {
  return `${out}/${target.os}-${target.arch}`;
}

function argOf(args, name) {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

async function main(args) {
  const pin = loadPin();
  const release = args.includes('--release');
  const fetchAll = args.includes('--fetch');
  const online = fetchAll || args.includes('--online');
  const toolchainDir = argOf(args, '--toolchain');
  const work = argOf(args, '--work');
  const out = argOf(args, '--out');
  if ((!fetchAll && !argOf(args, '--src')) || !toolchainDir || !work || !out) {
    refuse('usage: build.mjs (--src <dir> | --fetch) --toolchain <dir> --work <dir> --out <dir> [--online] [--release]');
  }
  refuseOutsideRelease({ release, lifecycle: process.env.npm_lifecycle_event });

  const archive = hostArchive(pin);
  // --fetch (the owner's machine): the pinned archive and source are downloaded, then checked as any other.
  if (fetchAll && !fs.existsSync(path.join(toolchainDir, archive.file))) await fetchToolchain({ url: pin.go.url, file: archive.file, into: toolchainDir });
  const src0 = fetchAll ? fetchSource({ repository: pin.repository, tag: pin.tag, commit: pin.commit, into: path.join(work, 'fetched-src') }) : argOf(args, '--src');
  const goroot = verifiedToolchain({ archive: path.join(toolchainDir, archive.file), sha256: archive.sha256, into: path.join(work, 'toolchain') });
  checkSource({ src: src0, commit: pin.commit });
  // The patch goes on a clone of the checked source, never on the checkout given.
  const src = path.join(work, 'src');
  fs.rmSync(src, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--no-hardlinks', src0, src]);
  git(src, 'checkout', '-q', pin.commit);
  applyPatch({ src, patch: path.join(HERE, 'tars.patch') });

  const go = path.join(goroot, 'bin', 'go');
  if (online) {
    const env = goEnv({ goroot, dir: work, offline: false });
    assertSupplyChain(env, { offline: false });
    runGo(go, ['mod', 'download'], { cwd: src, env });
  }
  const env = goEnv({ goroot, dir: work, offline: true });
  modVerify({ go, src, env });
  // The patch's own tests: with the seam's tag (the usage route against its stand-in), and without it (the release's
  // fixed URL), in the packages the patch touches.
  const packages = patchedPackages(fs.readFileSync(path.join(HERE, 'tars.patch'), 'utf8'));
  runGo(go, ['test', '-count=1', '-tags', pin.seam.tag, ...packages], { cwd: src, env });
  runGo(go, ['test', '-count=1', ...packages], { cwd: src, env });

  const host = pin.targets.find(t => t.platform === process.platform && t.arch === process.arch);
  const built = [];
  for (const target of pin.targets) {
    const file = path.join(outputDir(out, target), target.binary);
    buildTarget({ go, src, env, target, out: file, release: true, version: pin.version, commit: pin.commit.slice(0, 8) });
    const notice = writeNotice({ go, env, bin: file, gomodcache: env.GOMODCACHE, goroot, src, pin });
    built.push({ target: `${target.os}-${target.arch}`, file, sha256: sha256(fs.readFileSync(file)), notice: { file: notice, sha256: sha256(fs.readFileSync(notice)) } });
  }
  if (host) {
    const witness = buildTarget({ go, src, env, target: host, out: path.join(work, 'witness', host.binary), tags: [pin.seam.tag], release: false, version: pin.version, commit: pin.commit.slice(0, 8) });
    releaseSeamCheck({ go, env, release: path.join(outputDir(out, host), host.binary), witness, seam: pin.seam });
  }
  fs.writeFileSync(path.join(out, 'built.json'), JSON.stringify({ version: pin.version, commit: pin.commit, release, built }, null, 2));
  console.log(JSON.stringify({ version: pin.version, built }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err instanceof BuildRefused || err instanceof NoticeRefused ? `[cliproxy build] refused: ${err.message}` : err);
    process.exit(1);
  });
}
