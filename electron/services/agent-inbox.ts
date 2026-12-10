import * as fs from 'fs';
import { privatePath } from '../constants';
import { writeSecretFileSync } from '../utils/secret-file';
import type { MessageSender } from '../core/pty-manager';

/**
 * An agent's inbox (the agent inbox, PR 1): every message Tars hands an agent with a sender, kept with how it went and
 * who read it (reports/agent-inbox/PLAN.md; the Audit's C6 and C9).
 *
 * Recorded at the one place every typed message passes, writeProgrammaticInput (core/pty-manager.ts), and followed
 * through its callbacks: `waiting` when handed over, `held` while it waits for a person (a dialog, or the field),
 * `typed` once it is in, or `dropped` (its terminal went), `withdrawn` (its request was cancelled), `refused`. It only
 * goes forward. A message that starts or wakes a session is the launch's prompt instead, recorded where the launch hands
 * it over (services/agent-inbox-recorder.ts recordLaunched; the Audit's M1 on #713). Delivery does not change: a
 * message is still typed as before; the inbox is its copy, kept as the terminal had it (its look-alike sender lines
 * quoted, M3), which the agent reads again with its own terminal's token (GET /api/agents/:id/inbox, the orchestrator
 * server's inbox_read), and the window lists.
 *
 * Reading never erases (C6, M2): a read is recorded with the session that made it, and the agent always gets back every
 * message typed into its current session, or into its current terminal when there was no session to type it into, read
 * or not, and every message not typed yet or dropped. Whoever took the agent's token and reads with it hides nothing.
 *
 * Kept in ~/.tars-private (agents are not handed it: the messages carry the owner's words and the other agents' work),
 * written as the queue is (writeSecretFileSync: 0600, closed on Windows), a moment after the last change. Bounded per
 * agent, in count and in age, and a message's text in size.
 */

export const INBOX_FILE = () => privatePath('agent-inbox.json');
/** The most messages kept per agent: the oldest go first. */
export const INBOX_PER_AGENT_MAX = 200;
/** How long a message is kept. */
export const INBOX_KEEP_MS = 14 * 24 * 3_600_000;
/** The most of a message's text kept, in characters; the rest is cut, and said. */
export const INBOX_TEXT_MAX = 64 * 1024;

export type InboxState = 'waiting' | 'held' | 'typed' | 'dropped' | 'withdrawn' | 'refused';
const ENDED: ReadonlySet<InboxState> = new Set(['typed', 'dropped', 'withdrawn', 'refused']);

export interface InboxEntry {
  id: string;
  to: string;
  /** As Tars verified it (resolveCaller, the channels), never read from the text. */
  sender: MessageSender;
  /** The line Tars types before the message: its sender line, with the mark of a narrower mode. */
  header: string;
  text: string;
  /** The text was longer than INBOX_TEXT_MAX: what is kept is its start. */
  cut?: boolean;
  taskRef?: string;
  /** A note: it hands no work over. */
  note?: boolean;
  createdAt: string;
  state: InboxState;
  heldAt?: string;
  heldBy?: 'dialog' | 'field';
  typedAt?: string;
  /** The agent's session when it was typed in. */
  typedIntoSession?: string;
  /**
   * The terminal it was typed into: what finds it again for a CLI that registers no session (opencode, amp, grok), and
   * for the prompt a session started on, typed before its session registered (the Audit's M1 and M2 on #713).
   */
  typedIntoTerminal?: string;
  /** The prompt a session started on, handed over with the launch rather than typed (the Audit's M1 on #713). */
  launch?: boolean;
  endedAt?: string;
  reads: Array<{ at: string; session: string }>;
}

export interface InboxDeps {
  file: string;
  now?: () => number;
  /** How long after a change the file is written (0: at once). */
  writeDelayMs?: number;
}

export function createAgentInbox(deps: InboxDeps) {
  const now = deps.now ?? Date.now;
  const delay = deps.writeDelayMs ?? 500;
  const iso = () => new Date(now()).toISOString();
  let entries: InboxEntry[] = load(deps.file);
  let seq = 0;
  let timer: NodeJS.Timeout | null = null;

  const byId = (id: string) => entries.find(e => e.id === id);

  function prune(): void {
    const oldest = now() - INBOX_KEEP_MS;
    entries = entries.filter(e => Date.parse(e.createdAt) >= oldest);
    const count = new Map<string, number>();
    for (let i = entries.length - 1; i >= 0; i--) {
      const n = (count.get(entries[i].to) ?? 0) + 1;
      count.set(entries[i].to, n);
      if (n > INBOX_PER_AGENT_MAX) entries.splice(i, 1);
    }
  }

  function changed(): void {
    if (delay <= 0) { flush(); return; }
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, delay);
    timer.unref?.();
  }

  function flush(): void {
    if (timer) { clearTimeout(timer); timer = null; }
    writeSecretFileSync(deps.file, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  }

  /** Moves an entry forward; nothing moves one that has ended. */
  function move(id: string, change: (e: InboxEntry) => void): void {
    const e = byId(id);
    if (!e || ENDED.has(e.state)) return;
    change(e);
    changed();
  }

  return {
    add(to: string, m: { sender: MessageSender; header: string; text: string; taskRef?: string; note?: boolean; launch?: boolean }): string {
      const id = `in-${now().toString(36)}-${(seq++).toString(36)}`;
      const cut = m.text.length > INBOX_TEXT_MAX;
      entries.push({
        id, to, sender: m.sender, header: m.header,
        text: cut ? `${m.text.slice(0, INBOX_TEXT_MAX)}\n[Tars: the rest of this message, ${m.text.length - INBOX_TEXT_MAX} characters, is not kept here]` : m.text,
        ...(cut ? { cut: true } : {}),
        ...(m.taskRef ? { taskRef: m.taskRef } : {}),
        ...(m.note ? { note: true } : {}),
        ...(m.launch ? { launch: true } : {}),
        createdAt: iso(), state: 'waiting', reads: [],
      });
      prune();
      changed();
      return id;
    },
    held(id: string, by: 'dialog' | 'field'): void {
      move(id, e => { e.state = 'held'; e.heldAt = iso(); e.heldBy = by; });
    },
    typed(id: string, session: string | undefined, terminal?: string): void {
      move(id, e => {
        e.state = 'typed';
        e.typedAt = iso();
        if (session) e.typedIntoSession = session;
        if (terminal) e.typedIntoTerminal = terminal;
      });
    },
    ended(id: string, how: 'dropped' | 'withdrawn' | 'refused'): void {
      move(id, e => { e.state = how; e.endedAt = iso(); });
    },
    /**
     * What the agent reads (its own terminal's token, its current session and terminal): every message typed into that
     * session, or into that terminal when it was typed with no session (a CLI that registers none, a session's prompt),
     * read or not; every one not typed yet, or dropped, whatever its reads; and every one nobody has read yet. Each read
     * is recorded; none is hidden by it (C6, and the Audit's M2 on #713).
     */
    read(agentId: string, session: string, terminal = ''): InboxEntry[] {
      const at = iso();
      const ours = (e: InboxEntry) => e.state !== 'typed' || e.reads.length === 0
        || (e.typedIntoSession ? e.typedIntoSession === session : !!terminal && e.typedIntoTerminal === terminal);
      const out = entries.filter(e => e.to === agentId && e.state !== 'withdrawn' && e.state !== 'refused' && ours(e));
      for (const e of out) e.reads.push({ at, session });
      if (out.length) changed();
      return out.map(e => ({ ...e, reads: [...e.reads] }));
    },
    /** One entry, as a copy, or undefined: what a lesson's provenance is checked against (services/lessons.ts). Marks nothing. */
    get(id: string): InboxEntry | undefined {
      const e = byId(id);
      return e ? { ...e, reads: [...e.reads] } : undefined;
    },
    /** The window's listing: everything kept for the agent, oldest first. Marks nothing. */
    list(agentId: string): InboxEntry[] {
      return entries.filter(e => e.to === agentId).map(e => ({ ...e, reads: [...e.reads] }));
    },
    flush,
  };
}

/** What the file holds, or nothing: a file that does not parse is set aside beside it, never written over unread. */
function load(file: string): InboxEntry[] {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  try {
    const parsed = JSON.parse(text) as { entries?: unknown };
    return Array.isArray(parsed.entries) ? (parsed.entries as InboxEntry[]).filter(e => e && typeof e.id === 'string' && typeof e.to === 'string') : [];
  } catch {
    try { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); } catch { /* left: the next write replaces it */ }
    console.warn(`[agent-inbox] ${file} does not parse: set aside, the inbox starts empty`);
    return [];
  }
}

export type AgentInbox = ReturnType<typeof createAgentInbox>;

let inbox: AgentInbox | undefined;
/** The process's inbox, on ~/.tars-private/agent-inbox.json. */
export function agentInbox(): AgentInbox {
  return (inbox ??= createAgentInbox({ file: INBOX_FILE() }));
}
/** Test seam. */
export function resetAgentInbox(next?: AgentInbox): void {
  inbox = next;
}
