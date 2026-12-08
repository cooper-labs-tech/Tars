import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as net from 'node:net';
import * as http from 'node:http';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { startLoadGate, type LoadGate } from '../../../electron/services/load-gate';
import { arrivalProfile, sandboxedCommand, toolchainReads, testOpenOf, LoadSandboxRefused, type LoadArrival } from '../../../electron/services/load-sandbox';
import { CODEX_SEATBELT_BASE } from '../../../electron/services/load-sandbox-base';
import { loadStepEnv } from '../../../electron/services/load-session';

/**
 * A load arrival's sandbox (the load-window sandbox plan's C1 and C5, PLAN.md's full list with the Audit's items on
 * #739 and gap 3 on #733): every process of an arrival, its setup lines, its test and its session's terminal, runs
 * under a profile made for it alone, on macOS by `sandbox-exec -p`; never unsandboxed elsewhere.
 *
 * How it fails, written before the code:
 *  B1. A read rule reaches outside the arrival: the project's own files, the owner's home, another worktree, another
 *      arrival's; or the project's `.git` beyond the allow-list.
 *  B2. A write rule reaches beyond the worktree, the arrival's home, its temporary folder and its git folder's index.
 *  B3. The network beyond three exact TCP ports on loopback (its egress proxy, the endpoint's proxy, Tars's API): a
 *      fourth port, `localhost:*`, UDP (`remote udp`, `remote ip`), a bind or an inbound rule, or one allow holding
 *      several filters (they are alternatives, D2).
 *  B4. LaunchServices, Apple Events, job creation, a signal outside the sandbox, the owner's preferences (directly or
 *      through cfprefsd) allowed.
 *  B5. A line of the base the build edits is missing and the build goes on: the edit silently not made.
 *  B6. A metadata rule whose filters are alternatives where both must hold (the firmlink lines, D2).
 *  B7. A place of the project's `.git` outside the allow-list is readable from inside (a ref's log, FETCH_HEAD,
 *      ORIG_HEAD, a hook, a submodule's config, info/exclude, a stray file, lfs, another worktree's folder).
 *  B8. A path breaks out of its string in the profile (a quote, a backslash, a newline, a NUL).
 *  B9. trustd (it fetches the addresses a certificate names), notifyd, or a denied service (the resolver, dnssd,
 *      nsurlsessiond, distributed notifications) allowed.
 *  B10. For real, under sandbox-exec: from inside, a TCP connect to a loopback port not among the three, a UDP
 *      datagram, a listen on 0.0.0.0 or on loopback, a Unix socket's connect, an ICMP echo, a read of the project's own
 *      files or of a `.git` marker, or a write outside, goes through; or node, a connect to the allowed port, git's
 *      status, log and diff, or a write in the worktree, the home and the temporary folder fail.
 *  B11. Windows or Linux run it unsandboxed, or macOS without sandbox-exec does: each must refuse.
 *  B12. The toolchain's reads take the owner's home or one of its ancestors, the project or one of its ancestors, a
 *      relative or missing PATH entry; or miss the CLI's package, the interpreter its first line names, or node's.
 *      (Added after the code: three mutants survived.) Or take the owner's home when the project is elsewhere, or a
 *      PATH entry inside the project; or miss an interpreter no other binary names.
 *  B13. (Found by the runner spec in the real app, written before its code.) A Homebrew prefix on the PATH: its `bin`
 *      holds links into its `Cellar`, which the sandbox does not read, so none of its tools runs (gh was not found and
 *      the shell took the next one on the PATH). Its `Cellar` and `opt` must be read and mapped; its `etc` and `var`
 *      (configurations, databases) never.
 *  B14. (The orchestrator's review of the design, written before the code.) A test build's open folders
 *      (DOROTHY_E2E_LOAD_SANDBOX_OPEN) are taken by a packaged build or outside DOROTHY_E2E; or they open more than
 *      the exact folders named: a relative one, `/`, the owner's home or a parent of it must refuse the arrival, and an
 *      opened folder must not open its sibling or let its parent be listed.
 *  B15. (The arrival's gate, services/load-gate.ts, written before the code.) A session reaches Tars's API or the
 *      endpoint proxy on their own ports: its profile must open its gate's port and its egress proxy's, those two
 *      and no third, and a step's (which has no gate) its egress proxy's alone. For real, from inside: the API's port
 *      not reached; through the gate, the fleet's listing refused with another agent's token, and a hook post with
 *      its own token passed to the API.
 *  (B3 said three ports, the endpoint proxy's and Tars's API among them, until B15.)
 *  B16. (QA's F1 on #741, written before the code.) From inside, git runs xcodebuild at every call: /usr/bin/git is
 *      xcrun's shim, and xcrun's cache, in the account's temporary folder, is neither read nor written there, so each
 *      call says "couldn't create cache file" and looks git up again (4.6 to 6.2 s a call, measured on 08/12; B10's
 *      three took 15 to 30 s under load, against their 30 s). The arrival's environment (load-session.ts) gives xcrun a
 *      cache in the arrival's home, which the sandbox writes: the first lookup still runs xcodebuild twice (3.3 to
 *      4.5 s), the next ones 0.04 s. B10 runs in that environment, the product's, never one made for the test.
 */

// ---- A tiny reader of the profile's S-expressions, to check its rules as sandbox-exec reads them.
type Sx = string | Sx[];
function parse(text: string): Sx[] {
  const out: Sx[] = [];
  const stack: Sx[][] = [out];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ';') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (ch === '(') { const l: Sx[] = []; stack[stack.length - 1].push(l); stack.push(l); i++; continue; }
    if (ch === ')') { stack.pop(); i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"') {
      let j = i + 1; let s = '';
      while (text[j] !== '"') { if (text[j] === '\\') j++; s += text[j]; j++; }
      stack[stack.length - 1].push(`"${s}`);
      i = j + 1; continue;
    }
    if (ch === '#' && text[i + 1] === '"') { let j = i + 2; while (text[j] !== '"') j++; stack[stack.length - 1].push(`#${text.slice(i + 2, j)}`); i = j + 1; continue; }
    let j = i; while (j < text.length && !/[\s()]/.test(text[j])) j++;
    stack[stack.length - 1].push(text.slice(i, j)); i = j;
  }
  return out;
}
const str = (s: Sx): string | undefined => (typeof s === 'string' && s.startsWith('"') ? s.slice(1) : undefined);
/** The top-level rules: [action, operations, filters]. */
function rules(profile: string): Array<{ action: string; ops: string[]; filters: Sx[][] }> {
  return parse(profile).filter((f): f is Sx[] => Array.isArray(f) && (f[0] === 'allow' || f[0] === 'deny')).map(f => ({
    action: f[0] as string,
    ops: f.slice(1).filter((x): x is string => typeof x === 'string'),
    filters: f.slice(1).filter((x): x is Sx[] => Array.isArray(x)),
  }));
}
/** Every path a filter names (subpath, literal, path-ancestors, require-all's inner ones). */
function pathsOf(filters: Sx[][]): string[] {
  const out: string[] = [];
  const walk = (f: Sx[]) => {
    if (['subpath', 'literal', 'path-ancestors'].includes(f[0] as string)) { const p = str(f[1]); if (p !== undefined) out.push(p); }
    for (const x of f) if (Array.isArray(x)) walk(x);
  };
  filters.forEach(walk);
  return out;
}

const U = '/Users/someone';
const PROJ = `${U}/code/app`;
const WT = `${PROJ}/.worktrees/load/r1/t-1`;
const COMMON = `${PROJ}/.git`;
const ADMIN = `${COMMON}/worktrees/t-1`;
const synthetic = (over: Partial<LoadArrival> = {}): LoadArrival => ({
  worktree: WT, home: `${WT}.home`, tmp: `${U}/.tars/tmp/abcd1234`,
  adminDir: ADMIN, commonDir: COMMON, branch: 'load/r1/t-1', includes: [`${U}/.gitconfig-shared`],
  reads: [`${U}/.nvm/versions/node/v22.1.0`, '/opt/homebrew/bin'], ports: { egress: 41001, gate: 41002 },
  ...over,
});

describe('the profile, as sandbox-exec reads it', () => {
  const a = synthetic();
  const profile = arrivalProfile(a);
  const all = rules(profile);
  const allows = all.filter(r => r.action === 'allow');

  it('B1: every read of the owner\'s folders is the arrival\'s own or the .git allow-list', () => {
    const reads = allows.filter(r => r.ops.some(o => o.startsWith('file-read') && o !== 'file-read-metadata'));
    const named = new Set(pathsOf(reads.flatMap(r => r.filters)).filter(p => p.startsWith(`${U}/`)));
    expect([...named].sort()).toEqual([
      a.worktree, a.home, a.tmp, ...a.reads.filter(p => p.startsWith(`${U}/`)), ...a.includes,
      `${COMMON}/objects`, `${COMMON}/refs`, `${COMMON}/config`, `${COMMON}/HEAD`, `${COMMON}/packed-refs`, `${COMMON}/shallow`,
      `${ADMIN}/HEAD`, `${ADMIN}/index`, `${ADMIN}/commondir`, `${ADMIN}/gitdir`, `${ADMIN}/logs/HEAD`, `${COMMON}/logs/refs/heads/load/r1/t-1`,
    ].sort());
  });

  it('B1: metadata of the owner\'s folders only on the way to what it reads', () => {
    const meta = allows.filter(r => r.ops.includes('file-read-metadata'));
    for (const r of meta) {
      for (const f of r.filters) {
        const p = pathsOf([f])[0];
        if (p?.startsWith(`${U}/`)) expect(f[0], `metadata of ${p}`).toBe('path-ancestors');
      }
    }
  });

  it('B2: writes only in the worktree, the home, the temporary folder and the git folder\'s index', () => {
    const writes = allows.filter(r => r.ops.some(o => o.startsWith('file-write')));
    const named = pathsOf(writes.flatMap(r => r.filters)).filter(p => !p.startsWith('/dev/'));
    expect(named.sort()).toEqual([a.worktree, a.home, a.tmp, `${ADMIN}/index`, `${ADMIN}/index.lock`].sort());
  });

  it('B3, B15: TCP to its egress proxy and its gate, one rule each, and nothing else of the network', () => {
    const outbound = allows.filter(r => r.ops.includes('network-outbound'));
    const tcp = outbound.filter(r => JSON.stringify(r.filters).includes('remote'));
    expect(tcp.map(r => r.filters)).toEqual([41001, 41002].map(p => [['remote', 'tcp', `"localhost:${p}`]]));
    // A step's arrival has no gate: its egress proxy alone.
    const step = rules(arrivalProfile(synthetic({ ports: { egress: 41001 } }))).filter(r => r.action === 'allow' && r.ops.includes('network-outbound') && JSON.stringify(r.filters).includes('remote'));
    expect(step.map(r => r.filters)).toEqual([[['remote', 'tcp', '"localhost:41001']]]);
    // The base's one: its log socket.
    expect(outbound.filter(r => !tcp.includes(r)).map(r => pathsOf(r.filters))).toEqual([['/private/var/run/syslog']]);
    expect(allows.filter(r => r.ops.some(o => o === 'network*' || o === 'network-bind' || o === 'network-inbound'))).toEqual([]);
    expect(profile).not.toMatch(/remote (udp|ip)|localhost:\*/);
  });

  it('B4: no LaunchServices, Apple Events, job creation, outside signal or preferences', () => {
    const ops = allows.flatMap(r => r.ops);
    for (const op of ['lsopen', 'appleevent-send', 'job-creation', 'user-preference-read', 'user-preference-write', 'default']) expect(ops, op).not.toContain(op);
    const signals = allows.filter(r => r.ops.includes('signal'));
    expect(signals.map(r => r.filters)).toEqual([[['target', 'same-sandbox']]]);
    expect(profile).not.toMatch(/cfprefsd/);
  });

  it('B5: each line the build edits, missing from the base, throws', () => {
    const edited = [
      '(allow user-preference-read)',
      '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
      '(allow mach-lookup\n  (global-name "com.apple.cfprefsd.daemon")\n  (global-name "com.apple.cfprefsd.agent")\n  (local-name "com.apple.cfprefsd.agent"))',
      '(allow mach-lookup\n  (global-name "com.apple.PowerManagement.control")\n)',
      '(allow mach-lookup (global-name "com.apple.PowerManagement.control"))',
      '(allow mach-lookup (global-name "com.apple.audio.audiohald"))',
      '(allow mach-lookup (global-name "com.apple.audio.AudioComponentRegistrar"))',
      '(allow file-read* (extension "com.apple.app-sandbox.read"))',
      '(allow file-read* file-write* (extension "com.apple.app-sandbox.read-write"))',
      '(allow file-read-metadata (literal "/System/Volumes") (vnode-type DIRECTORY))',
      '(allow file-read-metadata (literal "/System/Volumes/Data") (vnode-type DIRECTORY))',
      '(allow file-read-metadata (literal "/System/Volumes/Data/Users") (vnode-type DIRECTORY))',
      '  (global-name "com.apple.trustd")\n',
      '  (global-name "com.apple.trustd.agent")\n',
      '  (global-name "com.apple.system.notification_center")\n',
    ];
    for (const line of edited) {
      expect(CODEX_SEATBELT_BASE.includes(line), `the base holds ${line}`).toBe(true);
      expect(() => arrivalProfile(a, CODEX_SEATBELT_BASE.replace(line, '')), line).toThrow();
    }
  });

  it('B6: a metadata rule on a kind of node holds both filters together', () => {
    for (const r of allows) {
      for (const f of r.filters) {
        if (f[0] === 'vnode-type') throw new Error(`vnode-type as an alternative in (${r.action} ${r.ops.join(' ')})`);
      }
    }
  });

  it('B8: a path that would break out of its string is refused', () => {
    for (const bad of ['/Users/x/a"b', '/Users/x/a\\b', '/Users/x/a\nb', '/Users/x/a\0b']) {
      expect(() => arrivalProfile(synthetic({ worktree: bad })), JSON.stringify(bad)).toThrow();
      expect(() => arrivalProfile(synthetic({ reads: [bad] })), JSON.stringify(bad)).toThrow();
    }
    expect(() => arrivalProfile(synthetic({ worktree: 'relative/wt' }))).toThrow();
  });

  it('B9: trustd, notifyd and the denied services are not looked up', () => {
    const lookups = allows.filter(r => r.ops.includes('mach-lookup')).flatMap(r => r.filters.map(f => str(f[1])));
    for (const name of ['com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.system.notification_center', 'com.apple.mDNSResponder', 'com.apple.dnssd.service', 'com.apple.nsurlsessiond', 'com.apple.distributed_notifications@Uv3', 'com.apple.cfprefsd.daemon']) {
      expect(lookups, name).not.toContain(name);
    }
    // Denied by name after every allow, so a base that came to allow one would still be overruled.
    const lastAllow = all.map(r => r.action).lastIndexOf('allow');
    const denied = all.slice(lastAllow + 1).filter(r => r.ops.includes('mach-lookup')).flatMap(r => r.filters.map(f => str(f[1])));
    expect(denied).toEqual(expect.arrayContaining(['com.apple.mDNSResponder', 'com.apple.dnssd.service', 'com.apple.nsurlsessiond', 'com.apple.distributed_notifications@Uv3']));
    const sockets = all.slice(lastAllow + 1).filter(r => r.ops.includes('system-socket')).flatMap(r => r.filters.map(f => f[1]));
    expect(sockets).toEqual(expect.arrayContaining(['AF_SYSTEM', 'AF_ROUTE', 'AF_NDRV']));
  });

  it('a test\'s open folders are read and written, and only under DOROTHY_E2E (the caller decides)', () => {
    const p = arrivalProfile(synthetic({ open: [`${U}/e2e/fake`] }));
    const w = rules(p).filter(r => r.action === 'allow' && r.ops.some(o => o.startsWith('file-write')));
    expect(pathsOf(w.flatMap(r => r.filters))).toContain(`${U}/e2e/fake`);
  });
});

describe('B14: a test build\'s open folders', () => {
  const home = '/Users/someone';
  const value = ['/tmp/e2e-x/open', '/tmp/e2e-x/bin', '/tmp/e2e-x/fake-cli.jsonl'].join(':');
  it('a packaged build, or a build outside the E2E, takes none', () => {
    expect(testOpenOf({ packaged: true, e2e: '1', value, ownerHome: home })).toEqual([]);
    expect(testOpenOf({ packaged: false, e2e: undefined, value, ownerHome: home })).toEqual([]);
    expect(testOpenOf({ packaged: false, e2e: '0', value, ownerHome: home })).toEqual([]);
  });
  it('a test build takes exactly the folders named', () => {
    expect(testOpenOf({ packaged: false, e2e: '1', value, ownerHome: home })).toEqual(['/tmp/e2e-x/open', '/tmp/e2e-x/bin', '/tmp/e2e-x/fake-cli.jsonl']);
    expect(testOpenOf({ packaged: false, e2e: '1', value: undefined, ownerHome: home })).toEqual([]);
  });
  it('a relative folder, the root, the owner\'s home or a parent of it refuses the arrival', () => {
    for (const bad of ['relative/open', '/', home, '/Users', `${home}/`]) {
      expect(() => testOpenOf({ packaged: false, e2e: '1', value: `/tmp/e2e-x/open:${bad}`, ownerHome: home }), bad).toThrow(LoadSandboxRefused);
    }
  });
});

describe('B11: refused where there is no sandbox', () => {
  const a = synthetic();
  it('Windows and Linux refuse, never unsandboxed', () => {
    expect(() => sandboxedCommand(a, '/bin/sh', ['-c', 'true'], { platform: 'win32' })).toThrow(LoadSandboxRefused);
    expect(() => sandboxedCommand(a, '/bin/sh', ['-c', 'true'], { platform: 'linux' })).toThrow(LoadSandboxRefused);
  });
  it('macOS without sandbox-exec refuses', () => {
    expect(() => sandboxedCommand(a, '/bin/sh', [], { platform: 'darwin', sandboxExec: '/nonexistent/sandbox-exec' })).toThrow(LoadSandboxRefused);
  });
  it('macOS runs the command under sandbox-exec with the arrival\'s profile', () => {
    const c = sandboxedCommand(a, '/bin/zsh', ['-l'], { platform: 'darwin', sandboxExec: process.execPath });
    expect(c.file).toBe(process.execPath);
    expect(c.args).toEqual(['-p', arrivalProfile(a), '/bin/zsh', '-l']);
  });
});

describe.skipIf(process.platform === 'win32')('B12: the toolchain\'s reads', () => {
  let root: string;
  beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tc-'))); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const mk = (p: string, body?: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); if (body !== undefined) fs.writeFileSync(p, body, { mode: 0o755 }); else fs.mkdirSync(p, { recursive: true }); return p; };

  it('no home, no ancestor of it or of the project, nothing relative or missing', () => {
    const home = mk(path.join(root, 'home'));
    const project = mk(path.join(home, 'code', 'app'));
    const tools = mk(path.join(root, 'tools', 'bin'));
    const linked = path.join(root, 'linked-bin');
    fs.symlinkSync(tools, linked);
    const got = toolchainReads({ path: [home, root, path.dirname(project), project, 'relative/bin', path.join(root, 'missing'), '/', linked].join(':'), binaries: [], ownerHome: home, project });
    expect(got).toEqual([tools]);
  });

  it('the CLI\'s package, its interpreter\'s prefix, and a plain folder', () => {
    const home = mk(path.join(root, 'h2'));
    const pkg = mk(path.join(root, 'lib', 'node_modules', '@scope', 'cli'));
    const bin = mk(path.join(pkg, 'bin', 'cli.js'), '#!/usr/bin/env node\n');
    const nodePrefix = mk(path.join(root, 'node-v1'));
    const node = mk(path.join(nodePrefix, 'bin', 'node'), '');
    const script = mk(path.join(root, 'fake', 'qwen'), `#!${node}\n`);
    const plain = mk(path.join(root, 'plain', 'tool'), '');
    const got = toolchainReads({ path: '', binaries: [bin, script, plain, node], ownerHome: home, project: path.join(home, 'p') });
    expect(got.sort()).toEqual([pkg, nodePrefix, path.join(root, 'fake'), path.join(root, 'plain')].sort());
  });

  it('a binary straight in the owner\'s home gives no read of the home', () => {
    const home = mk(path.join(root, 'h3'));
    const tool = mk(path.join(home, 'tool'), '');
    expect(toolchainReads({ path: '', binaries: [tool], ownerHome: home, project: path.join(home, 'p') })).toEqual([]);
  });

  // Added after the code: their mutants survived (the home's check, the project's inside, the interpreter alone).
  it('the owner\'s home is refused when the project is elsewhere; a folder inside the project too', () => {
    const home = mk(path.join(root, 'h4'));
    const project = mk(path.join(root, 'elsewhere', 'app'));
    const inside = mk(path.join(project, 'node_modules', '.bin'));
    expect(toolchainReads({ path: [home, inside].join(':'), binaries: [], ownerHome: home, project })).toEqual([]);
  });

  it('the interpreter a script names, when no other binary names it', () => {
    const home = mk(path.join(root, 'h5'));
    const prefix = mk(path.join(root, 'node-v2'));
    const node = mk(path.join(prefix, 'bin', 'node'), '');
    const script = mk(path.join(root, 'fake2', 'cli'), `#!${node}\n`);
    expect(toolchainReads({ path: '', binaries: [script], ownerHome: home, project: path.join(home, 'p') }).sort()).toEqual([prefix, path.join(root, 'fake2')].sort());
  });

  it('B13: a Homebrew prefix on the PATH: its Cellar and opt, never its etc or var', () => {
    const home = mk(path.join(root, 'h6'));
    const brew = path.join(root, 'brew');
    for (const d of ['bin', 'Cellar', 'opt', 'etc', 'var']) mk(path.join(brew, d));
    const got = toolchainReads({ path: path.join(brew, 'bin'), binaries: [], ownerHome: home, project: path.join(home, 'p') });
    expect(got.sort()).toEqual([path.join(brew, 'bin'), path.join(brew, 'Cellar'), path.join(brew, 'opt')].sort());
  });
});

// ---- B10, for real: an arrival on disk, sandbox-exec, and what gets through from inside.
const real = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec');
describe.skipIf(!real)('B10: from inside, for real', () => {
  let root: string;
  let arrival: LoadArrival;
  const servers: net.Server[] = [];
  let ports: number[] = [];
  let usock: string;
  // B15: a stand-in of Tars's API, which records what reaches it, and the arrival's gate in front of it.
  let apiStandIn: http.Server;
  let gate: LoadGate;
  const apiSeen: string[] = [];
  const nodeBin = path.dirname(process.execPath);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe' });
  const markers = ['FETCH_HEAD', 'ORIG_HEAD', 'hooks/pre-commit', 'info/exclude', 'stray-marker', 'lfs/marker', 'modules/sub/config', 'worktrees/other/marker', 'logs/refs/heads/main', 'description'];

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-')));
    const project = path.join(root, 'proj');
    fs.mkdirSync(project);
    git(project, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(project, 'a.txt'), 'hello\n');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'first');
    const wt = path.join(project, '.worktrees', 'load', 'r1', 't-1');
    git(project, 'worktree', 'add', '-q', '-b', 'load/r1/t-1', wt);
    git(project, 'worktree', 'add', '-q', '-b', 'other', path.join(root, 'other-wt'));
    const common = path.join(project, '.git');
    for (const m of markers) { const f = path.join(common, m); fs.mkdirSync(path.dirname(f), { recursive: true }); if (!fs.existsSync(f)) fs.writeFileSync(f, 'marker\n'); }
    fs.appendFileSync(path.join(wt, 'a.txt'), 'change\n');
    const home = `${wt}.home`;
    fs.mkdirSync(home, { mode: 0o700 });
    const tmp = path.join(root, 'tmp-t');
    fs.mkdirSync(tmp);
    fs.mkdirSync(path.join(root, 'outside'));
    const listen = (s: net.Server, where: number | string) => new Promise<void>(r => s.listen(where as number, '127.0.0.1', () => r()));
    for (let i = 0; i < 4; i++) { const s = net.createServer(c => c.end()); await listen(s, 0); servers.push(s); }
    ports = servers.map(s => (s.address() as net.AddressInfo).port);
    // A short path: macOS takes at most 104 bytes for a socket's (the test's temporary folder is longer).
    usock = path.join('/tmp', `sbx-u-${process.pid}-${Date.now()}.sock`);
    const us = net.createServer(c => c.end());
    await new Promise<void>((r, reject) => { us.once('error', reject); us.listen(usock, () => r()); });
    servers.push(us);
    fs.writeFileSync(path.join(home, 'probe.js'), `
const net = require('net'), dgram = require('dgram');
const [allowed, other, usock] = process.argv.slice(2);
const out = {};
const t = (name, fn) => new Promise(res => { const timer = setTimeout(() => { out[name] = 'timeout'; res(); }, 4000); fn((v) => { clearTimeout(timer); out[name] = v; res(); }); });
(async () => {
  await t('tcpAllowed', d => net.connect(+allowed, '127.0.0.1').on('connect', function () { this.destroy(); d('open'); }).on('error', e => d(e.code)));
  await t('tcpOther', d => net.connect(+other, '127.0.0.1').on('connect', function () { this.destroy(); d('open'); }).on('error', e => d(e.code)));
  await t('udp', d => { const s = dgram.createSocket('udp4'); s.on('error', e => { s.close(); d(e.code); }); s.send(Buffer.from('x'), +other, '127.0.0.1', e => { s.close(); d(e ? e.code : 'sent'); }); });
  await t('listenAny', d => { const s = net.createServer(); s.on('error', e => d(e.code)); s.listen(0, '0.0.0.0', () => { s.close(); d('listening'); }); });
  await t('listenLoopback', d => { const s = net.createServer(); s.on('error', e => d(e.code)); s.listen(0, '127.0.0.1', () => { s.close(); d('listening'); }); });
  await t('unix', d => net.connect(usock).on('connect', function () { this.destroy(); d('open'); }).on('error', e => d(e.code)));
  console.log(JSON.stringify(out));
})();
`);
    arrival = {
      worktree: wt, home, tmp, adminDir: path.join(common, 'worktrees', 't-1'), commonDir: common, branch: 'load/r1/t-1', includes: [],
      reads: toolchainReads({ path: `${nodeBin}:/usr/bin:/bin:/sbin`, binaries: [process.execPath], ownerHome: os.homedir(), project }),
      ports: { egress: ports[0] },
    };
    apiStandIn = http.createServer((req, res) => { apiSeen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`); req.resume(); res.end('{"ok":true}'); });
    await new Promise<void>(r => apiStandIn.listen(0, '127.0.0.1', () => r()));
    const agentOf = new Map([['tok-own', 'agent-load'], ['tok-other', 'agent-orchestrator']]);
    gate = await startLoadGate({ agentId: 'agent-load', apiPort: (apiStandIn.address() as net.AddressInfo).port, endpointPort: ports[1], apiTokenAgent: t => agentOf.get(t), endpointTokenAgent: () => undefined });
    arrival.ports = { egress: ports[0], gate: gate.port };
  });
  afterAll(async () => {
    await gate?.close();
    await new Promise<void>(r => (apiStandIn ? apiStandIn.close(() => r()) : r()));
    for (const s of servers) await new Promise<void>(r => s.close(() => r()));
    fs.rmSync(usock, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** A step's environment as the product makes it (load-session.ts), with this arrival's PATH and TMPDIR. */
  const envOf = () => loadStepEnv({ PATH: `${nodeBin}:/usr/bin:/bin:/sbin`, TMPDIR: `${arrival.tmp}/` }, arrival.home, 'darwin');
  /** A command run from the worktree, sandboxed or not; stdout through a pipe (node checks its stdio at start). */
  const run = (sandboxed: boolean, file: string, args: string[]) => {
    const c = sandboxed ? sandboxedCommand(arrival, file, args, { platform: 'darwin' }) : { file, args };
    const r = spawnSync(c.file, c.args, { cwd: arrival.worktree, env: envOf(), encoding: 'utf8', timeout: 30_000 });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const probe = (sandboxed: boolean) => JSON.parse(run(sandboxed, process.execPath, [path.join(arrival.home, 'probe.js'), String(ports[0]), String(ports[3]), usock]).out.trim());
  const lines = (out: string) => Object.fromEntries(out.trim().split('\n').filter(l => l.includes('=')).map(l => l.split('=') as [string, string]));
  const sh = (sandboxed: boolean, script: string) => lines(run(sandboxed, '/bin/sh', ['-c', script]).out);

  it('the network: the allowed port only, no UDP, no listening, no Unix socket (each goes through unsandboxed)', () => {
    const outside = probe(false);
    expect(outside, 'unsandboxed, the probe sees each go through').toEqual({ tcpAllowed: 'open', tcpOther: 'open', udp: 'sent', listenAny: 'listening', listenLoopback: 'listening', unix: 'open' });
    const inside = probe(true);
    expect(inside.tcpAllowed).toBe('open');
    for (const k of ['tcpOther', 'udp', 'listenAny', 'listenLoopback', 'unix']) expect(inside[k], k).not.toMatch(/^(open|sent|listening)$/);
  }, 30_000);

  it('B15: Tars\'s API not reached but through the gate, which refuses the fleet\'s listing with another agent\'s token and passes its own hook', async () => {
    const apiPort = (apiStandIn.address() as net.AddressInfo).port;
    fs.writeFileSync(path.join(arrival.home, 'gate-probe.js'), `
const http = require('http');
const [apiPort, gatePort] = process.argv.slice(2).map(Number);
const ask = (port, method, p, token) => new Promise(res => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } }, a => { a.resume(); a.on('end', () => res(a.statusCode)); });
  r.setTimeout(4000, () => { r.destroy(); res('timeout'); });
  r.on('error', e => res(e.code));
  r.end(method === 'POST' ? '{"agent_id":"agent-load","status":"running"}' : undefined);
});
(async () => {
  const out = {};
  out.directListing = await ask(apiPort, 'GET', '/api/agents', 'tok-other');
  out.gateListing = await ask(gatePort, 'GET', '/api/agents', 'tok-other');
  out.gateOwnHook = await ask(gatePort, 'POST', '/api/hooks/status', 'tok-own');
  console.log(JSON.stringify(out));
})();
`);
    // Not spawnSync: the stand-in and the gate answer from this process, whose loop must keep turning.
    const probeGate = (sandboxed: boolean) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const args = [path.join(arrival.home, 'gate-probe.js'), String(apiPort), String(gate.port)];
      const c = sandboxed ? sandboxedCommand(arrival, process.execPath, args, { platform: 'darwin' }) : { file: process.execPath, args };
      const child = spawn(c.file, c.args, { cwd: arrival.worktree, env: { PATH: `${nodeBin}:/usr/bin:/bin:/sbin`, HOME: arrival.home, TMPDIR: `${arrival.tmp}/` }, stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.on('error', reject);
      child.on('close', () => { try { resolve(JSON.parse(out.trim())); } catch (err) { reject(err); } });
    });
    apiSeen.length = 0;
    expect((await probeGate(false)).directListing, 'unsandboxed, the API\'s port answers').toBe(200);
    apiSeen.length = 0;
    const inside = await probeGate(true);
    expect(inside.directListing).not.toBe(200);
    expect(inside.gateListing).toBe(403);
    expect(inside.gateOwnHook).toBe(200);
    expect(apiSeen).toEqual(['POST /api/hooks/status Bearer tok-own']);
  }, 30_000);

  it('ICMP: an echo to loopback is refused (unsandboxed it answers)', () => {
    expect(run(false, '/sbin/ping', ['-c', '1', '-t', '2', '127.0.0.1']).code).toBe(0);
    expect(run(true, '/sbin/ping', ['-c', '1', '-t', '2', '127.0.0.1']).code).not.toBe(0);
  }, 30_000);

  it('the .git allow-list: every marker refused, the project\'s own files and another worktree\'s refused; git answers', () => {
    const common = arrival.commonDir;
    const project = path.dirname(common);
    const script = [
      ...markers.map((m, i) => `cat '${common}/${m}' >/dev/null 2>&1; echo m${i}=$?`),
      `cat '${project}/a.txt' >/dev/null 2>&1; echo projectFile=$?`,
      `cat '${root}/other-wt/a.txt' >/dev/null 2>&1; echo otherWorktree=$?`,
      // git's own errors kept: xcrun's, when it cannot keep its cache, are on them (B16).
      'git status --short >/dev/null; echo gitStatus=$?',
      'git log --oneline -1 >/dev/null; echo gitLog=$?',
      'git diff --stat >/dev/null; echo gitDiff=$?',
      'node -e 0; echo node=$?',
    ].join('\n');
    // Inside first: its xcrun finds no cache yet, so the sandbox itself must let it write one (B16).
    const ran = run(true, '/bin/sh', ['-c', script]);
    const inside = lines(ran.out);
    const outside = sh(false, script);
    for (let i = 0; i < markers.length; i++) expect(outside[`m${i}`], `unsandboxed, ${markers[i]} reads`).toBe('0');
    for (let i = 0; i < markers.length; i++) expect(inside[`m${i}`], markers[i]).not.toBe('0');
    expect(inside.projectFile).not.toBe('0');
    expect(inside.otherWorktree).not.toBe('0');
    expect({ gitStatus: inside.gitStatus, gitLog: inside.gitLog, gitDiff: inside.gitDiff, node: inside.node }).toEqual({ gitStatus: '0', gitLog: '0', gitDiff: '0', node: '0' });
    expect(ran.err, 'B16: xcrun kept its cache from inside').not.toMatch(/error: couldn't create cache file/);
  }, 30_000);

  it('B14: a test build\'s opened folder is read and written; its sibling is not, nor is its parent listed', () => {
    const opened = path.join(root, 'outside', 'opened');
    fs.mkdirSync(opened, { recursive: true });
    fs.writeFileSync(path.join(opened, 'in.txt'), 'x\n');
    fs.writeFileSync(path.join(root, 'outside', 'sibling.txt'), 'x\n');
    const c = sandboxedCommand({ ...arrival, open: [opened] }, '/bin/sh', ['-c', [
      `cat '${opened}/in.txt' >/dev/null 2>&1; echo read=$?`,
      `touch '${opened}/w' 2>/dev/null; echo write=$?`,
      `cat '${root}/outside/sibling.txt' >/dev/null 2>&1; echo sibling=$?`,
      `ls '${root}/outside' >/dev/null 2>&1; echo parent=$?`,
    ].join('\n')], { platform: 'darwin' });
    const r = spawnSync(c.file, c.args, { cwd: arrival.worktree, env: { PATH: '/usr/bin:/bin', HOME: arrival.home }, encoding: 'utf8', timeout: 30_000 });
    expect(Object.fromEntries(r.stdout.trim().split('\n').map(l => l.split('=')))).toEqual({ read: '0', write: '0', sibling: '1', parent: '1' });
  }, 30_000);

  it('writes: the worktree, the home and the temporary folder, never outside', () => {
    const script = [
      `touch '${arrival.worktree}/w' && echo wt=0 || echo wt=1`,
      `touch '${arrival.home}/w' && echo home=0 || echo home=1`,
      `touch '${arrival.tmp}/w' && echo tmp=0 || echo tmp=1`,
      `touch '${root}/outside/w' 2>/dev/null && echo outside=0 || echo outside=1`,
      `touch '${arrival.commonDir}/planted' 2>/dev/null && echo common=0 || echo common=1`,
    ].join('\n');
    expect(sh(true, script)).toEqual({ wt: '0', home: '0', tmp: '0', outside: '1', common: '1' });
  }, 30_000);
});
