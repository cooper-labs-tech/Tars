import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { privatePath } from '../constants';
import { writeSecretFileSync } from '../utils/secret-file';
import { phoneText } from './mobile/phone-reads';
import { tellPhones } from './mobile/phone-news';

/**
 * The owner's inbox (reports/mobile/PLAN.md § 3.1 and PR 3; the Audit's S10 and S12): every message Tars or a
 * project's orchestrator sends the owner, kept as the relay takes it (hermes-relay.ts, `relaySend`: sent, or waiting
 * for Hermes), until the app takes the relay's place (PR 9). A message the relay refuses is not kept: the inbox holds
 * what the owner was sent. A paired phone reads it (`GET /api/mobile/v1/inbox`), and the window the same list
 * (`inbox:list`, told of each new item by `inbox:changed`).
 *
 * - Each item carries its sender apart from its text, from Tars's own record: the agent the route knew as its caller
 *   (`send_telegram`, `ask_user`), or Tars for everything else. Never from the text, which an agent wrote: an agent's
 *   heading "Tars:" stays text, and the app shows the sender apart (S10).
 * - Kept in ~/.tars-private, 0600: in ~/.tars, which every agent may write, a sender could be rewritten.
 * - Kept cleaned line by line, masked and cut (phone-reads.ts), so the file holds no key either.
 * - The last 200, none older than 30 days, read newest first. A file edited by hand is read without what is not an item.
 * - Each item keeps, apart, where a reply to it goes (`to`: the message's ref, its project's path, the chat it came
 *   from), as the relay's own list of what it sent keeps them (PR 4, step 4d): a phone's reply goes where a reply on
 *   Telegram to the same message goes. Nobody reads it: `shown` never gives it, to the phones nor to the window.
 */

export const INBOX_MAX = 200;
export const INBOX_DAYS = 30;
export const INBOX_TEXT_MAX = 4_096;
const NAME_MAX = 64;
const DAY_MS = 24 * 3_600_000;
const KINDS = ['question', 'report', 'sentry'] as const;
type Kind = (typeof KINDS)[number];

export interface InboxItem {
  id: string;
  at: string;
  kind: Kind;
  project?: string;
  from: { kind: 'tars' } | { kind: 'agent'; id: string; name: string };
  text: string;
  cut?: true;
}

/** Where a reply to an item goes, as the relay's list of what it sent says it: kept with the item, read by nobody. */
export interface ReplyTo {
  ref: string;
  projectPath?: string;
  chatId?: string;
}

type Kept = InboxItem & { to?: ReplyTo };

const FILE = () => privatePath('owner-inbox.json');
const REF_MAX = 256;

/** The item's `to`, when it has the shape Tars writes; an item without one, or kept before 4d, has none. */
const toOf = (x: unknown): ReplyTo | undefined => {
  if (!x || typeof x !== 'object') return undefined;
  const t = x as Record<string, unknown>;
  if (typeof t.ref !== 'string' || !t.ref || t.ref.length > REF_MAX) return undefined;
  if (t.projectPath !== undefined && typeof t.projectPath !== 'string') return undefined;
  if (t.chatId !== undefined && typeof t.chatId !== 'string') return undefined;
  return { ref: t.ref, ...(t.projectPath ? { projectPath: t.projectPath } : {}), ...(t.chatId ? { chatId: t.chatId } : {}) };
};

const isItem = (x: unknown): x is InboxItem => {
  if (!x || typeof x !== 'object') return false;
  const i = x as Record<string, unknown>;
  const from = i.from as Record<string, unknown> | undefined;
  return typeof i.id === 'string' && typeof i.at === 'string' && Number.isFinite(Date.parse(i.at))
    && KINDS.includes(i.kind as Kind) && typeof i.text === 'string'
    && (i.project === undefined || typeof i.project === 'string') && (i.cut === undefined || i.cut === true)
    && !!from && (from.kind === 'tars' || (from.kind === 'agent' && typeof from.id === 'string' && typeof from.name === 'string'));
};

function load(): Kept[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return Array.isArray(parsed)
      ? parsed.filter(isItem).map((i) => {
        const to = toOf((i as { to?: unknown }).to);
        return to ? { ...i, to } : i;
      })
      : [];
  } catch {
    // No inbox yet, or a file that is not JSON: an empty inbox, as an item of the wrong shape is no item.
    return [];
  }
}

const recent = <T extends InboxItem>(items: T[], now: number) => items.filter((i) => Date.parse(i.at) >= now - INBOX_DAYS * DAY_MS);
/** Newest first; two of the same millisecond keep their order, the later kept first. */
const newestFirst = <T extends InboxItem>(items: T[]) => [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

/**
 * The lines Tars wrote, and no other (the Audit's S4 on 3e): every composer joins its lines with \n, so a newline,
 * alone or after a \r, is a line; any other break (a lone \r, U+0085, U+2028, U+2029) came with an outside text that
 * Tars put on one line, a PR's title or an agent's words, and is a space, or it would show as one more line of a
 * message from Tars.
 */
const ownLines = (s: string) => s.replace(/\r\n/g, '\n').replace(/[\r\u0085\u{2028}\u{2029}]/gu, ' ');

/**
 * An item as a reader gets it: its text on the lines Tars wrote, cleaned line by line, masked and cut; its project and
 * its sender's name cleaned on one line; nothing else of it. The same when it is kept and when it is read, so an item
 * written into the file by hand is read as one Tars kept (the Audit's N38 on 3e).
 */
function shown(i: InboxItem): InboxItem {
  const text = phoneText(ownLines(i.text), INBOX_TEXT_MAX, true);
  const project = i.project === undefined ? '' : phoneText(i.project, NAME_MAX, false).text;
  return {
    id: i.id,
    at: i.at,
    kind: i.kind,
    ...(project ? { project } : {}),
    from: i.from.kind === 'agent' ? { kind: 'agent', id: i.from.id, name: phoneText(i.from.name || i.from.id, NAME_MAX, false).text } : { kind: 'tars' },
    text: text.text,
    ...(i.cut || text.cut ? { cut: true as const } : {}),
  };
}

/**
 * A message the relay took for the owner. `from` is the agent its route knew as the caller; absent, Tars. Its `ref`,
 * project and chat are kept apart, as where a reply to it goes.
 */
export function keepForOwner(
  message: { text: string; kind: Kind; ref?: string; projectPath?: string; chatId?: string; from?: { agentId: string; name: string } },
  now: number = Date.now(),
): void {
  const to = toOf({ ref: message.ref, projectPath: message.projectPath, chatId: message.chatId });
  const item: Kept = {
    ...shown({
      id: randomUUID(),
      at: new Date(now).toISOString(),
      kind: message.kind,
      ...(message.projectPath ? { project: path.basename(message.projectPath) || message.projectPath } : {}),
      from: message.from ? { kind: 'agent', id: message.from.agentId, name: message.from.name || message.from.agentId } : { kind: 'tars' },
      text: message.text,
    }),
    ...(to ? { to } : {}),
  };
  const kept = newestFirst(recent([item, ...load()], now)).slice(0, INBOX_MAX);
  try {
    writeSecretFileSync(FILE(), JSON.stringify(kept));
  } catch (err) {
    // The message has gone to the relay all the same: the inbox missing it is said here, not made the sender's failure.
    console.error('[inbox] could not keep a message for the owner:', err instanceof Error ? err.message : err);
    return;
  }
  tellPhones('inbox');
}

/**
 * The inbox, newest first: what the phones and the window read. Each item as `shown` makes it; none dated later than
 * now, which would stay at the top for as long as its date is ahead (N38). Such an item stays in the file, so a clock
 * set back a moment loses no message: it is listed when its time comes.
 */
export function ownerInbox(now: number = Date.now()): InboxItem[] {
  return listed(now).map(shown);
}

const listed = (now: number): Kept[] => newestFirst(recent(load(), now).filter((i) => Date.parse(i.at) <= now)).slice(0, INBOX_MAX);

/**
 * An item the inbox lists now, as a reader gets it, with where a reply to it goes: for a phone's reply (PR 4, step 4d),
 * never for a reader. An item the inbox does not list (unknown, past 30 days, dated ahead) is none.
 */
export function inboxItemForReply(id: string, now: number = Date.now()): { item: InboxItem; to?: ReplyTo } | undefined {
  const found = listed(now).find((i) => i.id === id);
  return found ? { item: shown(found), ...(found.to ? { to: found.to } : {}) } : undefined;
}
