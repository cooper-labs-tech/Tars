import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FakeLinear } from '../../../fixtures/fake-linear';
import { linearProvider, memoryClaimBook } from '../../../../electron/services/kanban/linear-provider';
import type { KanbanProvider } from '../../../../electron/services/kanban/provider';

/**
 * Linear as a kanban provider: its board (step 2 of the kanbans). A stand-in of Linear's GraphQL API answers, with
 * the shapes of its public schema; a team is a board, linked to one Tars project.
 *
 * How it fails, written before the code:
 *  1. The columns are not the team's workflow states in their order, or a state's type gives the wrong kind
 *     (backlog, unstarted, started, completed, canceled, triage).
 *  2. A card's agent is read from a `tars:<id>` label Tars did not write (the Audit's S3): such a card must show no
 *     agent and say it was claimed outside Tars. A label Tars wrote names its agent.
 *  3. The person Linear assigns is taken for a Tars agent, or lost.
 *  4. A project's cards include another project's: a team not linked to the project gives none.
 *  5. Giving a card to an agent replaces the card's other labels, leaves a former agent's label, or does not record
 *     that Tars wrote it; taking it back leaves a tars: label.
 *  6. A move, a comment, a creation or a removal writes the wrong thing: a removal must archive, never delete.
 *  7. Linear refusing the token is not said as a sign-in to make again (needsSignIn); its rate limit is not said
 *     with when to try again; an unknown error is thrown raw.
 *  8. The version does not move when the card does (Linear's updatedAt).
 */

let fake: FakeLinear;
let p: KanbanProvider;
let claims: ReturnType<typeof memoryClaimBook>;
/** The token Tars holds, apart from the one the stand-in accepts, so a test can make them differ. */
let held: string;
const links: Record<string, string> = { 'team-1': '/work/alpha' };

beforeEach(async () => {
  fake = new FakeLinear();
  await fake.start();
  claims = memoryClaimBook();
  held = fake.token;
  p = linearProvider({
    token: () => held, url: fake.url, claims,
    projectOfTeam: team => links[team] ?? null,
    teamOfProject: project => Object.keys(links).find(t => links[t] === project) ?? null,
  });
});
afterEach(() => fake.stop());

describe('1. columns', () => {
  it('are the team\'s states in their order, each with its kind', async () => {
    const r = await p.board.listColumns('team-1');
    expect(r.ok && r.value.map(c => [c.name, c.kind])).toEqual([
      ['Triage', 'todo'], ['Backlog', 'backlog'], ['Todo', 'todo'], ['In Progress', 'doing'], ['Done', 'done'], ['Canceled', 'done'],
    ]);
  });
  it('boards are the teams', async () => {
    const r = await p.board.listBoards();
    expect(r.ok && r.value.map(b => b.name)).toEqual(['Platform', 'Web']);
  });
});

describe('2 and 3. who holds a card', () => {
  it('a label Tars wrote names its agent; one it did not write is claimed outside Tars; a person stays a person', async () => {
    const written = fake.seedIssue({ title: 'ours' });
    expect((await p.board.setAgent(written.id, 'agent-aaaa')).ok).toBe(true);
    const foreign = fake.seedIssue({ title: 'planted', labelIds: [fake.labelNamed('tars:agent-aaaa').id], assigneeName: 'Ada' });
    const r = await p.board.listCards('team-1', { project: '/work/alpha' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.value.map(c => [c.id, c]));
    expect([by[written.id].agentId, by[written.id].claimedOutside ?? false]).toEqual(['agent-aaaa', false]);
    expect([by[foreign.id].agentId, by[foreign.id].claimedOutside, by[foreign.id].assignee]).toEqual([null, true, 'Ada']);
  });
});

describe('4. a project\'s cards', () => {
  it('a team not linked to the project gives none', async () => {
    fake.seedIssue({ title: 'a' });
    const r = await p.board.listCards('team-1', { project: '/work/beta' });
    expect(r.ok && r.value).toEqual([]);
    const mine = await p.board.listCards('team-1', { project: '/work/alpha' });
    expect(mine.ok && mine.value.map(c => [c.title, c.project])).toEqual([['a', '/work/alpha']]);
  });
});

describe('5. giving a card to an agent', () => {
  it('adds one label, keeps the others, drops a former agent\'s, records it, and takes it all back', async () => {
    const other = fake.labelNamed('bug');
    const i = fake.seedIssue({ title: 't', labelIds: [other.id] });
    await p.board.setAgent(i.id, 'agent-aaaa');
    await p.board.setAgent(i.id, 'agent-bbbb');
    const names = () => fake.issues.get(i.id)!.labelIds.map(id => fake.labels.find(l => l.id === id)!.name).sort();
    expect(names()).toEqual(['bug', 'tars:agent-bbbb']);
    expect(claims.get(i.id)).toBe('agent-bbbb');
    expect(fake.calls.filter(c => c.op === 'TarsUpdateIssue' && 'labelIds' in (c.variables.input as object))).toHaveLength(0);
    await p.board.setAgent(i.id, null);
    expect(names()).toEqual(['bug']);
    expect(claims.get(i.id)).toBeUndefined();
  });
});

describe('6 and 8. writes', () => {
  it('create, move, comment, archive, and the version moves', async () => {
    const made = await p.board.createCard('team-1', { title: 'New', body: 'b', column: 'st-todo', priority: 'high' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const i = fake.issues.get(made.value.id)!;
    expect([i.title, i.stateId, i.priority, made.value.kind]).toEqual(['New', 'st-todo', 2, 'todo']);
    const v0 = made.value.version;
    const moved = await p.board.moveCard(i.id, 'st-doing');
    expect(moved.ok && [moved.value.kind, moved.value.version !== v0]).toEqual(['doing', true]);
    expect((await p.board.comment(i.id, 'note')).ok).toBe(true);
    const read = await p.board.getCard(i.id);
    expect(read.ok && read.value.comments.map(c => c.body)).toEqual(['note']);
    expect((await p.board.remove(i.id)).ok).toBe(true);
    expect(fake.issues.get(i.id)!.archived).toBe(true);
  });
});

describe('7. Linear refusing', () => {
  it('a token Linear refuses asks for a sign-in again; a rate limit says when; an error is said', async () => {
    fake.token = 'revoked-on-linear';
    const out = await p.board.listBoards();
    expect(!out.ok && [out.status, out.needsSignIn]).toEqual([503, true]);
    fake.token = held;
    fake.rateLimited = true;
    const slow = await p.board.listBoards();
    expect(!slow.ok && [slow.status, /30 s/.test(slow.error)]).toEqual([429, true]);
    fake.rateLimited = false;
    const missing = await p.board.getCard('nope');
    expect(!missing.ok && [missing.status, /not found/i.test(missing.error)]).toEqual([502, true]);
    const none = linearProvider({ token: () => null, url: fake.url, claims, projectOfTeam: () => null, teamOfProject: () => null });
    const signedOut = await none.board.listBoards();
    expect(!signedOut.ok && signedOut.needsSignIn).toBe(true);
  });
});
