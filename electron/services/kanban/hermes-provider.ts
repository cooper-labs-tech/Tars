/**
 * Hermes's board as a kanban provider (provider.ts), the first one.
 *
 * The board ops read and write the gateway's kanban plugin (hermes-client.ts), as the Kanban page does today through
 * its `hermes:kanban:*` channels. The agents' rules are kanban-board.ts's, unchanged: parked on the Tars lane, claimed
 * on the agent's, done with a summary, every rule measured against Hermes's dispatcher.
 *
 * Hermes keeps Tars's agents and its own profiles in one field, the assignee: `tars:<agent id>` is an agent's lane,
 * `tars:unclaimed` the Tars lane with nobody on it, anything else a Hermes profile. A card says which (agentId,
 * assignee), so the page never has to read the lane.
 */

import { createHash } from 'crypto';
import { configuredHermesConnection } from '../hermes-config';
import {
  addHermesTaskComment, createHermesTask, deleteHermesTask, fetchHermesBoard, getHermesTask, hermesVersion, updateHermesTask,
  HERMES_KANBAN_COLUMNS,
} from '../hermes-client';
import { hermesSessionWatch } from '../hermes-session-watch';
import {
  agentOfLane, claimTask, completeTask, createParkedTask, deleteTask, getTask, laneOf, listTasks, moveTask, priorityOf,
  reportProgress, taskIn, underTaskLock, HERMES_SIGNED_OUT, PRIORITY_TO_HERMES, TARS_LANE, TARS_TASK_MARK,
  type Conn, type HermesTask, type KanbanHermes, type HermesUnusable,
} from '../kanban-board';
import type { ColumnKind, KanbanCard, KanbanColumn, KanbanComment, KanbanProvider, KanbanReply } from './provider';

/** The connected Hermes's version, asked once a minute at most: a claim reads it, and a claim is a few calls already. */
const versionAsked = new Map<string, { at: number; version: Promise<string | undefined> }>();
const VERSION_FOR_MS = 60_000;

function versionOf(conn: Parameters<typeof hermesVersion>[0]): Promise<string | undefined> {
  const key = JSON.stringify([conn.mode, conn.url ?? '', conn.localPort ?? '']);
  const known = versionAsked.get(key);
  if (known && Date.now() - known.at < VERSION_FOR_MS) return known.version;
  const version = hermesVersion(conn);
  versionAsked.set(key, { at: Date.now(), version });
  return version;
}

/**
 * The Hermes board through hermes-client, null when nobody configured one, and
 * why not when the connection file is there but cannot be used.
 *
 * Configured means a connection file that reads and names an address. Without
 * one, readHermesConnection() answers the default port, which on JeanBrasse's machine
 * is an SSH tunnel to his real Hermes: a sandbox or a test home with a
 * kanban-tasks.json and no connection of its own, or a broken one, would have
 * moved its tasks onto that board at launch.
 */
export function hermesKanban(): KanbanHermes | HermesUnusable | null {
  const configured = configuredHermesConnection();
  if (!configured || 'unusable' in configured) return configured;
  const { conn } = configured;
  // A call refused for the session tells the window at once, not at the watch's next check.
  const told = async <R extends { success: boolean; needsSignIn?: boolean }>(reply: Promise<R>): Promise<R> => {
    const r = await reply;
    if (!r.success && r.needsSignIn) hermesSessionWatch()?.refused();
    return r;
  };
  return {
    board: tenant => told(fetchHermesBoard(conn, undefined, tenant)),
    get: id => told(getHermesTask(conn, id)),
    create: task => told(createHermesTask(conn, task)),
    update: (id, patch) => told(updateHermesTask(conn, id, patch)),
    remove: id => told(deleteHermesTask(conn, id)),
    comment: (id, body) => told(addHermesTaskComment(conn, id, body)),
    version: () => versionOf(conn),
  };
}

/**
 * What each of Hermes's states means to Tars. `scheduled` is where Tars parks a task (kanban-board.ts PARKED);
 * `running` and `review` are both work under way (the dispatcher spawns `review` rows as it spawns `ready` ones);
 * `archived` is done and put away. A state Tars does not know is `other`, never guessed.
 */
const KIND: Readonly<Record<string, ColumnKind>> = {
  triage: 'todo', todo: 'todo', ready: 'todo', scheduled: 'backlog',
  running: 'doing', review: 'doing', blocked: 'other', done: 'done', archived: 'done',
};

const kindOf = (status: string): ColumnKind => KIND[status] ?? 'other';

/** The states Hermes's dispatcher acts on by itself: it spawns `ready`, and promotes `todo` and `blocked` to it. */
const DISPATCHER_READS: ReadonlySet<string> = new Set(['todo', 'ready', 'blocked']);

/** A card Tars's agents own: one Tars filed (its mark in the body) or one on a Tars lane. */
function isTarsCard(t: HermesTask): boolean {
  return (t.body ?? '').includes(TARS_TASK_MARK) || (t.assignee ?? '').startsWith('tars:');
}

type Failure = { ok: false; status: number; error: string; needsSignIn?: boolean };
type Refusal = { success: false; error?: string; needsSignIn?: boolean };

function refusedBy(r: Refusal): Failure {
  if (r.needsSignIn) return { ok: false, status: 503, error: HERMES_SIGNED_OUT, needsSignIn: true };
  return { ok: false, status: 502, error: `Hermes refused: ${r.error || 'no reason given'}.` };
}

/** Why there is no board to call, or null when there is one. */
function missing(h: Conn): Failure | null {
  if (!h) return { ok: false, status: 503, error: 'Hermes is not configured in Tars: connect it in Settings, Hermes.' };
  if ('unusable' in h) return { ok: false, status: 503, error: `The Hermes connection cannot be used: ${h.unusable}` };
  return null;
}

/** Runs `fn` against the board, turning "none", a broken connection and a gateway that does not answer into words. */
async function onBoard<T>(connect: () => Conn, fn: (h: KanbanHermes) => Promise<KanbanReply<T>>): Promise<KanbanReply<T>> {
  const h = connect();
  const why = missing(h);
  if (why) return why;
  try {
    return await fn(h as KanbanHermes);
  } catch (err) {
    return { ok: false, status: 502, error: `Hermes did not answer: ${err instanceof Error ? err.message : String(err)}.` };
  }
}

interface BoardAnswer { columns?: Array<{ name?: unknown; tasks?: unknown }> }

function columnsOf(board: unknown): Array<{ name: string; tasks: HermesTask[] }> {
  const raw = (board as BoardAnswer | null)?.columns;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(c => c && typeof c.name === 'string')
    .map(c => ({ name: c.name as string, tasks: Array.isArray(c.tasks) ? (c.tasks as HermesTask[]).filter(t => t && typeof t.id === 'string') : [] }));
}

/** A digest of what a card shows: Hermes's board gives no update time, so polling compares this. */
function versionOfTask(t: HermesTask): string {
  return createHash('sha256')
    .update(JSON.stringify([t.status ?? '', t.assignee ?? null, t.title ?? '', t.body ?? '', t.priority ?? 0, t.tenant ?? null]))
    .digest('hex').slice(0, 16);
}

function cardOf(t: HermesTask): KanbanCard {
  const status = t.status ?? '';
  const agentId = agentOfLane(t.assignee);
  return {
    id: t.id,
    title: t.title ?? '',
    body: t.body ?? '',
    column: status,
    kind: kindOf(status),
    agentId,
    assignee: agentId || !t.assignee || t.assignee === TARS_LANE ? null : t.assignee,
    priority: priorityOf(t.priority),
    project: t.tenant ?? null,
    version: versionOfTask(t),
  };
}

/** The task a write answered with, read whole: the gateway's PATCH answers the task as it now stands. */
function written(answer: unknown): KanbanReply<KanbanCard> {
  const t = taskIn(answer);
  if (!t || typeof t.id !== 'string') return { ok: false, status: 502, error: 'Hermes answered the write without the task.' };
  return { ok: true, value: cardOf(t) };
}

/** Hermes's board as a provider. `connect` gives the gateway at each call (tests stand a fake Hermes in its place). */
export function hermesProvider(connect: () => Conn = hermesKanban): KanbanProvider {
  const update = (id: string, patch: Record<string, unknown>) => onBoard(connect, async h => {
    const r = await h.update(id, patch);
    return r.success ? written(r.task) : refusedBy(r);
  });

  /**
   * A write from the window that reads the card first, under the card's lock, as an agent's claim does: `patchFor`
   * turns the card as it stands into the patch to send. The Audit's I-2 on #718: a Tars card is never left on no lane
   * by the window, where Hermes's dispatcher could take it.
   */
  const guarded = (id: string, patchFor: (t: HermesTask) => Record<string, unknown>) => underTaskLock(id, () => onBoard(connect, async h => {
    const now = await h.get(id);
    if (!now.success) return refusedBy(now);
    const task = (now.detail as { task?: HermesTask } | null)?.task;
    if (!task) return { ok: false, status: 502, error: `Hermes returned no task for ${id}.` };
    const r = await h.update(id, patchFor(task));
    return r.success ? written(r.task) : refusedBy(r);
  }));

  return {
    id: 'hermes',
    name: 'Hermes',
    status() {
      const h = connect();
      if (!h) return { state: 'not-configured' };
      if ('unusable' in h) return { state: 'unusable', why: h.unusable };
      return { state: 'connected' };
    },
    board: {
      // One board: the gateway's. A Tars project is a tenant on it (listCards' project).
      listBoards: async () => missing(connect()) ?? { ok: true, value: [{ id: '', name: 'Hermes' }] },
      listColumns: () => onBoard(connect, async h => {
        const r = await h.board();
        if (!r.success) return refusedBy(r);
        const names = columnsOf(r.board).map(c => c.name);
        const ids = names.length ? names : [...HERMES_KANBAN_COLUMNS];
        return { ok: true, value: ids.map((id): KanbanColumn => ({ id, name: id, kind: kindOf(id) })) };
      }),
      listCards: (_board, opts) => onBoard(connect, async h => {
        const r = await h.board(opts?.project);
        if (!r.success) return refusedBy(r);
        const tasks = columnsOf(r.board).flatMap(c => c.tasks);
        // The gateway filters on the tenant; kept here too, as kanban-board does, so a gateway that ignored the
        // filter could not hand one project another's cards.
        const mine = opts?.project === undefined ? tasks : tasks.filter(t => t.tenant === opts.project);
        return { ok: true, value: mine.map(cardOf) };
      }),
      getCard: id => onBoard(connect, async h => {
        const r = await h.get(id);
        if (!r.success) return refusedBy(r);
        const detail = r.detail as { task?: HermesTask; comments?: Array<{ author?: unknown; body?: unknown; created_at?: unknown }> } | null;
        if (!detail?.task) return { ok: false, status: 502, error: `Hermes returned no task for ${id}.` };
        const comments = (detail.comments ?? []).map((c): KanbanComment => ({
          author: typeof c.author === 'string' ? c.author : null,
          body: String(c.body ?? ''),
          at: typeof c.created_at === 'number' ? c.created_at : null,
        }));
        return { ok: true, value: { ...cardOf(detail.task), comments } };
      }),
      createCard: (_board, card) => {
        const title = (card.title ?? '').trim();
        if (!title) return Promise.resolve({ ok: false, status: 400, error: 'A card needs a title.' });
        return onBoard(connect, async h => {
          const created = await h.create({
            title,
            ...(card.body?.trim() ? { body: card.body.trim() } : {}),
            ...(card.project ? { tenant: card.project } : {}),
            ...(card.priority ? { priority: PRIORITY_TO_HERMES[card.priority] } : {}),
          });
          if (!created.success) return refusedBy(created);
          const made = written(created.task);
          if (!made.ok || !card.column || made.value.column === card.column) return made;
          const moved = await h.update(made.value.id, { status: card.column });
          if (!moved.success) {
            const why = refusedBy(moved);
            return { ...why, error: `Card ${made.value.id} was created in ${made.value.column}, and not moved to ${card.column}: ${why.error}` };
          }
          return written(moved.task);
        });
      },
      // A Tars card with no lane moved where the dispatcher reads lands on the Tars lane, set first in the same patch.
      moveCard: (id, column) => guarded(id, t => (isTarsCard(t) && !t.assignee && DISPATCHER_READS.has(column)
        ? { assignee: TARS_LANE, status: column }
        : { status: column })),
      // Clearing a Tars card's assignee gives it back to the Tars lane. A Hermes profile is the owner's to give.
      assign: (id, assignee) => guarded(id, t => ({ assignee: assignee || (isTarsCard(t) ? TARS_LANE : null) })),
      // The window's channel takes the card's lock around its check and this write (kanban-handlers.ts).
      setAgent: (id, agentId) => update(id, { assignee: agentId ? laneOf(agentId) : TARS_LANE }),
      comment: (id, markdown) => onBoard(connect, async h => {
        const r = await h.comment(id, markdown);
        return r.success ? { ok: true, value: { id } } : refusedBy(r);
      }),
      remove: id => onBoard(connect, async h => {
        const r = await h.remove(id);
        return r.success ? { ok: true, value: { id } } : refusedBy(r);
      }),
    },
    agents: {
      listTasks: (caller, opts) => listTasks(connect(), caller, opts),
      getTask: (caller, id) => getTask(connect(), caller, id),
      createParkedTask: (caller, input) => createParkedTask(connect(), caller, input),
      claimTask: (caller, id, target) => claimTask(connect(), caller, id, target),
      reportProgress: (caller, id, progress) => reportProgress(connect(), caller, id, progress),
      completeTask: (caller, id, summary) => completeTask(connect(), caller, id, summary),
      moveTask: (caller, id, column) => moveTask(connect(), caller, id, column),
      deleteTask: (caller, id) => deleteTask(connect(), caller, id),
    },
  };
}
