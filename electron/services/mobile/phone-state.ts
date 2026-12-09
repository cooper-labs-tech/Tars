import * as path from 'path';
import { createHash } from 'crypto';
import type { AgentStatus } from '../../types';
import type { Chat } from '../chats';
import type { NumberedItem } from '../chat-history';
import { historyOf } from '../chat-history';
import { phoneText } from './phone-reads';

/**
 * What a paired phone reads of the fleet and of a thread, `GET /state` and `GET /threads/:id/history`
 * (reports/mobile/PLAN.md § 3.1, PR 3; board 05). The window's own records, read as the Chat page reads them:
 *
 * - A thread is a chat: Main, run by the project's orchestrator, or another, run by the agent made for it. Its runner is
 *   the one the fleet confirms (`runnerOf`, core/chat-slots.ts): chats.json is in ~/.tars, which every agent may write,
 *   so a record naming an agent neither lends the chat that agent's details nor hides the agent from the list.
 * - Every other agent of the fleet is a row of its own, with no thread: what it says is in its terminal.
 * - What needs the owner comes first: an agent, or a chat's runner, that has an ask Tars holds or a question still open,
 *   by Tars's own records, never by what an agent reports of itself. Then the rest, newest activity first.
 * - Only the fields listed go. A title or a name is cleaned, masked and cut (phone-reads.ts): an automatic title is
 *   made of the first words of a conversation.
 * - A thread's items are `chat:history`'s, paged 100 at a time (200 at most), each text cleaned line by line, masked
 *   and cut at 8,000 characters, saying so.
 * - Each row carries its project's key, by which the phone sends the project a message
 *   (`POST /projects/:key/messages`, phone-acts.ts): the same for every row of a project, never its path, and of
 *   characters a URL's path takes as they are, whatever the folder's name holds.
 */

export const STATE_CUTS = { name: 64, title: 120, model: 64, item: 8_000 } as const;
export const HISTORY_LIMIT = 100;
export const HISTORY_LIMIT_MAX = 200;

const line = (s: string, max: number) => phoneText(s, max, false).text;
const project = (projectPath: string) => line(path.basename(projectPath) || projectPath, STATE_CUTS.name);
/** A project's key: 16 hex characters of its path's SHA-256. */
export const projectKeyOf = (projectPath: string): string => createHash('sha256').update(projectPath).digest('hex').slice(0, 16);
const time = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : 0;
};

export interface StateInput {
  agents: AgentStatus[];
  chats: Chat[];
  runnerOf: (chat: Chat) => AgentStatus | undefined;
  asks: Array<{ agentId: string }>;
  questions: Array<{ agentId: string }>;
  now: number;
}

export function stateForPhone(input: StateInput) {
  const asking = new Set(input.asks.map((a) => a.agentId));
  const questioning = new Set(input.questions.map((q) => q.agentId));
  const needsOf = (id: string | undefined) => {
    const needs = { ...(id && asking.has(id) ? { ask: true as const } : {}), ...(id && questioning.has(id) ? { question: true as const } : {}) };
    return Object.keys(needs).length ? { needs } : {};
  };
  const runners = new Set<string>();
  const chats = input.chats.map((chat) => {
    const runner = input.runnerOf(chat);
    if (runner) runners.add(runner.id);
    const snoozed = time(chat.snoozedUntil) > input.now;
    return {
      kind: 'chat' as const,
      id: chat.id,
      thread: chat.id,
      name: line(chat.title, STATE_CUTS.title),
      number: chat.number,
      project: project(chat.projectPath),
      projectKey: projectKeyOf(chat.projectPath),
      agent: runner ? { id: runner.id, name: line(runner.name || runner.id, STATE_CUTS.name) } : null,
      provider: runner?.provider ?? null,
      model: runner?.model ? line(runner.model, STATE_CUTS.model) : null,
      status: runner?.status ?? null,
      lastActivity: chat.lastActivityAt,
      pinned: chat.pinned === true,
      snoozed,
      settled: !!chat.settledAt,
      ...needsOf(runner?.id),
    };
  });
  const agents = input.agents
    .filter((a) => a.kind !== 'chat' && !runners.has(a.id))
    .map((a) => ({
      kind: 'agent' as const,
      id: a.id,
      thread: null,
      name: line(a.name || a.id, STATE_CUTS.name),
      project: project(a.projectPath),
      projectKey: projectKeyOf(a.projectPath),
      role: a.role === 'orchestrator' ? 'orchestrator' as const : 'worker' as const,
      provider: a.provider ?? null,
      model: a.model ? line(a.model, STATE_CUTS.model) : null,
      status: a.status,
      lastActivity: a.lastActivity,
      ...needsOf(a.id),
    }));
  const rows = [...chats, ...agents];
  const newest = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    time(b.lastActivity) - time(a.lastActivity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { threads: [...rows.filter((r) => 'needs' in r).sort(newest), ...rows.filter((r) => !('needs' in r)).sort(newest)] };
}

/** A whole number of 0 or more written as such in a query, or undefined: `1.5`, `-1`, `0x10`, `1e3` are not. */
function whole(raw: unknown): number | undefined {
  return typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined;
}

export function historyForPhone(items: NumberedItem[], query: { before?: unknown; limit?: unknown }) {
  const limit = whole(query.limit);
  const page = historyOf(items, {
    before: whole(query.before),
    limit: limit !== undefined && limit > 0 ? Math.min(limit, HISTORY_LIMIT_MAX) : HISTORY_LIMIT,
  });
  return {
    total: page.total,
    items: page.items.map((i) => {
      const text = phoneText(i.text, STATE_CUTS.item, true);
      return {
        n: i.n,
        id: i.id,
        kind: i.kind,
        at: i.at,
        text: text.text,
        ...(i.from ? { from: line(i.from, STATE_CUTS.name) } : {}),
        ...(text.cut ? { cut: true as const } : {}),
      };
    }),
  };
}
