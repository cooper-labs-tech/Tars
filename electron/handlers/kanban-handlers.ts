import { ipcMain, shell } from 'electron';
import { kanbanProvider, kanbanProviders } from '../services/kanban';
import { linearConnection, LINEAR_TOKENS_FILE, type LinearConnection, type LinearStatus } from '../services/kanban/linear-connection';
import { sealedStore, sealBackend } from '../services/sealed-store';
import { PRIVATE_DIR, privatePath } from '../constants';
import type { KanbanCard, KanbanProvider, KanbanReply } from '../services/kanban/provider';
import { samePath } from '../platform/path-compare';
import { underTaskLock } from '../services/kanban-board';

/**
 * The window's kanban channels, over whichever provider is in use (services/kanban). The Kanban page still calls
 * Hermes's own `hermes:kanban:*` channels (hermes-handlers.ts) and writes Hermes's 8 columns in; these are what it moves
 * to, reading the columns from the provider, so that a second provider needs no page of its own.
 *
 * Every answer is the provider's reply: `{ ok: true, value }` or `{ ok: false, status, error, needsSignIn? }`. What the
 * window sends is checked here, field by field, and a wrong one is a 400 with nothing written.
 */

type Args = Record<string, unknown>;
type Channel = (args: unknown) => Promise<KanbanReply<unknown>>;

const PRIORITIES: ReadonlySet<string> = new Set(['low', 'medium', 'high']);

class BadArgument extends Error {}

function argsOf(raw: unknown): Args {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Args : {};
}

/** A required string, not empty. */
function text(a: Args, key: string): string {
  const v = a[key];
  if (typeof v !== 'string' || !v.trim()) throw new BadArgument(`${key} must be a non-empty string`);
  return v;
}

/** An optional string: absent, or a string. */
function maybeText(a: Args, key: string): string | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new BadArgument(`${key} must be a string`);
  return v;
}

/** A string or null, which clears it. */
function textOrNull(a: Args, key: string): string | null {
  const v = a[key];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new BadArgument(`${key} must be a string or null`);
  return v;
}

function priority(a: Args): KanbanCard['priority'] | undefined {
  const v = maybeText(a, 'priority');
  if (v !== undefined && !PRIORITIES.has(v)) throw new BadArgument('priority must be low, medium or high');
  return v as KanbanCard['priority'] | undefined;
}

/** Tars's agents by id, as far as giving them a card goes: the project each works on. */
export type AgentLookup = (agentId: string) => { projectPath: string } | undefined;

/**
 * Giving a card to an agent: only to an agent Tars has, of the card's own project (the Audit's I-1 on #718). The check
 * and the write run under the card's lock, as a claim's do, so they cannot interleave with one.
 */
function giveToAgent(board: KanbanProvider['board'], agentOf: AgentLookup, id: string, agentId: string | null): Promise<KanbanReply<unknown>> {
  return underTaskLock(id, () => checkThenGive(board, agentOf, id, agentId));
}

async function checkThenGive(board: KanbanProvider['board'], agentOf: AgentLookup, id: string, agentId: string | null): Promise<KanbanReply<unknown>> {
  if (agentId) {
    const agent = agentOf(agentId);
    if (!agent) return { ok: false, status: 409, error: `No agent ${agentId} in Tars: a card goes to an agent Tars has.` };
    const card = await board.getCard(id);
    if (!card.ok) return card;
    if (!card.value.project || !samePath(card.value.project, agent.projectPath)) {
      return {
        ok: false, status: 409,
        error: `Agent ${agentId} works on ${agent.projectPath}, and card ${id} belongs to ${card.value.project ?? 'no project'}: a card goes to an agent of its own project.`,
      };
    }
  }
  return board.setAgent(id, agentId);
}

/** Each channel, by name. A function of the provider in use, so tests stand a fake Hermes behind it. */
export function kanbanChannels(
  provider: () => KanbanProvider = kanbanProvider,
  providers: typeof kanbanProviders = kanbanProviders,
  agentOf: AgentLookup = () => undefined,
): Record<string, Channel> {
  const board = () => provider().board;
  const defs: Record<string, (a: Args) => Promise<KanbanReply<unknown>>> = {
    'kanban:providers': async () => ({ ok: true, value: providers() }),
    'kanban:boards': () => board().listBoards(),
    'kanban:columns': a => board().listColumns(maybeText(a, 'board') ?? ''),
    'kanban:cards': a => board().listCards(maybeText(a, 'board') ?? '', { project: maybeText(a, 'project') }),
    'kanban:card': a => board().getCard(text(a, 'id')),
    'kanban:createCard': a => board().createCard(maybeText(a, 'board') ?? '', {
      title: maybeText(a, 'title') ?? '',
      body: maybeText(a, 'body'),
      column: maybeText(a, 'column'),
      project: maybeText(a, 'project'),
      priority: priority(a),
    }),
    'kanban:moveCard': a => board().moveCard(text(a, 'id'), text(a, 'column')),
    'kanban:assign': a => board().assign(text(a, 'id'), textOrNull(a, 'assignee')),
    'kanban:setAgent': a => giveToAgent(board(), agentOf, text(a, 'id'), textOrNull(a, 'agentId')),
    'kanban:comment': a => board().comment(text(a, 'id'), text(a, 'body')),
    'kanban:removeCard': a => board().remove(text(a, 'id')),
  };
  return Object.fromEntries(Object.entries(defs).map(([name, fn]) => [name, async (raw: unknown) => {
    try {
      return await fn(argsOf(raw));
    } catch (err) {
      if (err instanceof BadArgument) return { ok: false, status: 400, error: `${name}: ${err.message}.` };
      throw err;
    }
  }]));
}

/**
 * Linear's connection, for the window's Connect (linear-connection.ts). Each answers with the connection's state and
 * never a token. None reads the window's arguments: the client id, Linear's URLs and the port are Tars's own.
 */
export function linearChannels(conn: LinearConnection): Record<string, Channel> {
  const state = (s: LinearStatus): KanbanReply<LinearStatus> => ({ ok: true, value: s });
  return {
    'kanban:linearStatus': async () => state(conn.status()),
    'kanban:linearConnect': async () => {
      const r = await conn.connect();
      return r.ok ? state(conn.status()) : { ok: false, status: 409, error: r.why };
    },
    'kanban:linearCancel': async () => { conn.cancel(); return state(conn.status()); },
    'kanban:linearDisconnect': async () => { conn.disconnect(); return state(conn.status()); },
  };
}

export function registerKanbanHandlers(agentOf: AgentLookup): void {
  const backend = sealBackend(PRIVATE_DIR);
  const linear = linearConnection({
    store: { available: () => backend.available(), ...sealedStore(privatePath(LINEAR_TOKENS_FILE), backend) },
    // A failure to open ends the sign-in, saying why (linear-auth.ts). Once #762 is in, this goes through its
    // openExternalUrl(url, OPENS_HTTPS, 'Linear sign-in'), the one way out of the app.
    openUrl: url => shell.openExternal(url),
  });
  const channels = { ...kanbanChannels(kanbanProvider, kanbanProviders, agentOf), ...linearChannels(linear) };
  for (const [name, fn] of Object.entries(channels)) {
    ipcMain.handle(name, (_event, args: unknown) => fn(args));
  }
}
