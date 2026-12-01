import { ipcMain } from 'electron';
import { kanbanProvider, kanbanProviders } from '../services/kanban';
import type { KanbanCard, KanbanProvider, KanbanReply } from '../services/kanban/provider';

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

/** Each channel, by name. A function of the provider in use, so tests stand a fake Hermes behind it. */
export function kanbanChannels(
  provider: () => KanbanProvider = kanbanProvider,
  providers: typeof kanbanProviders = kanbanProviders,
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
    'kanban:setAgent': a => board().setAgent(text(a, 'id'), textOrNull(a, 'agentId')),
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

export function registerKanbanHandlers(): void {
  for (const [name, fn] of Object.entries(kanbanChannels())) {
    ipcMain.handle(name, (_event, args: unknown) => fn(args));
  }
}
