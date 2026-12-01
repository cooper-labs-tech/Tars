import { describe, it, expect, beforeEach } from 'vitest';
import { FakeHermes } from '../../fixtures/fake-hermes';
import { hermesProvider } from '../../../electron/services/kanban/hermes-provider';
import { kanbanChannels } from '../../../electron/handlers/kanban-handlers';
import { TARS_LANE, TARS_TASK_MARK, laneOf } from '../../../electron/services/kanban-board';

/**
 * The window's kanban:* writes that the Audit asked to guard before the Kanban page uses them (#718, I-1 and I-2).
 *
 * How it fails, written before the code:
 *  1. (I-1) setAgent names an agent Tars does not have, and the card is written on that lane anyway.
 *  2. (I-1) setAgent names an agent of another project than the card's, and the card is written: that agent's
 *     project now holds a card it never sees, and a later claim reads it as taken.
 *  3. (I-1) setAgent races a claim of the same card by an agent: both write, the last one wins, and the agent that
 *     was told it holds the card does not. It must take the same per-task lock a claim takes.
 *  4. (I-2) The window clears the assignee of a Tars card (one Tars filed, or one on a tars: lane), and the card is
 *     left on no lane, where Hermes's dispatcher may take it. It must go back to the Tars lane instead.
 *  5. (I-2) The window moves a Tars card with no lane into a column Hermes's dispatcher reads (todo, ready, blocked),
 *     and it lands there on no lane. It must land on the Tars lane.
 *  6. The guard changes what it must not: a card that is not Tars's is cleared and moved as the owner asked, and a
 *     Tars card the owner gives to a Hermes profile goes to that profile (handing it to Hermes is the owner's choice).
 */

const PROJECT = '/work/alpha';
const OTHER = '/work/beta';
const agents: Record<string, { projectPath: string }> = {
  'agent-aaaa': { projectPath: PROJECT },
  'agent-bbbb': { projectPath: OTHER },
};

let fake: FakeHermes;
let ch: ReturnType<typeof kanbanChannels>;
beforeEach(() => {
  fake = new FakeHermes();
  ch = kanbanChannels(
    () => hermesProvider(() => fake),
    () => [{ id: 'hermes', name: 'Hermes', inUse: true, state: 'connected' }],
    id => agents[id],
  );
});

async function seed(opts: { tars: boolean; assignee?: string | null; status?: string; tenant?: string }): Promise<string> {
  const r = await fake.create({
    title: 't', body: opts.tars ? `work\n\n${TARS_TASK_MARK}` : 'a person\'s card',
    tenant: opts.tenant ?? PROJECT, assignee: opts.assignee === undefined ? TARS_LANE : opts.assignee,
  });
  if (!r.success) throw new Error('seed');
  const id = ((r.task as { task?: { id: string } }).task ?? (r.task as { id: string })).id;
  if (opts.status) fake.tasks.get(id)!.status = opts.status;
  return id;
}
type Reply = { ok: boolean; status?: number; error?: string };

describe('I-1: giving a card to an agent', () => {
  it('1. refuses an agent Tars does not have, and writes nothing', async () => {
    const id = await seed({ tars: true, status: 'scheduled' });
    const r = await ch['kanban:setAgent']({ id, agentId: 'agent-nobody' }) as Reply;
    expect([r.ok, r.status]).toEqual([false, 409]);
    expect(fake.tasks.get(id)!.assignee).toBe(TARS_LANE);
  });

  it('2. refuses an agent of another project than the card\'s, and writes nothing', async () => {
    const id = await seed({ tars: true, status: 'scheduled' });
    const r = await ch['kanban:setAgent']({ id, agentId: 'agent-bbbb' }) as Reply;
    expect([r.ok, r.status]).toEqual([false, 409]);
    expect(r.error).toMatch(/project/);
    expect(fake.tasks.get(id)!.assignee).toBe(TARS_LANE);
  });

  it('gives it to an agent of its own project, and back to nobody', async () => {
    const id = await seed({ tars: true, status: 'scheduled' });
    expect((await ch['kanban:setAgent']({ id, agentId: 'agent-aaaa' }) as Reply).ok).toBe(true);
    expect(fake.tasks.get(id)!.assignee).toBe(laneOf('agent-aaaa'));
    expect((await ch['kanban:setAgent']({ id, agentId: null }) as Reply).ok).toBe(true);
    expect(fake.tasks.get(id)!.assignee).toBe(TARS_LANE);
  });

  it('3. waits for a write of the same card under its lock, rather than racing it', async () => {
    const id = await seed({ tars: true, status: 'scheduled' });
    fake.latencyMs = 5;
    const { underTaskLock } = await import('../../../electron/services/kanban-board');
    const order: string[] = [];
    let release!: () => void;
    const held = underTaskLock(id, () => new Promise<void>(r => { order.push('lock held'); release = () => { order.push('lock released'); r(); }; }));
    const write = (ch['kanban:setAgent']({ id, agentId: 'agent-aaaa' }) as Promise<Reply>).then(r => { order.push('setAgent done'); return r; });
    await new Promise(r => setTimeout(r, 50));
    expect(order).toEqual(['lock held']);
    release();
    await held;
    expect((await write).ok).toBe(true);
    expect(order).toEqual(['lock held', 'lock released', 'setAgent done']);
  });
});

describe('I-2: a Tars card never left on no lane by the window', () => {
  it('4. clearing a Tars card\'s assignee puts it back on the Tars lane', async () => {
    const claimed = await seed({ tars: true, status: 'ready', assignee: laneOf('agent-aaaa') });
    expect((await ch['kanban:assign']({ id: claimed, assignee: null }) as Reply).ok).toBe(true);
    expect(fake.tasks.get(claimed)!.assignee).toBe(TARS_LANE);
  });

  it('5. moving a Tars card with no lane into a column the dispatcher reads puts it on the Tars lane', async () => {
    // From a state Hermes lets each column be reached from (blocked only from todo, ready or running).
    for (const [from, column] of [['scheduled', 'todo'], ['scheduled', 'ready'], ['todo', 'blocked']]) {
      const id = await seed({ tars: true, status: from, assignee: null });
      expect(await ch['kanban:moveCard']({ id, column }), column).toMatchObject({ ok: true });
      expect([column, fake.tasks.get(id)!.status, fake.tasks.get(id)!.assignee]).toEqual([column, column, TARS_LANE]);
    }
  });

  it('6. leaves a card that is not Tars\'s as the owner asked, and lets a Tars card go to a Hermes profile', async () => {
    const theirs = await seed({ tars: false, status: 'ready', assignee: 'coder' });
    expect((await ch['kanban:assign']({ id: theirs, assignee: null }) as Reply).ok).toBe(true);
    expect(fake.tasks.get(theirs)!.assignee).toBe(null);
    const tars = await seed({ tars: true, status: 'scheduled' });
    expect((await ch['kanban:assign']({ id: tars, assignee: 'coder' }) as Reply).ok).toBe(true);
    expect(fake.tasks.get(tars)!.assignee).toBe('coder');
  });
});
