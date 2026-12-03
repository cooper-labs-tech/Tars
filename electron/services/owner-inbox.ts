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

const FILE = () => privatePath('owner-inbox.json');

const isItem = (x: unknown): x is InboxItem => {
  if (!x || typeof x !== 'object') return false;
  const i = x as Record<string, unknown>;
  const from = i.from as Record<string, unknown> | undefined;
  return typeof i.id === 'string' && typeof i.at === 'string' && Number.isFinite(Date.parse(i.at))
    && KINDS.includes(i.kind as Kind) && typeof i.text === 'string'
    && (i.project === undefined || typeof i.project === 'string') && (i.cut === undefined || i.cut === true)
    && !!from && (from.kind === 'tars' || (from.kind === 'agent' && typeof from.id === 'string' && typeof from.name === 'string'));
};

function load(): InboxItem[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    // No inbox yet, or a file that is not JSON: an empty inbox, as an item of the wrong shape is no item.
    return [];
  }
}

const recent = (items: InboxItem[], now: number) => items.filter((i) => Date.parse(i.at) >= now - INBOX_DAYS * DAY_MS);
/** Newest first; two of the same millisecond keep their order, the later kept first. */
const newestFirst = (items: InboxItem[]) => [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

/** A message the relay took for the owner. `from` is the agent its route knew as the caller; absent, Tars. */
export function keepForOwner(
  message: { text: string; kind: Kind; projectPath?: string; from?: { agentId: string; name: string } },
  now: number = Date.now(),
): void {
  const text = phoneText(message.text, INBOX_TEXT_MAX, true);
  const project = message.projectPath ? phoneText(path.basename(message.projectPath) || message.projectPath, NAME_MAX, false).text : undefined;
  const item: InboxItem = {
    id: randomUUID(),
    at: new Date(now).toISOString(),
    kind: message.kind,
    ...(project ? { project } : {}),
    from: message.from
      ? { kind: 'agent', id: message.from.agentId, name: phoneText(message.from.name || message.from.agentId, NAME_MAX, false).text }
      : { kind: 'tars' },
    text: text.text,
    ...(text.cut ? { cut: true as const } : {}),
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

/** The inbox, newest first: what the phones and the window read. */
export function ownerInbox(now: number = Date.now()): InboxItem[] {
  return newestFirst(recent(load(), now)).slice(0, INBOX_MAX);
}
