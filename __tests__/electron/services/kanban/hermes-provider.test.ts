import { describe, it, expect, beforeEach } from 'vitest';
import { FakeHermes } from '../../../fixtures/fake-hermes';
import { hermesProvider } from '../../../../electron/services/kanban/hermes-provider';
import { changesBetween, type KanbanCard } from '../../../../electron/services/kanban/provider';
import {
  listTasks, createParkedTask, claimTask, getTask, reportProgress, moveTask, completeTask, deleteTask, laneOf, TARS_LANE, HERMES_SIGNED_OUT,
  type KanbanCaller,
} from '../../../../electron/services/kanban-board';

/**
 * The kanban provider interface, with Hermes as its first implementation (t-9384f884, step 1 of the kanbans other
 * than Hermes). The fake Hermes of __tests__/fixtures stands in for the gateway, as in kanban-board.test.ts.
 *
 * How it fails, written before the code:
 *  1. The columns are a list written in Tars, not the board's own: a gateway that answers its columns in another order,
 *     or with one more, is shown Tars's eight. Or none at all when the gateway names none, where Hermes's eight are
 *     what its board has.
 *  2. A column's kind is wrong: the parked state (`scheduled`) is not backlog, `running` or `review` is not doing,
 *     `done` is not done, a state Tars does not know is not `other`.
 *  3. The agent and the person are confused: a task on an agent's lane (`tars:<id>`) shows that lane as its assignee
 *     and no agent; a Hermes profile shows as an agent; the Tars lane with nobody on it (`tars:unclaimed`) shows as
 *     either.
 *  4. A project's cards include another project's: a gateway that ignores the tenant filter hands one project the
 *     whole board.
 *  5. The version does not move when a card does (its column, its lane, its title, its body, its priority), or
 *     moves when nothing did: polling then misses a change or reports every card at every read.
 *  6. changesBetween misses a new card or a removed one, or reports a card that did not change.
 *  7. A move, an assignment or an agent's claim writes the wrong field: setAgent must write the agent's lane, or the
 *     Tars lane for nobody; assign writes the profile as given.
 *  8. A board with no Hermes behind it says nothing a person can act on: not configured, a connection file that cannot
 *     be used, a session Hermes refuses (needsSignIn, the sentence the tools say), a gateway that does not answer.
 *  9. The agents' rules through the provider differ from kanban-board's own: the same calls must give the same
 *     answers, and the same writes on the board. (QA's gate at baac5cf50, a case added after the code, which already
 *     met it: every rule, a claim an agent makes for another of its project and a delete among them.)
 * 10. The provider says it is usable when it is not, or the other way round.
 */

const PROJECT = '/work/alpha';
const OTHER = '/work/beta';
const caller: KanbanCaller = { agentId: 'agent-aaaa1111', name: 'Builder', projectPath: PROJECT };

let fake: FakeHermes;
beforeEach(() => { fake = new FakeHermes(); });

async function seed(title: string, patch: { status?: string; assignee?: string | null; tenant?: string; priority?: number } = {}) {
  const r = await fake.create({ title, body: `${title} body`, tenant: patch.tenant ?? PROJECT, assignee: patch.assignee ?? TARS_LANE, priority: patch.priority ?? 0 });
  if (!r.success) throw new Error('seed failed');
  // The gateway, and the fake, answer a create as `{ task: {...} }`.
  const id = ((r.task as { task?: { id: string } }).task ?? (r.task as { id: string })).id;
  const t = fake.tasks.get(id)!;
  if (patch.status) t.status = patch.status;
  return id;
}

describe('1 and 2. columns', () => {
  it('are the board\'s own, in its order, each with its kind', async () => {
    const p = hermesProvider(() => fake);
    const r = await p.board.listColumns('');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.map(c => [c.id, c.kind])).toEqual([
      ['triage', 'todo'], ['todo', 'todo'], ['scheduled', 'backlog'], ['ready', 'todo'],
      ['running', 'doing'], ['blocked', 'other'], ['review', 'doing'], ['done', 'done'],
    ]);
  });

  it('follow a gateway that answers other columns', async () => {
    const gateway = { ...fake, board: async () => ({ success: true as const, board: { columns: [{ name: 'done', tasks: [] }, { name: 'archived', tasks: [] }, { name: 'ready', tasks: [] }] } }) };
    const r = await hermesProvider(() => gateway as unknown as FakeHermes).board.listColumns('');
    expect(r.ok && r.value.map(c => [c.id, c.kind])).toEqual([['done', 'done'], ['archived', 'done'], ['ready', 'todo']]);
  });

  it('fall back to Hermes\'s eight when the gateway names none', async () => {
    const gateway = { ...fake, board: async () => ({ success: true as const, board: {} }) };
    const r = await hermesProvider(() => gateway as unknown as FakeHermes).board.listColumns('');
    expect(r.ok && r.value.length).toBe(8);
  });

  it('give an unknown state the kind other', async () => {
    const gateway = { ...fake, board: async () => ({ success: true as const, board: { columns: [{ name: 'someday', tasks: [] }] } }) };
    const r = await hermesProvider(() => gateway as unknown as FakeHermes).board.listColumns('');
    expect(r.ok && r.value[0].kind).toBe('other');
  });
});

describe('3 and 4. cards', () => {
  it('tell the agent holding a card from the tool\'s own assignee', async () => {
    const onLane = await seed('claimed', { status: 'ready', assignee: laneOf(caller.agentId) });
    const onProfile = await seed('hermes', { status: 'running', assignee: 'coder' });
    const parked = await seed('parked', { status: 'scheduled', assignee: TARS_LANE });
    const r = await hermesProvider(() => fake).board.listCards('', { project: PROJECT });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.value.map(c => [c.id, c]));
    expect([by[onLane].agentId, by[onLane].assignee]).toEqual([caller.agentId, null]);
    expect([by[onProfile].agentId, by[onProfile].assignee]).toEqual([null, 'coder']);
    expect([by[parked].agentId, by[parked].assignee]).toEqual([null, null]);
    expect(by[parked].kind).toBe('backlog');
    expect(by[onProfile].project).toBe(PROJECT);
  });

  it('of a project are only that project\'s, even from a gateway that ignores the filter', async () => {
    await seed('mine');
    await seed('theirs', { tenant: OTHER });
    fake.ignoreTenant = true;
    const r = await hermesProvider(() => fake).board.listCards('', { project: PROJECT });
    expect(r.ok && r.value.map(c => c.title)).toEqual(['mine']);
  });

  it('of the whole board are every project\'s', async () => {
    await seed('mine');
    await seed('theirs', { tenant: OTHER });
    const r = await hermesProvider(() => fake).board.listCards('');
    expect(r.ok && r.value.map(c => c.title).sort()).toEqual(['mine', 'theirs']);
  });

  it('read back with their comments', async () => {
    const id = await seed('with notes');
    await fake.comment(id, 'first note');
    const r = await hermesProvider(() => fake).board.getCard(id);
    expect(r.ok && [r.value.title, r.value.comments.map(c => c.body)]).toEqual(['with notes', ['first note']]);
  });
});

describe('5 and 6. polling', () => {
  async function cards(): Promise<KanbanCard[]> {
    const r = await hermesProvider(() => fake).board.listCards('', { project: PROJECT });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  it('a version moves with each field a card shows, and only then', async () => {
    const id = await seed('task');
    const v0 = (await cards())[0].version;
    expect((await cards())[0].version).toBe(v0);
    const t = fake.tasks.get(id)!;
    const seen = new Set([v0]);
    for (const change of [() => { t.status = 'scheduled'; }, () => { t.assignee = laneOf('x'); }, () => { t.title = 'renamed'; }, () => { t.body = 'new body'; }, () => { t.priority = 1; }]) {
      change();
      const v = (await cards())[0].version;
      expect(seen.has(v), 'a change left the version as it was').toBe(false);
      seen.add(v);
    }
  });

  it('changesBetween says what is new, what moved and what went, and nothing else', async () => {
    const a = await seed('a');
    const b = await seed('b');
    const before = await cards();
    fake.tasks.get(a)!.status = 'scheduled';
    fake.tasks.delete(b);
    const c = await seed('c');
    const changes = changesBetween(before, await cards());
    expect(changes.changed.map(x => x.id).sort()).toEqual([a, c].sort());
    expect(changes.removed).toEqual([b]);
    expect(changesBetween(await cards(), await cards())).toEqual({ changed: [], removed: [] });
  });
});

describe('7. writes', () => {
  it('a move writes the status, an assignment the profile, an agent its lane, nobody the Tars lane', async () => {
    const id = await seed('task', { status: 'scheduled' });
    const p = hermesProvider(() => fake).board;
    expect((await p.moveCard(id, 'ready')).ok).toBe(true);
    expect(fake.tasks.get(id)!.status).toBe('ready');
    expect((await p.setAgent(id, caller.agentId)).ok).toBe(true);
    expect(fake.tasks.get(id)!.assignee).toBe(laneOf(caller.agentId));
    expect((await p.setAgent(id, null)).ok).toBe(true);
    expect(fake.tasks.get(id)!.assignee).toBe(TARS_LANE);
    expect((await p.assign(id, 'coder')).ok).toBe(true);
    expect(fake.tasks.get(id)!.assignee).toBe('coder');
  });

  it('a card is created on a project, in the column asked, and commented and removed', async () => {
    const p = hermesProvider(() => fake).board;
    const made = await p.createCard('', { title: 'New', body: 'b', project: PROJECT, column: 'todo', priority: 'high' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const t = fake.tasks.get(made.value.id)!;
    expect([t.tenant, t.status, t.priority, made.value.column]).toEqual([PROJECT, 'todo', 1, 'todo']);
    expect((await p.comment(made.value.id, 'hello')).ok).toBe(true);
    expect(fake.comments.get(made.value.id)?.map(c => c.body)).toEqual(['hello']);
    expect((await p.remove(made.value.id)).ok).toBe(true);
    expect(fake.tasks.has(made.value.id)).toBe(false);
  });

  it('a title is required', async () => {
    const r = await hermesProvider(() => fake).board.createCard('', { title: '  ' });
    expect(r.ok ? 0 : r.status).toBe(400);
  });
});

describe('8. no board behind it', () => {
  it('not configured, unusable, signed out, unreachable: each said', async () => {
    const none = await hermesProvider(() => null).board.listCards('');
    expect(!none.ok && [none.status, /not configured/i.test(none.error)]).toEqual([503, true]);
    const unusable = await hermesProvider(() => ({ unusable: 'its address is not a URL.' })).board.listColumns('');
    expect(!unusable.ok && unusable.error).toContain('its address is not a URL.');
    fake.signedOut = true;
    const out = await hermesProvider(() => fake).board.listCards('');
    expect(!out.ok && [out.error, out.needsSignIn]).toEqual([HERMES_SIGNED_OUT, true]);
    fake.signedOut = false;
    fake.down = true;
    const down = await hermesProvider(() => fake).board.getCard('x');
    expect(!down.ok && [down.status, /ECONNREFUSED/.test(down.error)]).toEqual([502, true]);
  });
});

describe('9. the agents\' rules', () => {
  it('give what kanban-board gives, and write what it writes', async () => {
    const twin = new FakeHermes();
    const p = hermesProvider(() => fake).agents;
    const viaProvider = await p.createParkedTask(caller, { title: 'Ship it', description: 'd' });
    const direct = await createParkedTask(twin, caller, { title: 'Ship it', description: 'd' });
    expect(viaProvider.ok && direct.ok).toBe(true);
    if (!viaProvider.ok || !direct.ok) return;
    expect({ ...viaProvider.value, id: '' }).toEqual({ ...direct.value, id: '' });
    expect((await p.claimTask(caller, viaProvider.value.id)).ok).toBe(true);
    expect((await claimTask(twin, caller, direct.value.id)).ok).toBe(true);
    const a = await p.listTasks(caller, {});
    const b = await listTasks(twin, caller, {});
    expect(a.ok && a.value.map(t => ({ ...t, id: '' }))).toEqual(b.ok && b.value.map(t => ({ ...t, id: '' })));
    expect([...fake.history.values()].map(h => h.map(s => s.status))).toEqual([...twin.history.values()].map(h => h.map(s => s.status)));
  });

  it('give what kanban-board gives for every rule: a claim for another agent, its progress and end, a move back, a delete', async () => {
    const twin = new FakeHermes();
    const p = hermesProvider(() => fake).agents;
    const peer: KanbanCaller = { agentId: 'agent-bbbb2222', name: 'Helper', projectPath: PROJECT };
    // Each answer with its task's id written ID, the two boards' ids being their own.
    const same = (r: unknown, id: string) => JSON.parse(JSON.stringify(r).split(id).join('ID'));
    const twice = async <T>(viaProvider: (id: string) => Promise<T>, direct: (id: string) => Promise<T>, ids: [string, string]) => {
      expect(same(await viaProvider(ids[0]), ids[0])).toEqual(same(await direct(ids[1]), ids[1]));
    };
    const filed = async () => {
      const a = await p.createParkedTask(caller, { title: 'Hand it on', description: 'd' });
      const b = await createParkedTask(twin, caller, { title: 'Hand it on', description: 'd' });
      if (!a.ok || !b.ok) throw new Error('not filed');
      return [a.value.id, b.value.id] as [string, string];
    };
    const one = await filed();
    await twice(id => p.claimTask(caller, id, peer), id => claimTask(twin, caller, id, peer), one);
    expect(fake.tasks.get(one[0])?.assignee).toBe(laneOf(peer.agentId));
    await twice(id => p.getTask(peer, id), id => getTask(twin, peer, id), one);
    await twice(id => p.reportProgress(peer, id, 40), id => reportProgress(twin, peer, id, 40), one);
    await twice(id => p.moveTask(peer, id, 'backlog'), id => moveTask(twin, peer, id, 'backlog'), one);
    await twice(id => p.claimTask(peer, id), id => claimTask(twin, peer, id), one);
    await twice(id => p.completeTask(peer, id, 'shipped'), id => completeTask(twin, peer, id, 'shipped'), one);
    const two = await filed();
    await twice(id => p.deleteTask(caller, id), id => deleteTask(twin, caller, id), two);
    expect([fake.tasks.has(two[0]), twin.tasks.has(two[1])]).toEqual([false, false]);
    expect([...fake.history.values()].map(h => h.map(s => [s.status, s.assignee]))).toEqual([...twin.history.values()].map(h => h.map(s => [s.status, s.assignee])));
  });

  it('refuse as kanban-board refuses when there is no Hermes', async () => {
    const r = await hermesProvider(() => null).agents.listTasks(caller, {});
    const direct = await listTasks(null, caller, {});
    expect(r).toEqual(direct);
  });
});

describe('10. status', () => {
  it('connected, not configured, or unusable with why', () => {
    expect(hermesProvider(() => fake).status()).toEqual({ state: 'connected' });
    expect(hermesProvider(() => null).status()).toEqual({ state: 'not-configured' });
    expect(hermesProvider(() => ({ unusable: 'no address.' })).status()).toEqual({ state: 'unusable', why: 'no address.' });
  });
});
