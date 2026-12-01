/**
 * Linear as a kanban provider (step 2 of the kanbans, after Hermes): its GraphQL API, https://api.linear.app/graphql,
 * with the operations and fields of its public schema (packages/sdk/src/schema.graphql, read 01/12).
 *
 * - A board is a team, linked to one Tars project (`projectOfTeam`, `teamOfProject`). A column is one of the team's
 *   workflow states, in their order, its kind from the state's type.
 * - An agent holds an issue by a `tars:<agent id>` label (a workspace label) that Tars writes and records in its claim
 *   book. A label Tars did not record is claimed outside Tars (the Audit's S3 on #718). The person Linear assigns
 *   stays: an assignee must be a user of Linear. The agent's id is visible on the board, to everyone who sees it: an
 *   opaque id, which the Audit found acceptable (S5).
 * - A label is added and removed one at a time (issueAddLabel, issueRemoveLabel), never by replacing the issue's
 *   label list, which would drop a label someone added meanwhile.
 * - A removal archives (issueArchive). Nothing is deleted.
 * - The access token comes from the sign-in (linear-auth.ts), sealed (sealed-store.ts). A token Linear refuses is a
 *   sign-in to make again (needsSignIn); its rate limit is said with when to try again.
 */

import * as fs from 'fs';
import { writeSecretFileSync } from '../../utils/secret-file';
import { samePath } from '../../platform/path-compare';
import { labelClaimRules } from './label-rules';
import type { ColumnKind, KanbanCard, KanbanComment, KanbanProvider, KanbanReply } from './provider';

export const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';
const LABEL_PREFIX = 'tars:';

/** Which issue Tars gave to which agent: what makes a tars: label Tars's own. */
export interface ClaimBook {
  get(issueId: string): string | undefined;
  set(issueId: string, agentId: string | null): void;
}

export function memoryClaimBook(): ClaimBook {
  const m = new Map<string, string>();
  return { get: id => m.get(id), set: (id, agent) => { if (agent) m.set(id, agent); else m.delete(id); } };
}

/** The claim book in a file of `~/.tars-private`, out of the agents' reach by convention, written atomically. */
export function fileClaimBook(file: string): ClaimBook {
  const read = (): Record<string, string> => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>; } catch { return {}; }
  };
  return {
    get: id => read()[id],
    set: (id, agent) => {
      const all = read();
      if (agent) all[id] = agent; else delete all[id];
      writeSecretFileSync(file, JSON.stringify(all, null, 1));
    },
  };
}

const KIND: Readonly<Record<string, ColumnKind>> = {
  triage: 'todo', backlog: 'backlog', unstarted: 'todo', started: 'doing', completed: 'done', canceled: 'done', duplicate: 'done',
};

/** Linear's priority (0 none, 1 urgent, 2 high, 3 medium, 4 low) and Tars's three. */
const priorityOf = (n: number): KanbanCard['priority'] => (n === 1 || n === 2 ? 'high' : n === 4 ? 'low' : 'medium');
const PRIORITY_TO_LINEAR = { high: 2, medium: 3, low: 4 } as const;

const ISSUE_FIELDS = 'id identifier title description priority url updatedAt team { id } state { id name type } assignee { name } labels(first: 50) { nodes { id name } }';

interface LinearIssue {
  id: string; identifier: string; title: string; description: string | null; priority: number; updatedAt: string;
  team: { id: string }; state: { id: string; name: string; type: string }; assignee: { name: string } | null;
  labels: { nodes: Array<{ id: string; name: string }> };
  comments?: { nodes: Array<{ body: string; createdAt: string; user: { name: string } | null }> };
}

type Failure = { ok: false; status: number; error: string; needsSignIn?: boolean };

export function linearProvider(opts: {
  /** The current access token, or null when Linear is not connected. */
  token: () => string | null;
  url?: string;
  claims: ClaimBook;
  projectOfTeam: (teamId: string) => string | null;
  teamOfProject: (project: string) => string | null;
}): KanbanProvider {
  const url = opts.url ?? LINEAR_GRAPHQL_URL;
  const signIn: Failure = { ok: false, status: 503, error: 'Linear is not connected to Tars, or its sign-in ended: connect it again in Settings, Kanban.', needsSignIn: true };

  async function gql<T>(operationName: string, query: string, variables: Record<string, unknown> = {}): Promise<KanbanReply<T>> {
    const token = opts.token();
    if (!token) return signIn;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ operationName, query, variables }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      return { ok: false, status: 502, error: `Linear did not answer: ${err instanceof Error ? err.message : String(err)}.` };
    }
    const json = await res.json().catch(() => null) as { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string } }> } | null;
    const first = json?.errors?.[0];
    const code = first?.extensions?.code;
    if (res.status === 401 || code === 'AUTHENTICATION_ERROR') return signIn;
    if (code === 'RATELIMITED' || res.status === 429) {
      const after = Number(res.headers.get('retry-after')) || 60;
      return { ok: false, status: 429, error: `Linear's rate limit was reached: try again in ${after} s.` };
    }
    if (first || !json?.data) return { ok: false, status: 502, error: `Linear refused: ${first?.message ?? `HTTP ${res.status}`}.` };
    return { ok: true, value: json.data };
  }

  /** The agent a card's tars: labels name, trusted only when Tars recorded giving it (S3). */
  function holding(issue: LinearIssue): { agentId: string | null; claimedOutside: boolean } {
    const named = issue.labels.nodes.filter(l => l.name.startsWith(LABEL_PREFIX)).map(l => l.name.slice(LABEL_PREFIX.length));
    if (named.length === 0) return { agentId: null, claimedOutside: false };
    const recorded = opts.claims.get(issue.id);
    if (recorded && named.length === 1 && named[0] === recorded) return { agentId: recorded, claimedOutside: false };
    return { agentId: null, claimedOutside: true };
  }

  function cardOf(issue: LinearIssue): KanbanCard {
    const h = holding(issue);
    return {
      id: issue.id, title: issue.title, body: issue.description ?? '',
      column: issue.state.id, columnName: issue.state.name, kind: KIND[issue.state.type] ?? 'other',
      agentId: h.agentId, ...(h.claimedOutside ? { claimedOutside: true } : {}),
      assignee: issue.assignee?.name ?? null, priority: priorityOf(issue.priority),
      project: opts.projectOfTeam(issue.team.id), version: issue.updatedAt,
    };
  }

  const issueOf = async (id: string): Promise<KanbanReply<LinearIssue>> => {
    const r = await gql<{ issue: LinearIssue }>('TarsIssue', `query TarsIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} comments(first: 100) { nodes { body createdAt user { name } } } } }`, { id });
    return r.ok ? { ok: true, value: r.value.issue } : r;
  };

  const update = async (id: string, input: Record<string, unknown>): Promise<KanbanReply<KanbanCard>> => {
    const r = await gql<{ issueUpdate: { issue: LinearIssue } }>('TarsUpdateIssue', `mutation TarsUpdateIssue($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`, { id, input });
    return r.ok ? { ok: true, value: cardOf(r.value.issueUpdate.issue) } : r;
  };

  /** The workspace label `tars:<agent>`, found or made. */
  const labelFor = async (agentId: string): Promise<KanbanReply<string>> => {
    const name = `${LABEL_PREFIX}${agentId}`;
    const found = await gql<{ issueLabels: { nodes: Array<{ id: string }> } }>('TarsFindLabel', 'query TarsFindLabel($name: String!) { issueLabels(first: 1, filter: { name: { eq: $name } }) { nodes { id name } } }', { name });
    if (!found.ok) return found;
    if (found.value.issueLabels.nodes[0]) return { ok: true, value: found.value.issueLabels.nodes[0].id };
    const made = await gql<{ issueLabelCreate: { issueLabel: { id: string } } }>('TarsCreateLabel', 'mutation TarsCreateLabel($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id name } } }', { input: { name, description: 'A Tars agent holds this issue. Tars writes and removes it.' } });
    return made.ok ? { ok: true, value: made.value.issueLabelCreate.issueLabel.id } : made;
  };

  const labelOp = (op: 'TarsAddLabel' | 'TarsRemoveLabel', id: string, labelId: string) => {
    const field = op === 'TarsAddLabel' ? 'issueAddLabel' : 'issueRemoveLabel';
    return gql<Record<string, { issue: LinearIssue }>>(op, `mutation ${op}($id: String!, $labelId: String!) { ${field}(id: $id, labelId: $labelId) { success issue { ${ISSUE_FIELDS} } } }`, { id, labelId });
  };

  const board: KanbanProvider['board'] = {
    async listBoards() {
      const r = await gql<{ teams: { nodes: Array<{ id: string; name: string }> } }>('TarsTeams', 'query TarsTeams { teams(first: 100) { nodes { id name key } } }');
      return r.ok ? { ok: true, value: r.value.teams.nodes.map(t => ({ id: t.id, name: t.name })) } : r;
    },
    async listColumns(teamId) {
      const r = await gql<{ team: { states: { nodes: Array<{ id: string; name: string; type: string; position: number }> } } }>('TarsStates', 'query TarsStates($teamId: String!) { team(id: $teamId) { states(first: 100) { nodes { id name type position } } } }', { teamId });
      if (!r.ok) return r;
      const states = [...r.value.team.states.nodes].sort((a, b) => a.position - b.position);
      return { ok: true, value: states.map(s => ({ id: s.id, name: s.name, kind: KIND[s.type] ?? 'other' })) };
    },
    async listCards(teamId, o) {
      if (o?.project !== undefined) {
        const linked = opts.projectOfTeam(teamId);
        if (!linked || !samePath(linked, o.project)) return { ok: true, value: [] };
      }
      const cards: KanbanCard[] = [];
      let after: string | null = null;
      for (let page = 0; page < 10; page++) {
        const r: KanbanReply<{ issues: { nodes: LinearIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }> = await gql('TarsIssues',
          `query TarsIssues($teamId: ID!, $after: String) { issues(first: 100, after: $after, orderBy: updatedAt, filter: { team: { id: { eq: $teamId } } }) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
          { teamId, after });
        if (!r.ok) return r;
        cards.push(...r.value.issues.nodes.map(cardOf));
        if (!r.value.issues.pageInfo.hasNextPage || !r.value.issues.pageInfo.endCursor) break;
        after = r.value.issues.pageInfo.endCursor;
      }
      return { ok: true, value: cards };
    },
    async getCard(id) {
      const r = await issueOf(id);
      if (!r.ok) return r;
      const comments: KanbanComment[] = (r.value.comments?.nodes ?? []).map(c => ({ author: c.user?.name ?? null, body: c.body, at: Date.parse(c.createdAt) || null }));
      return { ok: true, value: { ...cardOf(r.value), comments } };
    },
    async createCard(teamId, card) {
      const title = (card.title ?? '').trim();
      if (!title) return { ok: false, status: 400, error: 'A card needs a title.' };
      const input = {
        teamId, title,
        ...(card.body?.trim() ? { description: card.body.trim() } : {}),
        ...(card.column ? { stateId: card.column } : {}),
        ...(card.priority ? { priority: PRIORITY_TO_LINEAR[card.priority] } : {}),
      };
      const r = await gql<{ issueCreate: { issue: LinearIssue } }>('TarsCreateIssue', `mutation TarsCreateIssue($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`, { input });
      return r.ok ? { ok: true, value: cardOf(r.value.issueCreate.issue) } : r;
    },
    moveCard: (id, column) => update(id, { stateId: column }),
    assign: (id, assignee) => update(id, { assigneeId: assignee || null }),
    async setAgent(id, agentId) {
      const now = await issueOf(id);
      if (!now.ok) return now;
      let issue = now.value;
      const want = agentId ? `${LABEL_PREFIX}${agentId}` : null;
      for (const l of issue.labels.nodes) {
        if (!l.name.startsWith(LABEL_PREFIX) || l.name === want) continue;
        const r = await labelOp('TarsRemoveLabel', id, l.id);
        if (!r.ok) return r;
        issue = r.value.issueRemoveLabel.issue;
      }
      if (agentId && !issue.labels.nodes.some(l => l.name === want)) {
        const label = await labelFor(agentId);
        if (!label.ok) return label;
        // Recorded before the label lands, so the label is never seen as foreign: a failed add leaves a record with no
        // label, which names nobody.
        opts.claims.set(id, agentId);
        const r = await labelOp('TarsAddLabel', id, label.value);
        if (!r.ok) { opts.claims.set(id, null); return r; }
        issue = r.value.issueAddLabel.issue;
      }
      opts.claims.set(id, agentId);
      return { ok: true, value: cardOf(issue) };
    },
    async comment(id, markdown) {
      const r = await gql<{ commentCreate: { success: boolean } }>('TarsComment', 'mutation TarsComment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }', { input: { issueId: id, body: markdown } });
      return r.ok ? { ok: true, value: { id } } : r;
    },
    async remove(id) {
      const r = await gql<{ issueArchive: { success: boolean } }>('TarsArchive', 'mutation TarsArchive($id: String!) { issueArchive(id: $id) { success } }', { id });
      return r.ok ? { ok: true, value: { id } } : r;
    },
  };

  return {
    id: 'linear',
    name: 'Linear',
    status: () => (opts.token() ? { state: 'connected' } : { state: 'not-configured' }),
    board,
    agents: labelClaimRules({ tool: 'Linear', board, boardOf: opts.teamOfProject }),
  };
}
