/**
 * The agents' rules on a board with no dispatcher (Linear now, GitHub Projects next): what the 8 kanban tools do, over
 * a provider's board ops.
 *
 * - An agent holds a card by a `tars:<agent id>` label that Tars writes and records (the provider's claim book). The
 *   person the tool assigns stays assigned: a card's assignee must be a real user of the tool.
 * - A `tars:<id>` label Tars did not write is **claimed outside Tars** (the Audit's S3 on #718): no agent holds it,
 *   it is nobody's "mine", and a claim for it is refused. A claim is the one path that types a task into an agent (the
 *   claim route's hand-off), so a label a person or an automation adds never hands an agent work.
 * - Parked is the team's first backlog state; claimed moves it to the first started state; done to the first
 *   completed one. The columns' kinds say which (provider.ts).
 * - Claims are atomic among Tars's agents: each read-then-write of a card runs under that card's lock
 *   (kanban-board.ts underTaskLock). None of these tools has a compare-and-set.
 * - There is no `planned` here: it means "handed to Hermes's dispatcher", and these boards have none.
 */

import { samePath, isUnder } from '../../platform/path-compare';
import {
  agentDisplayName, underTaskLock,
  type AgentColumn, type AgentTask, type AgentTaskDetail, type KanbanCaller, type KanbanResult,
} from '../kanban-board';
import type { ColumnKind, KanbanAgentRules, KanbanBoardOps, KanbanCard, KanbanReply } from './provider';

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

/** A board's refusal as an agent's answer. */
function asResult<T>(r: KanbanReply<T>): KanbanResult<T> {
  return r.ok ? r : fail(r.status, r.error);
}

const FILED = /\(Tars agent ([^()\s]+)\)\.$/;

export function labelClaimRules(opts: {
  /** The tool's name, as a person reads it ("Linear"). */
  tool: string;
  board: KanbanBoardOps;
  /** The board linked to a Tars project, or null. */
  boardOf: (project: string) => string | null;
}): KanbanAgentRules {
  const { tool, board } = opts;

  const columnOf = (c: KanbanCard): AgentColumn => {
    if (c.kind === 'done') return 'done';
    if (c.agentId || c.claimedOutside || c.kind === 'doing') return 'ongoing';
    return 'backlog';
  };

  const holderOf = (c: KanbanCard): string | null => {
    if (c.agentId) return agentDisplayName(c.agentId);
    if (c.claimedOutside) return 'claimed outside Tars';
    return c.assignee ? `${tool} (${c.assignee})` : null;
  };

  const toTask = (c: KanbanCard, caller: KanbanCaller): AgentTask => ({
    id: c.id, title: c.title, column: columnOf(c), status: c.columnName ?? c.column, holder: holderOf(c),
    priority: c.priority, description: c.body, heldByCaller: c.agentId === caller.agentId,
  });

  const boardFor = (project: string): KanbanResult<string> => {
    const b = opts.boardOf(project);
    return b ? { ok: true, value: b } : fail(503, `This project has no ${tool} team linked, so its kanban has no board. Only the user can fix this: they link one in Tars (Settings, Kanban). Tell them once, keep the task in your project folder's reports/, and go on.`);
  };

  /** The first column of a kind, in the board's order. */
  const firstOf = async (boardId: string, kinds: ColumnKind[]): Promise<KanbanResult<string>> => {
    const cols = await board.listColumns(boardId);
    if (!cols.ok) return asResult(cols);
    for (const kind of kinds) {
      const c = cols.value.find(x => x.kind === kind);
      if (c) return { ok: true, value: c.id };
    }
    return fail(409, `This ${tool} team has no ${kinds.join(' or ')} column.`);
  };

  const cardsOf = async (caller: KanbanCaller): Promise<KanbanResult<{ boardId: string; cards: KanbanCard[] }>> => {
    const b = boardFor(caller.projectPath);
    if (!b.ok) return b;
    const r = await board.listCards(b.value, { project: caller.projectPath });
    return r.ok ? { ok: true, value: { boardId: b.value, cards: r.value } } : asResult(r);
  };

  /** One card of the caller's project, from its id or the start of it. */
  const resolve = async (caller: KanbanCaller, idOrPrefix: string): Promise<KanbanResult<{ boardId: string; card: KanbanCard }>> => {
    const want = (idOrPrefix ?? '').trim();
    if (!want) return fail(400, 'task_id is required');
    const all = await cardsOf(caller);
    if (!all.ok) return all;
    const exact = all.value.cards.find(c => c.id === want);
    const matches = exact ? [exact] : all.value.cards.filter(c => c.id.startsWith(want));
    if (matches.length === 1) return { ok: true, value: { boardId: all.value.boardId, card: matches[0] } };
    if (matches.length > 1) return fail(409, `"${want}" matches ${matches.length} tasks of this project: give more of the id.`);
    return fail(404, `No task "${want}" in this project (${caller.projectPath}).`);
  };

  /** Why the caller may not act on a card it does not hold, or null when it holds it. */
  const notHolder = (c: KanbanCard, caller: KanbanCaller): string | null => {
    if (c.agentId === caller.agentId) return null;
    if (c.agentId) return `Task ${c.id} is claimed by ${agentDisplayName(c.agentId)}: only that agent can act on it.`;
    if (c.claimedOutside) return outside(c);
    return `Task ${c.id} is not claimed by you: claim it first with assign_task.`;
  };
  const outside = (c: KanbanCard) => `Task ${c.id} is claimed outside Tars: a tars: label Tars did not write is on it in ${tool}. Only the user clears it there.`;

  const fresh = async (id: string): Promise<KanbanResult<KanbanCard>> => asResult(await board.getCard(id));

  const note = async (id: string, body: string): Promise<string | undefined> => {
    const r = await board.comment(id, body);
    return r.ok ? undefined : `The note on the board ("${body}") was not written: ${r.error}`;
  };

  return {
    async listTasks(caller, o) {
      const all = await cardsOf(caller);
      if (!all.ok) return all;
      let tasks = all.value.cards.map(c => toTask(c, caller));
      if (o.column) tasks = tasks.filter(t => t.column === o.column);
      if (o.mine) tasks = tasks.filter(t => t.heldByCaller);
      return { ok: true, value: tasks };
    },

    async getTask(caller, idOrPrefix) {
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      const r = await board.getCard(found.value.card.id);
      if (!r.ok) return asResult(r);
      const detail: AgentTaskDetail = { ...toTask(r.value, caller), comments: r.value.comments.map(c => c.body), result: null };
      return { ok: true, value: detail };
    },

    async createParkedTask(caller, input) {
      if (!input.title?.trim()) return fail(400, 'title is required');
      const asked = input.projectPath;
      if (asked && !samePath(asked, caller.projectPath) && !isUnder(asked, caller.projectPath)) {
        return fail(403, `An agent files tasks in its own project (${caller.projectPath}), not in ${asked}.`);
      }
      const b = boardFor(caller.projectPath);
      if (!b.ok) return b;
      const column = await firstOf(b.value, ['backlog', 'todo']);
      if (!column.ok) return column;
      const labels = (input.labels ?? []).filter(Boolean);
      const body = [input.description ?? '', labels.length ? `Labels: ${labels.join(', ')}` : '', `Filed by ${caller.name || caller.agentId} (Tars agent ${caller.agentId}).`]
        .filter(Boolean).join('\n\n');
      const made = await board.createCard(b.value, { title: input.title.trim(), body, column: column.value, project: caller.projectPath, priority: input.priority });
      return made.ok ? { ok: true, value: toTask(made.value, caller) } : asResult(made);
    },

    async claimTask(caller, idOrPrefix, target) {
      const holder = target ?? caller;
      if (holder.projectPath !== caller.projectPath) {
        return fail(403, `${holder.name || holder.agentId} works on ${holder.projectPath}, not on this project (${caller.projectPath}).`);
      }
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      const { boardId } = found.value;
      return underTaskLock(found.value.card.id, async () => {
        const now = await fresh(found.value.card.id);
        if (!now.ok) return now;
        const c = now.value;
        if (c.agentId === holder.agentId) return { ok: true as const, value: toTask(c, caller) };
        if (c.agentId) return fail(409, `Task ${c.id} is already claimed by ${agentDisplayName(c.agentId)}.`);
        if (c.claimedOutside) return fail(409, outside(c));
        if (c.kind === 'done') return fail(409, `Task ${c.id} is done.`);
        const started = await firstOf(boardId, ['doing']);
        if (!started.ok) return started;
        const given = await board.setAgent(c.id, holder.agentId);
        if (!given.ok) return asResult(given);
        const moved = await board.moveCard(c.id, started.value);
        if (!moved.ok) return fail(moved.status, `Task ${c.id} is yours, and it was not moved to started: ${moved.error}`);
        const by = holder === caller ? '' : ` (handed by ${caller.name || caller.agentId})`;
        const unwritten = await note(c.id, `Claimed by ${holder.name || holder.agentId}, Tars agent ${holder.agentId}${by}.`);
        return { ok: true as const, value: { ...toTask(moved.value, caller), ...(unwritten ? { note: unwritten } : {}) } };
      });
    },

    async reportProgress(caller, idOrPrefix, progress) {
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      const why = notHolder(found.value.card, caller);
      if (why) return fail(409, why);
      const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
      const r = await board.comment(found.value.card.id, `Progress: ${pct}% (${caller.name || caller.agentId}).`);
      return r.ok ? { ok: true, value: toTask(found.value.card, caller) } : asResult(r);
    },

    async completeTask(caller, idOrPrefix, summary) {
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      return underTaskLock(found.value.card.id, async () => {
        const now = await fresh(found.value.card.id);
        if (!now.ok) return now;
        if (now.value.kind === 'done') return { ok: true as const, value: toTask(now.value, caller) };
        const why = notHolder(now.value, caller);
        if (why) return fail(409, why);
        const done = await firstOf(found.value.boardId, ['done']);
        if (!done.ok) return done;
        const moved = await board.moveCard(now.value.id, done.value);
        if (!moved.ok) return asResult(moved);
        const said = (summary ?? '').trim() || `Marked done by ${caller.name || caller.agentId}.`;
        const unwritten = await note(now.value.id, `Done: ${said}`);
        return { ok: true as const, value: { ...toTask(moved.value, caller), ...(unwritten ? { note: unwritten } : {}) } };
      });
    },

    async moveTask(caller, idOrPrefix, column) {
      if (column === 'planned') {
        return fail(403, `A ${tool} board has no column agents hand tasks to: an agent parks a task (backlog), claims it (ongoing) or finishes it (done).`);
      }
      if (column === 'ongoing') return this.claimTask(caller, idOrPrefix);
      if (column === 'done') return this.completeTask(caller, idOrPrefix, `Moved to done by ${caller.name || caller.agentId}.`);
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      return underTaskLock(found.value.card.id, async () => {
        const now = await fresh(found.value.card.id);
        if (!now.ok) return now;
        const why = notHolder(now.value, caller);
        if (why) return fail(409, why);
        const parked = await firstOf(found.value.boardId, ['backlog', 'todo']);
        if (!parked.ok) return parked;
        const freed = await board.setAgent(now.value.id, null);
        if (!freed.ok) return asResult(freed);
        const moved = await board.moveCard(now.value.id, parked.value);
        if (!moved.ok) return fail(moved.status, `Task ${now.value.id} is released, and was not moved back to the backlog: ${moved.error}`);
        const unwritten = await note(now.value.id, `Released by ${caller.name || caller.agentId}, back to the backlog.`);
        return { ok: true as const, value: { ...toTask(moved.value, caller), ...(unwritten ? { note: unwritten } : {}) } };
      });
    },

    async deleteTask(caller, idOrPrefix) {
      const found = await resolve(caller, idOrPrefix);
      if (!found.ok) return found;
      return underTaskLock(found.value.card.id, async () => {
        const now = await fresh(found.value.card.id);
        if (!now.ok) return now;
        const c = now.value;
        const filer = FILED.exec(c.body.trimEnd())?.[1] ?? null;
        const mayDelete = c.agentId === caller.agentId || (!c.agentId && !c.claimedOutside && filer === caller.agentId);
        if (!mayDelete) {
          return fail(409, c.agentId || c.claimedOutside
            ? notHolder(c, caller) ?? `Task ${c.id} is not yours to delete.`
            : `Task ${c.id} is not yours to delete: an agent deletes a task it filed and nobody claimed, or one it claimed. The user deletes the others in ${tool}.`);
        }
        const r = await board.remove(c.id);
        return r.ok ? { ok: true as const, value: { id: c.id } } : asResult(r);
      });
    },
  };
}
