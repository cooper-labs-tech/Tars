/**
 * The contract every kanban Tars speaks to fulfils: Hermes's board first, then (one PR each, the owner's list of 01/12)
 * Linear, GitHub Projects, GitLab, Jira, Plane, Trello.
 *
 * Two layers:
 * - the board (`KanbanBoardOps`): what the Kanban page shows and does. Boards, columns, cards, a card's comments; create,
 *   move, assign, give to an agent, comment, remove; and the cards that changed since a snapshot, for polling.
 * - the agents' rules (`KanbanAgentRules`): what the 8 kanban tools of mcp-kanban do, through /api/kanban/*, for one
 *   agent at a time. Each provider brings its own: Hermes parks a task on the Tars lane because its dispatcher would
 *   take it otherwise (services/kanban-board.ts); a tool with no dispatcher has no such rule.
 *
 * What stays in Tars whatever the provider: who the caller is (its own token), the per-task lock that makes a claim
 * atomic among Tars's agents (none of these tools has a compare-and-set), and what is typed into an agent.
 */

import type {
  AgentColumn, AgentTask, AgentTaskDetail, KanbanCaller, KanbanResult,
} from '../kanban-board';

export type KanbanProviderId = 'hermes' | 'linear' | 'github' | 'gitlab' | 'jira' | 'plane' | 'trello';

/** What a column means to Tars, whatever the tool calls it: the projection of the agents' 4 columns starts here. */
export type ColumnKind = 'backlog' | 'todo' | 'doing' | 'done' | 'other';

export interface KanbanBoardRef {
  id: string;
  name: string;
}

export interface KanbanColumn {
  id: string;
  name: string;
  kind: ColumnKind;
}

export interface KanbanCard {
  id: string;
  title: string;
  body: string;
  /** The column's id. */
  column: string;
  kind: ColumnKind;
  /** The Tars agent that holds it (its lane, label or field), or null. */
  agentId: string | null;
  /**
   * A `tars:<id>` label is on it that Tars did not write (a person or an automation added it): no agent holds it, it
   * types nothing into one, and the board shows it as claimed outside Tars (the Audit's S3 on #718). Hermes's lanes
   * are Tars's own field, so Hermes never sets this.
   */
  claimedOutside?: boolean;
  /** The column's name, when the tool names it apart from its id (Linear's states). */
  columnName?: string;
  /** The tool's own assignee (a person, a Hermes profile), never a Tars agent; null when none. */
  assignee: string | null;
  priority: 'low' | 'medium' | 'high';
  /** The Tars project it belongs to, when the tool records one (Hermes: its tenant). */
  project: string | null;
  /**
   * Changes whenever the card does: the tool's own update time where it has one, else a digest of the fields above.
   * Polling compares it, so it never needs to be a time.
   */
  version: string;
}

export interface KanbanComment {
  author: string | null;
  body: string;
  at: number | null;
}

/**
 * A board answer: the value, or a refusal said the way every kanban answer says it, the status a route would answer
 * and words for a person. `needsSignIn` when only signing in again to the tool fixes it.
 */
export type KanbanReply<T> = { ok: true; value: T } | { ok: false; status: number; error: string; needsSignIn?: boolean };

export interface KanbanBoardOps {
  listBoards(): Promise<KanbanReply<KanbanBoardRef[]>>;
  listColumns(board: string): Promise<KanbanReply<KanbanColumn[]>>;
  /** The cards of a board, or of one Tars project on it. */
  listCards(board: string, opts?: { project?: string }): Promise<KanbanReply<KanbanCard[]>>;
  getCard(id: string): Promise<KanbanReply<KanbanCard & { comments: KanbanComment[] }>>;
  createCard(board: string, card: { title: string; body?: string; column?: string; project?: string; priority?: KanbanCard['priority'] }): Promise<KanbanReply<KanbanCard>>;
  moveCard(id: string, column: string): Promise<KanbanReply<KanbanCard>>;
  /** The tool's own assignee: a person, a Hermes profile. Never how an agent claims a card (setAgent). */
  assign(id: string, assignee: string | null): Promise<KanbanReply<KanbanCard>>;
  /** The Tars agent that holds the card, or nobody. */
  setAgent(id: string, agentId: string | null): Promise<KanbanReply<KanbanCard>>;
  comment(id: string, markdown: string): Promise<KanbanReply<{ id: string }>>;
  remove(id: string): Promise<KanbanReply<{ id: string }>>;
}

export interface KanbanAgentRules {
  listTasks(caller: KanbanCaller, opts: { column?: AgentColumn; mine?: boolean }): Promise<KanbanResult<AgentTask[]>>;
  getTask(caller: KanbanCaller, idOrPrefix: string): Promise<KanbanResult<AgentTaskDetail>>;
  createParkedTask(caller: KanbanCaller, input: { title: string; description: string; projectPath?: string; priority?: 'low' | 'medium' | 'high'; labels?: string[] }): Promise<KanbanResult<AgentTask>>;
  claimTask(caller: KanbanCaller, idOrPrefix: string, target?: KanbanCaller): Promise<KanbanResult<AgentTask>>;
  reportProgress(caller: KanbanCaller, idOrPrefix: string, progress: number): Promise<KanbanResult<AgentTask>>;
  completeTask(caller: KanbanCaller, idOrPrefix: string, summary: string): Promise<KanbanResult<AgentTask>>;
  moveTask(caller: KanbanCaller, idOrPrefix: string, column: AgentColumn): Promise<KanbanResult<AgentTask>>;
  deleteTask(caller: KanbanCaller, idOrPrefix: string): Promise<KanbanResult<{ id: string }>>;
}

/** Whether a provider can be used now, as the provider list says it (Use, or Connect). */
export type KanbanProviderState =
  | { state: 'connected' }
  | { state: 'not-configured' }
  | { state: 'unusable'; why: string };

export interface KanbanProvider {
  id: KanbanProviderId;
  name: string;
  status(): KanbanProviderState;
  board: KanbanBoardOps;
  agents: KanbanAgentRules;
}

export interface KanbanChanges {
  changed: KanbanCard[];
  removed: string[];
}

/**
 * What changed between two reads of a board: cards new or whose version moved, and cards gone. The one polling rule,
 * the same for every provider: a provider whose API filters by time (Linear's updatedAt, GitLab's updated_after) only
 * makes the second read cheaper.
 */
export function changesBetween(before: readonly KanbanCard[], after: readonly KanbanCard[]): KanbanChanges {
  const was = new Map(before.map(c => [c.id, c.version]));
  const now = new Set(after.map(c => c.id));
  return {
    changed: after.filter(c => was.get(c.id) !== c.version),
    removed: before.filter(c => !now.has(c.id)).map(c => c.id),
  };
}
