import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
// @ts-expect-error: an .mjs script of the repo, no types
import * as build from '../../scripts/cliproxy/build.mjs';

/**
 * The proxy's build (scripts/cliproxy/build.mjs, the CLIProxyAPI plan's PR 1): Tars builds the proxy from the pinned
 * source with its patch, never re-signs a binary it did not build, and the release binary carries no test seam.
 *
 * How it fails, written before the code:
 *  1. A toolchain archive whose sha256 is not the pin's is used.
 *  2. A toolchain archive changed after an earlier good use is used again: the sha256 is checked at download only, or
 *     an earlier extraction is reused instead of extracting the checked archive afresh.
 *  3. The source is at another commit than the pin's, or has changes of its own, and is built.
 *  4. A patch that does not apply cleanly is applied in part, or the source is changed by the attempt.
 *  5. Go runs without GOTOOLCHAIN=local (it would fetch another toolchain itself), or without -mod=readonly in GOFLAGS
 *     (it would rewrite go.mod or go.sum), or an offline step without GOPROXY=off (the Audit's I-5).
 *  6. `go mod verify` fails, and the build goes on.
 *  7. A release build is made with the `tarstest` tag, in its arguments or in GOFLAGS (the Audit's P1).
 *  8. A release binary passes while `go version -m` names `tarstest`, or cannot be read, or the binary holds the seam
 *     file's name or one of the seam's literals (the Audit's P3).
 *  9. A witness, the same build with `tarstest`, that the checks do not catch on all three counts is taken as proof.
 * 10. Release artefacts are made outside `npm run release`, or without a signing identity; a bench build asks for one.
 * 11. On a host the pin has no toolchain for (Windows, an unknown arch), the build goes on instead of refusing cleanly.
 * 13. A fetched toolchain is used without its sha256 checked, or a failed download leaves a file that a later run takes.
 * 14. The source fetched at the pin's tag is built though the tag now names another commit.
 * 15. The build runs the whole upstream test suite (some of it reaches the network, and it is not the patch's to
 *     answer for) instead of the packages the patch touches, or misses one of them.
 * 12. The binary lands in the packaged app where the fuse check does not allow it, or a target's binary is left out of
 *     the package: the build's output folder, electron-builder's extraResources and scripts/native-binaries.mjs's
 *     allowed paths disagree.
 */

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cliproxy-build-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const sha = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const windows = process.platform === 'win32';

const SEAM = { file: 'tars_usage_seam_tarstest.go', literals: ['https://127.0.0.1:59999/api/oauth/usage', 'Tars Seam Test CA'] };

/** A fake `go`: records each call, and acts out `version -m`, `mod verify`, `build` and `test`. */
function fakeGo(dir: string): string[] {
  const file = path.join(dir, 'fake-go.mjs');
  fs.writeFileSync(file, `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_GO_LOG) fs.appendFileSync(process.env.FAKE_GO_LOG, JSON.stringify({ args, GOTOOLCHAIN: process.env.GOTOOLCHAIN, GOFLAGS: process.env.GOFLAGS, GOPROXY: process.env.GOPROXY }) + '\\n');
if (args[0] === 'version' && args[1] === '-m') {
  const info = args[2] + '.buildinfo';
  if (!fs.existsSync(info)) process.exit(1);
  process.stdout.write(fs.readFileSync(info, 'utf8'));
  process.exit(0);
}
if (args[0] === 'mod' && args[1] === 'verify') { process.stdout.write('all modules verified\\n'); process.exit(Number(process.env.FAKE_VERIFY_EXIT || 0)); }
if (args[0] === 'test') process.exit(0);
if (args[0] === 'build') {
  const out = args[args.indexOf('-o') + 1];
  const tagsAt = args.findIndex(a => a === '-tags' || a.startsWith('-tags='));
  const tags = tagsAt < 0 ? '' : (args[tagsAt].startsWith('-tags=') ? args[tagsAt].slice(6) : args[tagsAt + 1]);
  const seam = tags.includes('tarstest') || (process.env.GOFLAGS || '').includes('tarstest');
  const body = [Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('a binary')];
  if (seam && !process.env.FAKE_WITNESS_HIDES_FILE) body.push(Buffer.from(${JSON.stringify(SEAM.file)}));
  if (seam && !process.env.FAKE_WITNESS_HIDES_LITERALS) body.push(Buffer.from(${JSON.stringify(SEAM.literals.join('|'))}));
  fs.writeFileSync(out, Buffer.concat(body));
  fs.writeFileSync(out + '.buildinfo', 'path\\tgithub.com/x/cmd/server\\nbuild\\t-trimpath=true\\n' + (seam && !process.env.FAKE_WITNESS_HIDES_TAG ? 'build\\t-tags=tarstest\\n' : ''));
  process.exit(0);
}
process.exit(3);
`);
  return [process.execPath, file];
}

/** A git repository at one commit, with a file the patch changes. */
function sourceRepo(dir: string): { src: string; commit: string } {
  const src = path.join(dir, 'src');
  fs.mkdirSync(src, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: src, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir } }).toString().trim();
  git('init', '-q');
  git('config', 'user.email', 'bench@example.invalid');
  git('config', 'user.name', 'bench');
  fs.writeFileSync(path.join(src, 'main.go'), 'package main\n\nfunc main() {}\n');
  git('add', '.');
  git('commit', '-q', '-m', 'pinned');
  return { src, commit: git('rev-parse', 'HEAD') };
}

function patchFor(dir: string, src: string, change: string): string {
  const copy = path.join(dir, 'patched');
  fs.cpSync(src, copy, { recursive: true });
  fs.writeFileSync(path.join(copy, 'main.go'), change);
  const diff = execFileSync('git', ['diff'], { cwd: copy }).toString();
  const file = path.join(dir, 'tars.patch');
  fs.writeFileSync(file, diff);
  return file;
}

function toolchainArchive(dir: string, content = 'a go toolchain'): string {
  const root = path.join(dir, 'tc');
  fs.mkdirSync(path.join(root, 'go', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'go', 'VERSION'), content);
  const archive = path.join(dir, 'go.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', root, 'go']);
  return archive;
}

const refused = (f: () => unknown, why: RegExp) => {
  let err: unknown;
  try { f(); } catch (e) { err = e; }
  expect(err, 'refused').toBeInstanceOf(build.BuildRefused);
  expect((err as Error).message).toMatch(why);
};

describe.skipIf(windows)('the toolchain', () => {
  it('1. an archive whose sha256 is not the pin\'s is refused, and nothing is extracted', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'one-'));
    const archive = toolchainArchive(dir);
    const into = path.join(dir, 'into');
    refused(() => build.verifiedToolchain({ archive, sha256: '0'.repeat(64), into }), /sha256/);
    expect(fs.existsSync(into)).toBe(false);
  });

  it('2. an archive changed after a good use is refused at the next, and each use extracts afresh', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'two-'));
    const archive = toolchainArchive(dir);
    const good = sha(archive);
    const into = path.join(dir, 'into');
    const goroot = build.verifiedToolchain({ archive, sha256: good, into });
    expect(fs.readFileSync(path.join(goroot, 'VERSION'), 'utf8')).toBe('a go toolchain');
    fs.writeFileSync(path.join(goroot, 'VERSION'), 'changed in place');
    expect(fs.readFileSync(path.join(build.verifiedToolchain({ archive, sha256: good, into }), 'VERSION'), 'utf8')).toBe('a go toolchain');
    toolchainArchive(dir, 'another toolchain');
    refused(() => build.verifiedToolchain({ archive, sha256: good, into }), /sha256/);
  });

  it('11. a host the pin has no toolchain for is refused cleanly', () => {
    const pin = build.loadPin();
    refused(() => build.hostArchive(pin, 'win32', 'x64'), /host/);
    refused(() => build.hostArchive(pin, 'darwin', 'ppc'), /host/);
    expect(build.hostArchive(pin, 'darwin', 'arm64').sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe.skipIf(windows)('the source and the patch', () => {
  it('3. a source at another commit, or with changes, is refused', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'three-'));
    const { src, commit } = sourceRepo(dir);
    expect(() => build.checkSource({ src, commit })).not.toThrow();
    refused(() => build.checkSource({ src, commit: 'f'.repeat(40) }), /commit/);
    fs.writeFileSync(path.join(src, 'main.go'), 'package main // a change\n');
    refused(() => build.checkSource({ src, commit }), /changes/);
  });

  it('4. a patch that does not apply is refused, and the source is left as it was', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'four-'));
    const { src } = sourceRepo(dir);
    const patch = patchFor(dir, src, 'package main\n\nfunc main() { println("tars") }\n');
    fs.writeFileSync(path.join(src, 'main.go'), 'package main\n\nfunc other() {}\n');
    execFileSync('git', ['commit', '-qam', 'moved on'], { cwd: src, env: { ...process.env, HOME: dir } });
    const before = fs.readFileSync(path.join(src, 'main.go'), 'utf8');
    refused(() => build.applyPatch({ src, patch }), /patch/);
    expect(fs.readFileSync(path.join(src, 'main.go'), 'utf8')).toBe(before);
  });

  it('4. a patch that applies is applied whole', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'four-ok-'));
    const { src } = sourceRepo(dir);
    const patch = patchFor(dir, src, 'package main\n\nfunc main() { println("tars") }\n');
    build.applyPatch({ src, patch });
    expect(fs.readFileSync(path.join(src, 'main.go'), 'utf8')).toContain('println("tars")');
  });
});

describe.skipIf(windows)('Go\'s environment and the build', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'go-'));
  const go = fakeGo(dir);
  const log = path.join(dir, 'go.log');
  const env = () => ({ ...build.goEnv({ goroot: dir, dir, offline: true }), FAKE_GO_LOG: log });

  it('5. Go never runs without GOTOOLCHAIN=local, -mod=readonly, and GOPROXY=off when offline', () => {
    const good = build.goEnv({ goroot: dir, dir, offline: true });
    expect(good).toMatchObject({ GOTOOLCHAIN: 'local', GOPROXY: 'off' });
    expect(good.GOFLAGS).toContain('-mod=readonly');
    refused(() => build.assertSupplyChain({ ...good, GOTOOLCHAIN: 'auto' }, { offline: true }), /GOTOOLCHAIN/);
    refused(() => build.assertSupplyChain({ ...good, GOFLAGS: '-mod=mod' }, { offline: true }), /readonly/);
    refused(() => build.assertSupplyChain({ ...good, GOPROXY: 'https://proxy.golang.org' }, { offline: true }), /GOPROXY/);
    fs.rmSync(log, { force: true });
    refused(() => build.modVerify({ go, src: dir, env: { ...env(), GOTOOLCHAIN: 'auto' } }), /GOTOOLCHAIN/);
    expect(fs.existsSync(log)).toBe(false);
  });

  it('6. a failing go mod verify stops the build', () => {
    refused(() => build.modVerify({ go, src: dir, env: { ...env(), FAKE_VERIFY_EXIT: '1' } }), /verify/);
    expect(() => build.modVerify({ go, src: dir, env: env() })).not.toThrow();
  });

  it('7. a release build with tarstest, in its tags or GOFLAGS, is refused before Go runs', () => {
    fs.rmSync(log, { force: true });
    const target = { goos: 'darwin', goarch: 'arm64' };
    refused(() => build.buildTarget({ go, src: dir, env: env(), target, out: path.join(dir, 'r1'), tags: ['tarstest'], release: true }), /tarstest/);
    refused(() => build.buildTarget({ go, src: dir, env: { ...env(), GOFLAGS: '-mod=readonly -tags=tarstest' }, target, out: path.join(dir, 'r2'), release: true }), /tarstest/);
    expect(fs.existsSync(log)).toBe(false);
    build.buildTarget({ go, src: dir, env: env(), target, out: path.join(dir, 'r3'), release: true });
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop()!);
    expect(call.args).toEqual(expect.arrayContaining(['-trimpath']));
    expect(call.args.join(' ')).toMatch(/-ldflags=?\S*-s -w/);
    expect(call).toMatchObject({ GOTOOLCHAIN: 'local', GOPROXY: 'off' });
  });
});

describe.skipIf(windows)('the release binary carries no seam', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'seam-'));
  const go = fakeGo(dir);
  const target = { goos: 'darwin', goarch: 'arm64' };
  const make = (name: string, extra: Record<string, string> = {}, tags: string[] = []) => {
    const out = path.join(dir, name);
    build.buildTarget({ go, src: dir, env: { ...build.goEnv({ goroot: dir, dir, offline: true }), ...extra }, target, out, tags, release: tags.length === 0 });
    return out;
  };
  const release = () => make('release');
  const witness = (extra: Record<string, string> = {}) => make(`witness-${Object.keys(extra).join('-') || 'whole'}`, extra, ['tarstest']);
  const check = (rel: string, wit: string) => build.releaseSeamCheck({ go, env: build.goEnv({ goroot: dir, dir, offline: true }), release: rel, witness: wit, seam: SEAM });

  it('a clean release passes against a witness that shows all three', () => {
    expect(() => check(release(), witness())).not.toThrow();
  });

  it('8. go version -m naming tarstest, or unreadable, is refused', () => {
    const rel = release();
    fs.appendFileSync(`${rel}.buildinfo`, 'build\t-tags=tarstest\n');
    refused(() => check(rel, witness()), /tarstest/);
    const unreadable = release();
    fs.rmSync(`${unreadable}.buildinfo`);
    refused(() => check(unreadable, witness()), /version -m/);
  });

  it('8. the seam file\'s name, or a seam literal, in the release binary is refused', () => {
    const withName = release();
    fs.appendFileSync(withName, Buffer.from(`xx${SEAM.file}xx`));
    refused(() => check(withName, witness()), /tars_usage_seam_tarstest\.go/);
    const withLiteral = release();
    fs.appendFileSync(withLiteral, Buffer.from(SEAM.literals[1]));
    refused(() => check(withLiteral, witness()), /Tars Seam Test CA/);
  });

  it.each([['the tag', { FAKE_WITNESS_HIDES_TAG: '1' }], ['the file name', { FAKE_WITNESS_HIDES_FILE: '1' }], ['the literals', { FAKE_WITNESS_HIDES_LITERALS: '1' }]])(
    '9. a witness that hides %s proves nothing, and is refused', (_what, extra) => {
      refused(() => check(release(), witness(extra)), /witness/);
    });
});

describe.skipIf(windows)('fetching, on the owner\'s machine', () => {
  it('13. a fetched toolchain is the bytes served, checked before use; a failed download leaves nothing', async () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'fetch-'));
    const archive = toolchainArchive(dir);
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      if (req.url === '/go.tar.gz') { res.writeHead(200); res.end(fs.readFileSync(archive)); return; }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    try {
      const into = path.join(dir, 'cache');
      const got = await build.fetchToolchain({ url: base, file: 'go.tar.gz', into });
      expect(sha(got)).toBe(sha(archive));
      refused(() => build.verifiedToolchain({ archive: got, sha256: '0'.repeat(64), into: path.join(dir, 'x') }), /sha256/);
      await expect(build.fetchToolchain({ url: base, file: 'missing.tar.gz', into })).rejects.toBeInstanceOf(build.BuildRefused);
      expect(fs.existsSync(path.join(into, 'missing.tar.gz'))).toBe(false);
    } finally {
      server.close();
    }
  });

  it('14. the source cloned at the tag is refused when the tag names another commit', () => {
    const dir = fs.mkdtempSync(path.join(scratch, 'clone-'));
    const { src, commit } = sourceRepo(dir);
    execFileSync('git', ['tag', 'v1'], { cwd: src });
    const into = path.join(dir, 'clone');
    expect(build.fetchSource({ repository: src, tag: 'v1', commit, into })).toBe(into);
    fs.writeFileSync(path.join(src, 'main.go'), 'package main // moved\n');
    execFileSync('git', ['commit', '-qam', 'moved'], { cwd: src, env: { ...process.env, HOME: dir } });
    execFileSync('git', ['tag', '-f', 'v1'], { cwd: src });
    refused(() => build.fetchSource({ repository: src, tag: 'v1', commit, into: path.join(dir, 'clone2') }), /commit/);
  });
});

describe('the patch\'s own tests', () => {
  it('15. are the packages of the Go files the patch touches, each once, and nothing else', () => {
    const patch = [
      'diff --git a/internal/api/server_management.go b/internal/api/server_management.go',
      '--- a/internal/api/server_management.go',
      '+++ b/internal/api/server_management.go',
      'diff --git a/internal/api/tars_routes_test.go b/internal/api/tars_routes_test.go',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/internal/api/tars_routes_test.go',
      'diff --git a/internal/misc/sealed.go b/internal/misc/sealed.go',
      '+++ b/internal/misc/sealed.go',
      'diff --git a/cmd/server/main.go b/cmd/server/main.go',
      '+++ b/cmd/server/main.go',
      'diff --git a/docs/notes.md b/docs/notes.md',
      '+++ b/docs/notes.md',
      'diff --git a/internal/old/gone.go b/internal/old/gone.go',
      'deleted file mode 100644',
      '+++ /dev/null',
    ].join('\n');
    expect(build.patchedPackages(patch)).toEqual(['./cmd/server', './internal/api', './internal/misc']);
    const real = fs.readFileSync(path.resolve(__dirname, '../../scripts/cliproxy/tars.patch'), 'utf8');
    expect(build.patchedPackages(real)).toEqual(expect.arrayContaining(['./internal/api', './internal/api/handlers/management', './internal/auth/claude', './internal/misc']));
  });
});

describe('where the binary goes', () => {
  it('12. every target\'s output folder is the one extraResources copies, to the path the fuse check allows', async () => {
    // @ts-expect-error: an .mjs script of the repo, no types
    const { ALLOWED_NATIVE_PATHS } = await import('../../scripts/native-binaries.mjs');
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as { build: { extraResources: Array<{ from: string; to: string; filter?: string[] }> } };
    const entry = pkg.build.extraResources.find(e => e.from.startsWith('build/cliproxy/'));
    expect(entry, 'an extraResources entry for the proxy').toBeDefined();
    for (const target of build.loadPin().targets) {
      expect(build.outputDir('build/cliproxy', target)).toBe(entry!.from.replace('${os}', target.os).replace('${arch}', target.arch));
      expect(entry!.filter).toContain(target.binary);
      expect(ALLOWED_NATIVE_PATHS).toContain(`${entry!.to}/${target.binary}`);
    }
  });
});

describe.skipIf(windows)('release artefacts', () => {
  it('10. are refused outside npm run release, or without a signing identity; a bench build asks for neither', () => {
    const asked: string[] = [];
    const hasIdentity = (v: boolean) => () => { asked.push('identity'); return v; };
    refused(() => build.refuseOutsideRelease({ release: true, lifecycle: 'electron:pack', hasIdentity: hasIdentity(true) }), /npm run release/);
    refused(() => build.refuseOutsideRelease({ release: true, lifecycle: 'release', hasIdentity: hasIdentity(false) }), /identity/);
    expect(() => build.refuseOutsideRelease({ release: true, lifecycle: 'release', hasIdentity: hasIdentity(true) })).not.toThrow();
    asked.length = 0;
    expect(() => build.refuseOutsideRelease({ release: false, lifecycle: undefined, hasIdentity: hasIdentity(false) })).not.toThrow();
    expect(asked).toEqual([]);
  });
});
