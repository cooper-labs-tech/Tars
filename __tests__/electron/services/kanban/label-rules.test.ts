import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FakeLinear } from '../../../fixtures/fake-linear';
import { linearProvider, memoryClaimBook } from '../../../../electron/services/kanban/linear-provider';
import type { KanbanProvider } from '../../../../electron/services/kanban/provider';
import type { KanbanCaller } from '../../../../electron/services/kanban-board';

/**
 * The agents' rules on a board with no dispatcher, where an agent holds a card by a `tars:<id>` label Tars writes and
 * the person assigned stays (label-rules.ts; Linear first, GitHub Projects next). Through Linear's provider and its
 * stand-in.
 *
 * How it fails, written before the code:
 *  1. A task an agent files is not in the team's backlog state, or does not say who filed it.
 *  2. A task is filed in another project than the caller's.
 *  3. Two agents claim the same card and both are told they hold it. (QA's gate at 04797cb5f, after the code, which
 *     already met it:) or a claim handed to an agent of another project gives it the card.
 *  4. (S3) A `tars:<id>` label Tars did not write is taken as that agent's claim: the agent lists it as its own, and a
 *     claim for it (by itself, or handed by another agent, which is what types the task into it) succeeds, so a
 *     person or an automation adding a label could hand an agent work. It must show as claimed outside Tars, and a
 *     claim must be refused.
 *  5. A claim leaves the card where it was instead of the team's first started state, or writes no note.
 *  6. An agent reports progress on, finishes or releases a card it does not hold.
 *  7. Done does not reach the team's first completed state, or loses the summary.
 *  8. An agent deletes a card it neither holds nor filed; a deletion deletes instead of archiving.
 *  9. A project with no team linked answers anything but a refusal that says so.
 */

const PROJECT = '/work/alpha';
const a: KanbanCaller = { agentId: 'agent-aaaa', name: 'Builder', projectPath: PROJECT };
const b: KanbanCaller = { agentId: 'agent-bbbb', name: 'Tester', projectPath: PROJECT };

let fake: FakeLinear;
let p: KanbanProvider;
beforeEach(async () => {
  fake = new FakeLinear();
  await fake.start();
  p = linearProvider({
    token: () => fake.token, url: fake.url, claims: memoryClaimBook(),
    projectOfTeam: t => (t === 'team-1' ? PROJECT : null), teamOfProject: pr => (pr === PROJECT ? 'team-1' : null),
  });
});
afterEach(() => fake.stop());

describe('filing', () => {
  it('1 and 2. lands in the backlog state, signed, and only in the caller\'s project', async () => {
    const r = await p.agents.createParkedTask(a, { title: 'Fix login', description: 'details' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const i = fake.issues.get(r.value.id)!;
    expect(i.stateId).toBe('st-backlog');
    expect(i.description).toMatch(/Filed by Builder \(Tars agent agent-aaaa\)\.$/);
    expect(r.value.column).toBe('backlog');
    const elsewhere = await p.agents.createParkedTask(a, { title: 'x', description: '', projectPath: '/work/beta' });
    expect(!elsewhere.ok && elsewhere.status).toBe(403);
  });
});

describe('claims', () => {
  it('3 and 5. one agent at a time; the card moves to the first started state with a note', async () => {
    const i = fake.seedIssue({ title: 't' });
    const [r1, r2] = await Promise.all([p.agents.claimTask(a, i.id), p.agents.claimTask(b, i.id)]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
    const loser = r1.ok ? r2 : r1;
    expect(!loser.ok && loser.status).toBe(409);
    expect(fake.issues.get(i.id)!.stateId).toBe('st-doing');
    expect(fake.issues.get(i.id)!.comments.some(c => /^Claimed by (Builder|Tester), Tars agent/.test(c.body))).toBe(true);
  });

  it('4. (S3) a label Tars did not write is claimed outside Tars, never the agent\'s, and a claim for it is refused', async () => {
    const i = fake.seedIssue({ title: 'planted', labelIds: [fake.labelNamed('tars:agent-aaaa').id] });
    const mine = await p.agents.listTasks(a, { mine: true });
    expect(mine.ok && mine.value).toEqual([]);
    const all = await p.agents.listTasks(a, {});
    expect(all.ok && all.value.map(t => [t.holder, t.heldByCaller, t.column])).toEqual([['claimed outside Tars', false, 'ongoing']]);
    const self = await p.agents.claimTask(a, i.id);
    expect(!self.ok && [self.status, /outside Tars/.test(self.error)]).toEqual([409, true]);
    const handed = await p.agents.claimTask(b, i.id, a);
    expect(!handed.ok && handed.status).toBe(409);
    expect(fake.issues.get(i.id)!.stateId).toBe('st-backlog');
  });

  it('3. (QA\'s gate at 04797cb5f) a claim handed to an agent of another project is refused, the card left as it was', async () => {
    const i = fake.seedIssue({ title: 't' });
    const elsewhere: KanbanCaller = { agentId: 'agent-cccc', name: 'Elsewhere', projectPath: '/work/beta' };
    const handed = await p.agents.claimTask(a, i.id, elsewhere);
    expect(!handed.ok && handed.status).toBe(403);
    expect([fake.issues.get(i.id)!.stateId, fake.issues.get(i.id)!.labelIds]).toEqual(['st-backlog', []]);
  });
});

describe('holding', () => {
  it('6 and 7. only the holder reports, finishes or releases; done reaches the completed state with its summary', async () => {
    const i = fake.seedIssue({ title: 't' });
    await p.agents.claimTask(a, i.id);
    for (const r of [await p.agents.reportProgress(b, i.id, 50), await p.agents.completeTask(b, i.id, 'x'), await p.agents.moveTask(b, i.id, 'backlog')]) {
      expect(!r.ok && r.status).toBe(409);
    }
    expect((await p.agents.reportProgress(a, i.id, 40)).ok).toBe(true);
    const done = await p.agents.completeTask(a, i.id, 'Shipped in #12');
    expect(done.ok && done.value.column).toBe('done');
    expect(fake.issues.get(i.id)!.stateId).toBe('st-done');
    expect(fake.issues.get(i.id)!.comments.map(c => c.body)).toContain('Done: Shipped in #12');
  });

  it('release takes the label off and puts the card back in the backlog', async () => {
    const i = fake.seedIssue({ title: 't' });
    await p.agents.claimTask(a, i.id);
    const r = await p.agents.moveTask(a, i.id, 'backlog');
    expect(r.ok && r.value.column).toBe('backlog');
    expect(fake.issues.get(i.id)!.labelIds).toEqual([]);
    expect(fake.issues.get(i.id)!.stateId).toBe('st-backlog');
  });
});

describe('deleting', () => {
  it('8. only the holder, or the filer while nobody holds it; and it archives', async () => {
    const filed = await p.agents.createParkedTask(a, { title: 'mine', description: '' });
    if (!filed.ok) throw new Error('file');
    expect((await p.agents.deleteTask(b, filed.value.id)).ok).toBe(false);
    expect((await p.agents.deleteTask(a, filed.value.id)).ok).toBe(true);
    expect(fake.issues.get(filed.value.id)!.archived).toBe(true);
  });
});

describe('9. a project with no team', () => {
  it('is refused in words', async () => {
    const r = await p.agents.listTasks({ ...a, projectPath: '/work/beta' }, {});
    expect(!r.ok && [r.status, /no Linear team/.test(r.error)]).toEqual([503, true]);
  });
});
