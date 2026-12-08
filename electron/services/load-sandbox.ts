import * as fs from 'fs';
import * as path from 'path';
import { CODEX_SEATBELT_BASE } from './load-sandbox-base';

/**
 * A load arrival's sandbox (the load-window sandbox plan's C1 and C5; measured as
 * reports/load-sandbox/measure4/build-profile4.mjs). Every process of an arrival runs in it: each setup line and its
 * test (load-steps.ts runStep), and its load agent's terminal (core/agent-pty.ts, through core/load-sandbox-env.ts),
 * so the CLI, its tools, its subagents and its hooks are inside.
 *
 * On macOS, `sandbox-exec -p <profile>`, the profile made for that arrival alone and passed on the command line (no
 * file holds it between its writing and its use): Codex's base (load-sandbox-base.ts, deny by default) with the changes
 * below, then the arrival's own rules:
 * - reads: its worktree, its home, its temporary folder, its toolchain (toolchainReads), the system's OpenSSL config;
 *   of the project's `.git`, only what its git needs, by an allow-list: `config` and the files it includes, `HEAD`,
 *   `packed-refs`, `shallow`, `objects/`, `refs/`, the worktree's admin folder's `HEAD`, `index`, `commondir`,
 *   `gitdir` and `logs/HEAD`, and its own branch's reflog;
 * - a path's metadata only on the way to those;
 * - writes: its worktree, its home, its temporary folder, and its git index;
 * - the network: TCP to three ports on loopback, its egress proxy's, the endpoint proxy's and Tars's API's, one rule
 *   each; nothing else, no UDP, no listening;
 * - the resolver, dnssd, nsurlsessiond and distributed notifications denied by name, and every socket family but IP
 *   and Unix (the system's, routing's, a network driver's), after every allow.
 * Elsewhere, refused: never unsandboxed.
 */

export class LoadSandboxRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoadSandboxRefused';
  }
}

/** Why a load window runs nowhere else (shown at approval too). */
export const NO_SANDBOX = 'Load windows run in a sandbox, which Tars has on macOS';

/** An arrival's git, from Tars's record at `worktree add` (load-engine.ts), never from the worktree's own `.git`. */
export interface ArrivalGit {
  /** The worktree's admin folder, `<common>/worktrees/<name>`. */
  adminDir: string;
  /** The project's common git dir. */
  commonDir: string;
  /** The arrival's branch, `load/<run>/<task>-<n>`. */
  branch: string;
}

export interface LoadArrival {
  worktree: string;
  home: string;
  /** Its temporary folder (TMPDIR). */
  tmp: string;
  adminDir: string;
  commonDir: string;
  branch: string;
  /** The files git applies as includes of its config (load-git-credentials.ts gitConfigIncludes). */
  includes: string[];
  /** Its toolchain's folders, read and mapped (toolchainReads), and files its CLI reads. */
  reads: string[];
  /** Its egress proxy (egress-proxy.ts); and for its session, which holds its tokens, its gate (load-gate.ts), the one
   * place on loopback it reaches Tars. A step holds no token and has no gate. */
  ports: { egress: number; gate?: number };
  /** A test build's own folders, read and written (DOROTHY_E2E_LOAD_SANDBOX_OPEN): never in a packaged build. */
  open?: string[];
}

/** The base's lines taken out, each one found or the profile refused. */
const REMOVED = [
  // The owner's preferences, read by cfprefsd on its caller's behalf whatever the sandbox's reads.
  '(allow user-preference-read)',
  '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
  '(allow mach-lookup\n  (global-name "com.apple.cfprefsd.daemon")\n  (global-name "com.apple.cfprefsd.agent")\n  (local-name "com.apple.cfprefsd.agent"))',
  // Audio and power management: nothing of a load session needs them (the Audit's I-7).
  '(allow mach-lookup (global-name "com.apple.audio.audiohald"))',
  '(allow mach-lookup (global-name "com.apple.audio.AudioComponentRegistrar"))',
  '(allow mach-lookup\n  (global-name "com.apple.PowerManagement.control")\n)',
  '(allow mach-lookup (global-name "com.apple.PowerManagement.control"))',
  // The app sandbox's extensions (I-7).
  '(allow file-read* (extension "com.apple.app-sandbox.read"))',
  '(allow file-read* file-write* (extension "com.apple.app-sandbox.read-write"))',
  // trustd fetches the addresses a certificate names; notifyd carries names between processes. Neither is needed by
  // node, git, curl or the four harnesses (measured, measure4 heavy4-a).
  '  (global-name "com.apple.trustd")\n',
  '  (global-name "com.apple.trustd.agent")\n',
  '  (global-name "com.apple.system.notification_center")\n',
];

/** The firmlink lines, whose two filters were alternatives (any directory's metadata answered): both required (D2). */
const FIRMLINKS = ['/System/Volumes', '/System/Volumes/Data', '/System/Volumes/Data/Users'];

/** Services denied by name after every allow, so a base that came to allow one is still overruled. */
const DENIED_SERVICES = ['com.apple.mDNSResponder', 'com.apple.dnssd.service', 'com.apple.nsurlsessiond', 'com.apple.distributed_notifications@Uv3'];

/** A path as a string of the profile: absolute, and nothing that would end the string or the line. */
function q(p: string): string {
  if (!path.isAbsolute(p) || /["\\\u0000-\u001f\u007f]/.test(p)) throw new LoadSandboxRefused(`a path the sandbox cannot name: ${JSON.stringify(p)}`);
  return `"${p}"`;
}

function port(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new LoadSandboxRefused(`a port the sandbox cannot name: ${n}`);
  return n;
}

/** The profile for one arrival, for `sandbox-exec -p`. Throws when the base lacks a line it changes. */
export function arrivalProfile(a: LoadArrival, base: string = CODEX_SEATBELT_BASE): string {
  let text = base;
  for (const line of REMOVED) {
    if (!text.includes(line)) throw new LoadSandboxRefused(`the sandbox's base has changed: ${line.trim().split('\n')[0]} is not in it`);
    text = text.replace(line, `; removed by Tars${line.endsWith('\n') ? '\n' : ''}`);
  }
  for (const dir of FIRMLINKS) {
    const line = `(allow file-read-metadata (literal "${dir}") (vnode-type DIRECTORY))`;
    if (!text.includes(line)) throw new LoadSandboxRefused(`the sandbox's base has changed: ${line} is not in it`);
    text = text.replace(line, `(allow file-read-metadata (require-all (literal "${dir}") (vnode-type DIRECTORY)))`);
  }
  const sub = (p: string) => `(subpath ${q(p)})`;
  const lit = (p: string) => `(literal ${q(p)})`;
  const up = (p: string) => `(path-ancestors ${q(p)})`;
  const open = a.open ?? [];
  const c = a.commonDir;
  const g = a.adminDir;
  const gitDirs = [`${c}/objects`, `${c}/refs`];
  const gitFiles = [`${c}/config`, `${c}/HEAD`, `${c}/packed-refs`, `${c}/shallow`, `${g}/HEAD`, `${g}/index`, `${g}/commondir`, `${g}/gitdir`, `${g}/logs/HEAD`, `${c}/logs/refs/heads/${a.branch}`, ...a.includes];
  const ports = [port(a.ports.egress), ...(a.ports.gate === undefined ? [] : [port(a.ports.gate)])];
  const rules = [
    '; ---- The arrival (Tars, services/load-sandbox.ts) ----',
    // The system's OpenSSL configuration, which node reads at its start (without it node exits 1, measured).
    `(allow file-read* ${sub('/System/Library/OpenSSL')})`,
    `(allow file-read* file-test-existence ${[a.worktree, a.home, a.tmp, ...a.reads, ...open].map(sub).join(' ')})`,
    `(allow file-map-executable ${[a.worktree, a.home, ...a.reads, ...open].map(sub).join(' ')})`,
    '; The project\'s .git: what its git needs, nothing else of it.',
    `(allow file-read* file-test-existence ${gitDirs.map(sub).join(' ')} ${gitFiles.map(lit).join(' ')})`,
    '; A path\'s metadata only on the way to what it reads.',
    `(allow file-read-metadata file-test-existence ${[a.worktree, a.home, a.tmp, ...gitDirs, `${g}/logs/HEAD`, ...a.includes, ...a.reads, ...open].map(up).join(' ')})`,
    `(allow file-write* ${[a.worktree, a.home, a.tmp, ...open].map(sub).join(' ')} ${lit(`${g}/index`)} ${lit(`${g}/index.lock`)})`,
    '; TCP to its egress proxy and, for its session, its gate, on loopback, one rule each: never Tars\'s API nor the endpoint proxy.',
    ...ports.map(p => `(allow network-outbound (remote tcp "localhost:${p}"))`),
    `(deny mach-lookup ${DENIED_SERVICES.map(s => `(global-name "${s}")`).join(' ')})`,
    '(deny system-socket (socket-domain AF_SYSTEM) (socket-domain AF_ROUTE) (socket-domain AF_NDRV))',
    '(deny mach-lookup (xpc-service-name-prefix ""))',
  ];
  return `${text}\n${rules.join('\n')}\n`;
}

/** The command that runs `file args` in the arrival's sandbox, or a refusal where there is none. */
export function sandboxedCommand(
  a: LoadArrival,
  file: string,
  args: string[],
  o: { platform?: NodeJS.Platform; sandboxExec?: string } = {},
): { file: string; args: string[] } {
  if ((o.platform ?? process.platform) !== 'darwin') throw new LoadSandboxRefused(NO_SANDBOX);
  const exe = o.sandboxExec ?? '/usr/bin/sandbox-exec';
  if (!fs.existsSync(exe)) throw new LoadSandboxRefused(`${NO_SANDBOX}, and sandbox-exec is not on this Mac`);
  return { file: exe, args: ['-p', arrivalProfile(a), file, ...args] };
}

const realOf = (p: string): string | undefined => { try { return fs.realpathSync(p); } catch { return undefined; } };
const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`);
/** The system's own programs, which the base reads already. */
const SYSTEM = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/libexec', '/usr/lib', '/System', '/Library/Apple'];

/**
 * The folders a binary needs read: the package it is in (`node_modules/<name>` or `node_modules/@scope/<name>`), a
 * node's prefix (`<prefix>/bin/node`: npm is in its lib), else its own folder. None for the system's own.
 */
function rootOf(bin: string): string | undefined {
  const r = realOf(bin);
  if (!r || SYSTEM.some(s => within(r, s))) return undefined;
  const parts = r.split('/');
  const nm = parts.lastIndexOf('node_modules');
  if (nm >= 0) {
    const end = parts[nm + 1]?.startsWith('@') ? nm + 3 : nm + 2;
    if (end < parts.length) return parts.slice(0, end).join('/');
  }
  const dir = path.dirname(r);
  if (path.basename(r) === 'node' && path.basename(dir) === 'bin') return path.dirname(dir);
  return dir;
}

/** A name looked up on a PATH, as the shell would. */
function onPath(name: string, dirs: string[]): string | undefined {
  for (const d of dirs) {
    const f = path.join(d, name);
    try { if (fs.statSync(f).isFile()) return f; } catch { /* not there */ }
  }
  return undefined;
}

/** The interpreter a script's first line names (`#!/path/node`, `#!/usr/bin/env node`), looked up on the PATH. */
function interpreterOf(bin: string, dirs: string[]): string | undefined {
  let head = '';
  try {
    const fd = fs.openSync(bin, 'r');
    try {
      const buf = Buffer.alloc(256);
      head = buf.subarray(0, fs.readSync(fd, buf, 0, 256, 0)).toString('latin1');
    } finally {
      fs.closeSync(fd);
    }
  } catch { return undefined; }
  if (!head.startsWith('#!')) return undefined;
  const words = head.slice(2).split('\n')[0].trim().split(/\s+/);
  if (words[0] === '/usr/bin/env') {
    const name = words.slice(1).find(w => !w.startsWith('-'));
    return name ? onPath(name, dirs) : undefined;
  }
  return words[0] || undefined;
}

/**
 * The toolchain an arrival reads: each folder on its PATH, by its real path; the package or folder of each binary it
 * runs, of the interpreter each one names, and of node on its PATH. Never `/`, the owner's home or one of its
 * ancestors, the project, one of its ancestors or anything in it, a relative or a missing entry.
 */
export function toolchainReads(o: { path: string; binaries: string[]; ownerHome: string; project: string }): string[] {
  const home = realOf(o.ownerHome) ?? path.resolve(o.ownerHome);
  const project = realOf(o.project) ?? path.resolve(o.project);
  const safe = (p: string) => p !== '/' && !within(home, p) && !within(project, p) && !within(p, project);
  const dirs = o.path.split(path.delimiter).filter(d => path.isAbsolute(d)).map(realOf).filter((d): d is string => !!d && fs.statSync(d).isDirectory());
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && safe(p) && !out.includes(p)) out.push(p); };
  dirs.forEach(add);
  // A Homebrew prefix (`<prefix>/bin` beside a `Cellar`): its bin holds links into its Cellar and opt, which hold its
  // installed software; never its etc or var (configurations, databases).
  for (const d of dirs) {
    const prefix = path.dirname(d);
    if (!['bin', 'sbin'].includes(path.basename(d)) || !fs.existsSync(path.join(prefix, 'Cellar'))) continue;
    for (const sub of ['Cellar', 'opt']) add(realOf(path.join(prefix, sub)));
  }
  // A binary named bare (a provider's default) is the one its PATH finds, as the shell would.
  const binaries = [...o.binaries.map(b => (path.isAbsolute(b) ? b : onPath(b, dirs))), onPath('node', dirs)];
  for (const bin of binaries.filter((b): b is string => !!b)) {
    add(rootOf(bin));
    const interpreter = interpreterOf(bin, dirs);
    if (interpreter) add(rootOf(interpreter));
  }
  return out;
}

/**
 * A test build's open folders (DOROTHY_E2E_LOAD_SANDBOX_OPEN, an E2E spec's fake CLI, its logs and its probes): none
 * in a packaged build or outside DOROTHY_E2E; else exactly the absolute paths named, separated as PATH is. A relative
 * one, the root, the owner's home or a parent of it refuses the arrival: it would open what the sandbox exists to close.
 */
export function testOpenOf(o: { packaged: boolean; e2e: string | undefined; value: string | undefined; ownerHome: string }): string[] {
  if (o.packaged || o.e2e !== '1' || !o.value) return [];
  const home = realOf(o.ownerHome) ?? path.resolve(o.ownerHome);
  return o.value.split(path.delimiter).filter(Boolean).map((p) => {
    const real = path.isAbsolute(p) ? (realOf(p) ?? path.resolve(p)) : '';
    if (!real || real === '/' || within(home, real) || within(path.resolve(o.ownerHome), path.resolve(p))) {
      throw new LoadSandboxRefused(`a test build opens only the folders its spec names, never ${JSON.stringify(p)}`);
    }
    return p;
  });
}

/**
 * An arrival as its sandbox reads it, every path by its real path (the sandbox matches real paths: `/tmp` is
 * `/private/tmp`). A folder that is not there refuses it.
 */
export function arrivalOf(o: {
  worktree: string; home: string; tmp: string; git: ArrivalGit; includes: string[]; reads: string[];
  ports: LoadArrival['ports']; open?: string[];
}): LoadArrival {
  const real = (p: string) => {
    const r = realOf(p);
    if (!r) throw new LoadSandboxRefused(`an arrival's folder is not there: ${p}`);
    return r;
  };
  const maybe = (p: string) => realOf(p) ?? path.join(realOf(path.dirname(p)) ?? path.dirname(p), path.basename(p));
  return {
    worktree: real(o.worktree), home: real(o.home), tmp: real(o.tmp),
    adminDir: real(o.git.adminDir), commonDir: real(o.git.commonDir), branch: o.git.branch,
    includes: o.includes.map(maybe), reads: o.reads.map(maybe), ports: o.ports,
    ...(o.open?.length ? { open: o.open.map(maybe) } : {}),
  };
}
