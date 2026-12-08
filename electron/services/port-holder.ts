import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Who holds Tars's port when Tars cannot bind it: its pid and its name, or at least its user, so the window can name
 * it and the owner quit it (the Audit's sign-off of the design review's chapter 1, "the local API port is held"; on a
 * Mac or a Linux box with several users, the holder can be another user's process).
 *
 * Read with what each system gives an unprivileged user, every call an argv array, never a shell:
 * - macOS: `netstat -anv -p tcp`, whose process:pid column names every user's process (measured on macOS 26,
 *   08/12), then `lsof -Fpcu` if it names nobody;
 * - Linux: /proc/net/tcp and tcp6 give the listening socket's uid and inode for any user; the pid comes from the
 *   /proc/<pid>/fd links this user can read (its own processes), the name from /proc/<pid>/comm, the user from
 *   /etc/passwd;
 * - Windows: `netstat -ano -p TCP` gives the pid of any process, `tasklist` its image name.
 * Never throws and never hangs: a missing or failing tool answers null (its failures:
 * __tests__/electron/services/port-holder.test.ts).
 */

export interface PortHolder {
  pid: number | null;
  name: string | null;
  /** A user name or a uid, when the pid is not visible (another user's process on Linux). */
  user: string | null;
}

export interface PortHolderDeps {
  platform?: NodeJS.Platform;
  /** Run a program with its arguments and answer its standard output. */
  run?: (file: string, args: string[]) => Promise<string>;
  read?: (file: string) => Promise<string>;
  /** Linux: the fd links of every /proc/<pid> this user can read. */
  listFds?: () => Promise<Map<number, string[]>>;
}

const TIMEOUT_MS = 4_000;

function runFile(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err); else resolve(String(stdout));
    });
  });
}

const readFile = (file: string) => fs.promises.readFile(file, 'utf8');

/** macOS `netstat -anv -p tcp`: the LISTEN row whose local address ends with `.<port>`, its `name:pid` column. */
export function parseMacNetstat(out: string, port: number): PortHolder | null {
  for (const line of out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 6 || !cols[0].startsWith('tcp')) continue;
    if (cols[5] !== 'LISTEN') continue;
    const local = cols[3];
    if (!local.endsWith(`.${port}`) || !/^(\*|[\d.]+|[0-9a-f:%.]+)\.\d+$/i.test(local)) continue;
    if (local.slice(local.lastIndexOf('.') + 1) !== String(port)) continue;
    const owner = cols.find((c, i) => i > 5 && /^.+:\d+$/.test(c));
    if (!owner) return { pid: null, name: null, user: null };
    const at = owner.lastIndexOf(':');
    return { pid: Number(owner.slice(at + 1)), name: owner.slice(0, at) || null, user: null };
  }
  return null;
}

/** `lsof -Fpcu`: the first process set's p (pid), c (command) and u (uid) fields. */
export function parseLsofListen(out: string): PortHolder | null {
  let pid: number | null = null;
  let name: string | null = null;
  let user: string | null = null;
  for (const line of out.split('\n')) {
    if (!line) continue;
    const field = line[0];
    const value = line.slice(1);
    if (field === 'p') {
      if (pid !== null) break;
      pid = Number(value);
    } else if (pid !== null && field === 'c') name = value;
    else if (pid !== null && field === 'u') user = value;
  }
  return pid === null ? null : { pid, name, user };
}

/** Linux /proc/net/tcp(6): the row listening (state 0A) on the port, on its local side; its uid and inode. */
export function parseProcNetTcp(table: string, port: number): { uid: number; inode: number } | null {
  const hex = port.toString(16).toUpperCase().padStart(4, '0');
  for (const line of table.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10 || !/^\d+:$/.test(cols[0])) continue;
    const local = cols[1];
    if (local.slice(local.lastIndexOf(':') + 1).toUpperCase() !== hex) continue;
    if (cols[3] !== '0A') continue;
    return { uid: Number(cols[7]), inode: Number(cols[9]) };
  }
  return null;
}

/** Linux: the pid whose fd links hold `socket:[inode]`, exactly. */
export function pidOfSocketInode(inode: number, fds: Map<number, string[]>): number | null {
  const link = `socket:[${inode}]`;
  for (const [pid, links] of fds) if (links.includes(link)) return pid;
  return null;
}

/** Linux: the user name of a uid in /etc/passwd. */
export function userOfUid(uid: number, passwd: string): string | null {
  for (const line of passwd.split('\n')) {
    const cols = line.split(':');
    if (cols.length >= 3 && cols[2] === String(uid)) return cols[0] || null;
  }
  return null;
}

/** Windows `netstat -ano -p TCP`: the LISTENING row with the port on its local side; its pid. */
export function parseWindowsNetstat(out: string, port: number): number | null {
  for (const line of out.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0] !== 'TCP' || cols[3] !== 'LISTENING') continue;
    const local = cols[1];
    if (local.slice(local.lastIndexOf(':') + 1) !== String(port)) continue;
    const pid = Number(cols[4]);
    return Number.isInteger(pid) ? pid : null;
  }
  return null;
}

/** Windows `tasklist /FO CSV /NH`: the image name, unquoted; null when no task matched. */
export function parseTasklistName(out: string): string | null {
  const first = out.split(/\r?\n/).find(l => l.startsWith('"'));
  if (!first) return null;
  const m = /^"([^"]*)"/.exec(first);
  return m && m[1] ? m[1] : null;
}

async function listProcFds(): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  for (const entry of await fs.promises.readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const dir = path.join('/proc', entry, 'fd');
    try {
      const fds = await fs.promises.readdir(dir);
      const links: string[] = [];
      for (const fd of fds) {
        try { links.push(await fs.promises.readlink(path.join(dir, fd))); } catch { /* gone */ }
      }
      out.set(Number(entry), links);
    } catch { /* another user's, or gone */ }
  }
  return out;
}

async function onMac(port: number, run: NonNullable<PortHolderDeps['run']>): Promise<PortHolder | null> {
  try {
    const held = parseMacNetstat(await run('netstat', ['-anv', '-p', 'tcp']), port);
    if (held?.pid) return held;
  } catch { /* lsof next */ }
  try {
    return parseLsofListen(await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpcu']));
  } catch {
    return null;
  }
}

async function onLinux(port: number, deps: Required<Pick<PortHolderDeps, 'read' | 'listFds'>>): Promise<PortHolder | null> {
  let found: { uid: number; inode: number } | null = null;
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try { found = parseProcNetTcp(await deps.read(table), port); } catch { /* next */ }
    if (found) break;
  }
  if (!found) return null;
  let user: string | null = String(found.uid);
  try { user = userOfUid(found.uid, await deps.read('/etc/passwd')) ?? user; } catch { /* the uid then */ }
  let pid: number | null = null;
  try { pid = pidOfSocketInode(found.inode, await deps.listFds()); } catch { /* not visible */ }
  if (pid === null) return { pid: null, name: null, user };
  let name: string | null = null;
  try { name = (await deps.read(`/proc/${pid}/comm`)).trim() || null; } catch { /* gone */ }
  return { pid, name, user };
}

async function onWindows(port: number, run: NonNullable<PortHolderDeps['run']>): Promise<PortHolder | null> {
  let pid: number | null;
  try {
    pid = parseWindowsNetstat(await run('netstat', ['-ano', '-p', 'TCP']), port);
  } catch {
    return null;
  }
  if (pid === null) return null;
  let name: string | null = null;
  try { name = parseTasklistName(await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])); } catch { /* the pid then */ }
  return { pid, name, user: null };
}

/** The process listening on 127.0.0.1:<port> or on every address, or null when none is found. */
export async function findPortHolder(port: number, deps: PortHolderDeps = {}): Promise<PortHolder | null> {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? runFile;
  const read = deps.read ?? readFile;
  try {
    if (platform === 'darwin') return await onMac(port, run);
    if (platform === 'linux') return await onLinux(port, { read, listFds: deps.listFds ?? listProcFds });
    if (platform === 'win32') return await onWindows(port, run);
    return null;
  } catch {
    return null;
  }
}

/** How a Tars's own process names itself: the app's binary, or Electron's while it is developed. */
const TARS_NAMES = /^(tars|tars\.exe|tars helper.*)$/i;

/** Who holds the port, in words: "node (pid 4242)", "a process of the user bob", or "another process". */
export function holderWords(holder: PortHolder | null): string {
  if (holder?.pid && holder.name) return TARS_NAMES.test(holder.name) ? `another Tars (pid ${holder.pid})` : `${holder.name} (pid ${holder.pid})`;
  if (holder?.pid) return `a process (pid ${holder.pid})`;
  if (holder?.user) return `a process of the user ${holder.user}`;
  return 'another process';
}

/** The refusal's words, which the window and the agents read (core/api-listening.ts PortNotOurs). */
export function holderSentence(holder: PortHolder | null, port: number): string {
  return `Tars cannot use its port ${port}: ${holderWords(holder)} holds it, so no agent starts or resumes, `
    + 'since its token would go to that process. Quit it, then restart Tars.';
}
