import * as fs from 'fs';
import * as path from 'path';
import { redactSecrets } from '../utils/redact-secrets';

/**
 * The conversations of the last 30 days, listed to be taken up as agents (3.0.0's first run, the owner's "Celles des
 * 30 jours"). The plan, and the Audit's two reads of it: reports/resume-30-days/PLAN.md and AUDIT.md in the project
 * folder; recent-conversations.test.ts says each way this goes wrong.
 *
 * Only metadata leaves a file: the id, the folder the CLI wrote, the last activity, the CLI's own title (masked), the
 * model, the account's organisation. Never a whole file: its head (64 KB) and its tail (256 KB); a file last modified
 * before the window is not opened. One read goes beyond metadata, accepted by the Audit: whether the first message
 * starts with Tars's identity line, a comparison with a constant that keeps nothing.
 *
 * Formats measured read-only (PLAN.md section 1): Claude Code 2.1.345 (`~/.claude/projects/<folder>/<id>.jsonl`,
 * `ai-title`, `session-owner`), codex 0.163 (`$CODEX_HOME/sessions/.../rollout-*-<id>.jsonl`, `session_meta`,
 * `turn_context`, `session_index.jsonl`). Pi's are not read until they are measured.
 */

export type ConversationProvider = 'claude' | 'codex' | 'pi';

export interface RecentConversation {
  key: string;
  provider: ConversationProvider;
  id: string;
  folder: string;
  folderExists: boolean;
  /** Why the folder fails the guards of a project the user adds; null when it passes. */
  folderIssue: string | null;
  /** The CLI's own title, masked; null when it has none, or nothing is left once masked. */
  title: string | null;
  lastActiveAt: string;
  model: string | null;
  /** Claude Code: the Tars account of its organisation; null for another CLI, or no `session-owner` line. */
  account: { id: string; label: string } | 'ambiguous' | 'unknown' | null;
  /** Claude Code: the organisation uuid its `session-owner` line names, which groups an unknown account's. */
  organization: string | null;
  held: { agentId: string; name: string } | null;
  /** Whether a process holds its file open; null when that cannot be told (Windows). */
  openElsewhere: boolean | null;
  cliInstalled: boolean;
  /** Why its lines could not be read: the line's number and kind, never its text. */
  unreadable?: string;
}

export interface ConversationSource {
  key: string;
  label: string;
  path: string;
  state: 'read' | 'unreadable' | 'absent';
  count: number;
  code?: string;
  error?: string;
}

export interface RecentConversationsResult {
  conversations: RecentConversation[];
  skipped: { begunByTars: number; subagents: number; oneShot: number; olderThan: number };
  sources: ConversationSource[];
  readAt: string;
}

export interface RecentConversationsOptions {
  home: string;
  codexHome: string;
  /** Pi's session folder; absent: Pi is not listed as a source. */
  piDir?: string;
  now?: number;
  days?: number;
  /** The sessions Tars's agents and chats hold. */
  held: Array<{ agentId: string; name: string; sessionIds: string[] }>;
  /** Tars's Claude accounts, with the organisation `claude auth status` gave for each. */
  accounts: Array<{ id: string; label: string; organization: string | null }>;
  /**
   * Accounts whose `projects/` is a folder of their own, not the link to ~/.claude/projects (provision.ts
   * projectsProblem): each a source of its own, its conversations that account's (the Audit's E.3).
   */
  claudeRoots?: Array<{ accountId: string; label: string; dir: string }>;
  /** Secrets Tars holds, masked out of titles as the trace scrubber masks them. */
  secrets?: string[];
  onProgress?: (e: { key: string; state: 'reading' | ConversationSource['state']; count: number }) => void;
  openElsewhere?: (file: string) => Promise<boolean | null>;
  cliInstalled?: (provider: ConversationProvider) => boolean;
  platform?: NodeJS.Platform;
}

const HEAD = 64 * 1024;
const TAIL = 256 * 1024;
const MARK = '[Tars: you are agent';
const DAY = 86_400_000;

// ---- the title, masked (the Audit's B.1) -------------------------------------------------------------------------

const MASK = '•••';

/** A title as it may be shown and stored: secrets, keys, long hex and digit runs masked; null when nothing is left. */
export function maskTitle(raw: unknown, secrets: readonly string[] = []): string | null {
  if (typeof raw !== 'string') return null;
  let t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  for (const s of secrets) if (s && s.length >= 8) t = t.split(s).join(MASK);
  t = redactSecrets(t).replace(/\S*\[redacted\]\S*/g, MASK);
  // Long hex and digit runs, and any token as long as a key, whatever its pattern.
  t = t.replace(/[0-9a-fA-F]{20,}/g, MASK).replace(/\d{12,}/g, MASK).replace(/[A-Za-z0-9_\-]{32,}/g, MASK);
  const left = t.split(MASK).join('').replace(/[^\p{L}\p{N}]/gu, '');
  if (!left) return null;
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}

// ---- the folder's guards (the Audit's B.4) -----------------------------------------------------------------------

const SYSTEM_FOLDERS = [
  '/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/opt', '/Applications', '/dev', '/proc',
  '/sys', '/boot', '/var/root', '/private/var/root',
];
/** The folders that hold homes, refused themselves, never what is below them (the Audit's nit, second read). */
const HOME_PARENTS = ['/Users', '/home', '/root'];
const WINDOWS_SYSTEM = ['\\windows', '\\program files', '\\program files (x86)', '\\programdata'];

/**
 * Why `folder` could not be a project the user adds, or null. It comes from a file any program of the account can
 * write: an absolute path; not a root, the home folder, a folder that holds homes, or a system folder; not inside
 * Tars's or a CLI's own folders. Checked by its spelling and by its real path, so a link leads around nothing.
 */
export function folderIssueOf(folder: string, o: { home: string; codexHome: string; piDir?: string; platform?: NodeJS.Platform }): string | null {
  const platform = o.platform ?? process.platform;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (typeof folder !== 'string' || !folder || !p.isAbsolute(folder)) return 'it is not an absolute path';
  const fold = (x: string) => (platform === 'darwin' || platform === 'win32' ? x.toLowerCase() : x);
  const norm = (x: string) => fold(p.resolve(x)).replace(/[\\/]+$/, '') || p.sep;
  const inside = (x: string, dir: string) => { const d = norm(dir); return x === d || x.startsWith(d + p.sep); };
  const own = [
    [p.join(o.home, '.tars'), '~/.tars'], [p.join(o.home, '.tars-private'), '~/.tars-private'],
    [p.join(o.home, '.claude'), '~/.claude'], [p.join(o.home, '.claude-accounts'), '~/.claude-accounts'],
    [o.codexHome, 'CODEX_HOME'], [p.join(o.home, '.pi'), '~/.pi'], ...(o.piDir ? [[o.piDir, "Pi's sessions"]] : []),
  ] as Array<[string, string]>;
  let real: string | null = null;
  try { real = fs.realpathSync.native(folder); } catch { /* gone: its spelling alone */ }
  for (const spelling of real && real !== folder ? [folder, real] : [folder]) {
    const x = norm(spelling);
    const via = spelling === folder ? '' : ` (it leads to ${real})`;
    if (x === norm(p.parse(x).root)) return `it is the root of the disk${via}`;
    if (x === norm(o.home)) return `it is the home folder itself${via}`;
    if (x === norm(p.dirname(o.home))) return `it is the folder that holds the homes${via}`;
    for (const [dir, name] of own) if (inside(x, dir)) return `it is inside ${name}, Tars's or a CLI's own folder${via}`;
    if (platform === 'win32') {
      const rest = x.slice(p.parse(x).root.length - 1);
      if (WINDOWS_SYSTEM.some(s => rest === s || rest.startsWith(s + '\\'))) return `it is a system folder${via}`;
      if (rest === '\\users') return `it is the folder that holds the homes${via}`;
    } else {
      if (SYSTEM_FOLDERS.some(s => x === fold(s) || x.startsWith(fold(s) + '/'))) return `it is a system folder${via}`;
      if (HOME_PARENTS.some(s => x === fold(s))) return `it is the folder that holds the homes${via}`;
    }
  }
  return null;
}

// ---- reading a file's head and tail ------------------------------------------------------------------------------

interface Lines { head: unknown[]; tail: unknown[]; badLine: number | null; whole: boolean }

/** Its head and tail, as parsed lines. `badLine`: the first line of the head that is not JSON, by its number. */
function readEnds(file: string, size: number): Lines {
  const fd = fs.openSync(file, 'r');
  try {
    const whole = size <= HEAD + TAIL;
    const headBuf = Buffer.alloc(Math.min(size, whole ? size : HEAD));
    fs.readSync(fd, headBuf, 0, headBuf.length, 0);
    const headText = headBuf.toString('utf8');
    let headLines = headText.split('\n');
    if (!whole) headLines = headLines.slice(0, -1);
    let badLine: number | null = null;
    const head: unknown[] = [];
    headLines.forEach((l, i) => {
      if (!l.trim()) return;
      try { head.push(JSON.parse(l)); } catch { if (badLine === null && !(whole && i === headLines.length - 1 && i > 0)) badLine = i + 1; }
    });
    if (whole) return { head, tail: head, badLine, whole };
    const tailBuf = Buffer.alloc(TAIL);
    fs.readSync(fd, tailBuf, 0, TAIL, size - TAIL);
    const tail: unknown[] = [];
    for (const l of tailBuf.toString('utf8').split('\n').slice(1)) {
      if (!l.trim()) continue;
      try { tail.push(JSON.parse(l)); } catch { /* a line being written */ }
    }
    return { head, tail, badLine, whole };
  } finally {
    fs.closeSync(fd);
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const lastOf = <T>(lines: unknown[], pick: (o: Obj) => T | null | undefined): T | null => {
  for (let i = lines.length - 1; i >= 0; i--) { const o = lines[i]; if (isObj(o)) { const v = pick(o); if (v != null) return v; } }
  return null;
};
const firstOf = <T>(lines: unknown[], pick: (o: Obj) => T | null | undefined): T | null => {
  for (const o of lines) if (isObj(o)) { const v = pick(o); if (v != null) return v; }
  return null;
};
/** A message's first text, as Claude Code or codex writes it. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) for (const c of content) if (isObj(c) && typeof c.text === 'string') return c.text;
  return '';
}
const segments = (folder: string) => folder.split(/[\\/]+/);
function inTarsTree(folder: string, home: string): boolean {
  const s = segments(folder);
  if (s.includes('.worktrees')) return true;
  for (let i = 0; i < s.length - 1; i++) if (s[i] === '.claude' && s[i + 1] === 'worktrees') return true;
  const tars = path.join(home, '.tars');
  return folder === tars || folder.startsWith(tars + path.sep);
}

// ---- the listing -------------------------------------------------------------------------------------------------

export async function listRecentConversations(o: RecentConversationsOptions): Promise<RecentConversationsResult> {
  const now = o.now ?? Date.now();
  const cutoff = now - (o.days ?? 30) * DAY;
  const skipped = { begunByTars: 0, subagents: 0, oneShot: 0, olderThan: 0 };
  const conversations: RecentConversation[] = [];
  const sources: ConversationSource[] = [];
  const heldBy = new Map<string, { agentId: string; name: string }>();
  for (const h of o.held) for (const s of h.sessionIds) if (s) heldBy.set(s, { agentId: h.agentId, name: h.name });
  const guards = { home: o.home, codexHome: o.codexHome, piDir: o.piDir, platform: o.platform };
  const installed = (p: ConversationProvider) => (o.cliInstalled ? o.cliInstalled(p) : true);
  const tilde = (p: string) => (p.startsWith(o.home + path.sep) ? `~${p.slice(o.home.length)}` : p);
  const exists = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

  const base = (provider: ConversationProvider, id: string, mtime: number) => ({
    key: `${provider}:${id}`, provider, id, folder: '', folderExists: false, folderIssue: 'its lines could not be read', title: null,
    lastActiveAt: new Date(mtime).toISOString(), model: null, account: null, organization: null, held: heldBy.get(id) ?? null,
    openElsewhere: null, cliInstalled: installed(provider),
  }) as RecentConversation;

  const finish = async (c: RecentConversation, file: string) => {
    c.folderExists = exists(c.folder);
    c.folderIssue = folderIssueOf(c.folder, guards);
    c.openElsewhere = o.openElsewhere ? await o.openElsewhere(file) : false;
    conversations.push(c);
  };

  /** One source read: its folders listed, each failure its errno and one sentence; the rest goes on. */
  const source = async (key: string, label: string, dir: string, read: () => Promise<number>) => {
    o.onProgress?.({ key, state: 'reading', count: 0 });
    let entry: ConversationSource;
    if (!fs.existsSync(dir)) entry = { key, label, path: tilde(dir), state: 'absent', count: 0 };
    else {
      try {
        entry = { key, label, path: tilde(dir), state: 'read', count: await read() };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'EIO';
        entry = { key, label, path: tilde(dir), state: 'unreadable', count: 0, code, error: `${label}: ${tilde(dir)} could not be read (${code}).` };
      }
    }
    sources.push(entry);
    o.onProgress?.({ key: entry.key, state: entry.state, count: entry.count });
  };

  // Claude Code: every account's transcripts are in ~/.claude/projects (accounts 2+ link theirs there, provision.ts),
  // but for an account whose projects folder is its own, read as a source of its own.
  const one = o.accounts.find(a => a.id === 'default');
  const roots: Array<{ accountId: string | null; key: string; label: string; dir: string }> = [
    { accountId: null, key: 'claude:default', label: `Claude Code${one ? ` · ${one.label}` : ''}`, dir: path.join(o.home, '.claude', 'projects') },
    ...(o.claudeRoots ?? []).map(r => ({ accountId: r.accountId, key: `claude:${r.accountId}`, label: `Claude Code · ${r.label}`, dir: r.dir })),
  ];
  for (const root of roots) {
  const projects = root.dir;
  await source(root.key, root.label, projects, async () => {
    let count = 0;
    for (const dir of fs.readdirSync(projects, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const at = path.join(projects, dir.name);
      for (const e of fs.readdirSync(at, { withFileTypes: true })) {
        const file = path.join(at, e.name);
        if (e.isDirectory()) { skipped.subagents += countJsonl(file, cutoff); continue; }
        if (!e.name.endsWith('.jsonl')) continue;
        const st = fs.statSync(file);
        if (st.mtimeMs < cutoff) { skipped.olderThan++; continue; }
        const id = e.name.slice(0, -'.jsonl'.length);
        const c = base('claude', id, st.mtimeMs);
        let lines: Lines;
        try { lines = readEnds(file, st.size); } catch { c.unreadable = 'it could not be opened'; await finish(c, file); count++; continue; }
        const folder = firstOf(lines.head, x => str(x.cwd));
        if (lines.badLine !== null && (!folder || lines.badLine === 1)) { c.unreadable = `line ${lines.badLine} is not JSON`; conversations.push(c); count++; continue; }
        if (!folder) { c.unreadable = 'no line names its folder'; conversations.push(c); count++; continue; }
        const first = firstOf(lines.head, x => (x.type === 'user' && x.isMeta !== true && isObj(x.message) ? textOf(x.message.content) : null));
        if (inTarsTree(folder, o.home) || (first ?? '').startsWith(MARK)) { skipped.begunByTars++; continue; }
        const all = lines.whole ? lines.head : [...lines.head, ...lines.tail];
        const ended = lastOf(all, x => (typeof x.timestamp === 'string' && !Number.isNaN(Date.parse(x.timestamp)) ? Date.parse(x.timestamp) : null));
        if ((ended ?? st.mtimeMs) < cutoff) { skipped.olderThan++; continue; }
        const org = lastOf(all, x => (x.type === 'session-owner' ? str(x.organizationUuid) : null));
        const mine = org ? o.accounts.filter(a => a.organization === org) : [];
        // An account's own folder is that account's; elsewhere, its organisation's. No session-owner line: nobody can
        // tell among several accounts (the Audit's E.2), so it is unknown then, as an organisation Tars does not have.
        const owner = root.accountId ? o.accounts.find(a => a.id === root.accountId) : undefined;
        Object.assign(c, {
          folder,
          title: maskTitle(lastOf(all, x => (x.type === 'custom-title' ? str(x.customTitle) ?? str(x.title) : x.type === 'ai-title' ? str(x.aiTitle) : null)), o.secrets),
          lastActiveAt: new Date(ended ?? st.mtimeMs).toISOString(),
          model: lastOf(all, x => (x.type === 'assistant' && isObj(x.message) ? str(x.message.model) : null)),
          organization: org,
          account: owner ? { id: owner.id, label: owner.label }
            : !org ? (o.accounts.length > 1 ? 'unknown' : null)
              : mine.length === 1 ? { id: mine[0].id, label: mine[0].label } : mine.length > 1 ? 'ambiguous' : 'unknown',
        });
        await finish(c, file);
        count++;
      }
    }
    return count;
  });
  }

  // Codex: rollouts of interactive sessions (cli, vscode); one-shot runs (exec) and subagents counted.
  const sessions = path.join(o.codexHome, 'sessions');
  await source('codex', 'Codex', sessions, async () => {
    const index = new Map<string, { name: string | null; at: number | null }>();
    try {
      for (const l of fs.readFileSync(path.join(o.codexHome, 'session_index.jsonl'), 'utf8').split('\n')) {
        try {
          const x = JSON.parse(l);
          if (isObj(x) && str(x.id)) index.set(x.id as string, { name: str(x.thread_name), at: typeof x.updated_at === 'string' ? Date.parse(x.updated_at) : null });
        } catch { /* a line being written */ }
      }
    } catch { /* no index: no titles */ }
    let count = 0;
    for (const file of rollouts(sessions)) {
      const st = fs.statSync(file);
      if (st.mtimeMs < cutoff) { skipped.olderThan++; continue; }
      const named = /-([0-9a-fA-F-]{36})\.jsonl$/.exec(path.basename(file));
      const c = base('codex', named ? named[1] : path.basename(file), st.mtimeMs);
      let lines: Lines;
      try { lines = readEnds(file, st.size); } catch { c.unreadable = 'it could not be opened'; conversations.push(c); count++; continue; }
      const meta = firstOf(lines.head, x => (x.type === 'session_meta' && isObj(x.payload) ? x.payload : null));
      if (!meta) { c.unreadable = lines.badLine !== null ? `line ${lines.badLine} is not JSON` : 'no session_meta line'; conversations.push(c); count++; continue; }
      const kind = meta.source;
      if (kind === 'exec') { skipped.oneShot++; continue; }
      if (kind !== 'cli' && kind !== 'vscode') { skipped.subagents++; continue; }
      const id = str(meta.id) ?? c.id;
      const folder = str(meta.cwd) ?? '';
      const first = firstOf(lines.head, x => {
        if (x.type !== 'response_item' || !isObj(x.payload) || x.payload.type !== 'message' || x.payload.role !== 'user') return null;
        const t = textOf(x.payload.content);
        return t.trimStart().startsWith('<') ? null : t;
      });
      if (inTarsTree(folder, o.home) || (first ?? '').startsWith(MARK)) { skipped.begunByTars++; continue; }
      const all = lines.whole ? lines.head : [...lines.head, ...lines.tail];
      const indexed = index.get(id);
      const ended = indexed?.at ?? lastOf(all, x => (typeof x.timestamp === 'string' && !Number.isNaN(Date.parse(x.timestamp)) ? Date.parse(x.timestamp) : null));
      if ((ended ?? st.mtimeMs) < cutoff) { skipped.olderThan++; continue; }
      Object.assign(c, {
        key: `codex:${id}`, id, folder, held: heldBy.get(id) ?? null,
        title: maskTitle(indexed?.name ?? null, o.secrets),
        lastActiveAt: new Date(ended ?? st.mtimeMs).toISOString(),
        model: lastOf(all, x => (x.type === 'turn_context' && isObj(x.payload) ? str(x.payload.model) : null)),
      });
      if (!folder) { c.unreadable = 'no line names its folder'; conversations.push(c); count++; continue; }
      await finish(c, file);
      count++;
    }
    return count;
  });

  // Pi: its format is still to be measured (PLAN.md section 10): said, never guessed.
  if (o.piDir) {
    const key = 'pi';
    o.onProgress?.({ key, state: 'reading', count: 0 });
    const entry: ConversationSource = fs.existsSync(o.piDir)
      ? { key, label: 'Pi', path: tilde(o.piDir), state: 'unreadable', count: 0, code: 'ENOTSUP', error: "Pi: its sessions are not read yet, their format is still to be measured." }
      : { key, label: 'Pi', path: tilde(o.piDir), state: 'absent', count: 0 };
    sources.push(entry);
    o.onProgress?.({ key, state: entry.state, count: 0 });
  }

  conversations.sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));
  return { conversations, skipped, sources, readAt: new Date(now).toISOString() };
}

/** Subagent transcripts under a conversation's folder, modified in the window. */
function countJsonl(dir: string, cutoff: number): number {
  let n = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith('.jsonl')) { try { if (fs.statSync(p).mtimeMs >= cutoff) n++; } catch { /* gone */ } }
    }
  };
  walk(dir, 0);
  return n;
}

/** Every rollout under sessions/<y>/<m>/<d>/. */
function rollouts(sessions: string): string[] {
  const out: string[] = [];
  const numbered = (d: string) => fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory() && /^\d+$/.test(e.name)).map(e => path.join(d, e.name));
  for (const y of numbered(sessions)) for (const m of numbered(y)) for (const d of numbered(m)) {
    for (const f of fs.readdirSync(d)) if (f.startsWith('rollout-') && f.endsWith('.jsonl')) out.push(path.join(d, f));
  }
  return out;
}
