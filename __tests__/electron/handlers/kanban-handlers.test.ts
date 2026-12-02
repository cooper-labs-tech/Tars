import { describe, it, expect, beforeEach } from 'vitest';
import { FakeHermes } from '../../fixtures/fake-hermes';
import { hermesProvider } from '../../../electron/services/kanban/hermes-provider';
import { kanbanChannels } from '../../../electron/handlers/kanban-handlers';
import { TARS_LANE, laneOf } from '../../../electron/services/kanban-board';

/**
 * The window's `kanban:*` channels, over whichever provider is in use (t-9384f884): what the Kanban page will call in
 * place of `hermes:kanban:*`, whose 8 columns it writes in.
 *
 * How it fails, written before the code:
 *  1. A channel passes the window's arguments on unchecked: an id that is not a string, an empty one, a column that is
 *     not a string, a priority that is none of low, medium, high, a title that is not a string. Each must be refused
 *     with a 400 and nothing written on the board.
 *  2. A channel answers in a shape of its own instead of the provider's reply (`ok`, `value` or `status`, `error`):
 *     the page would need one reader per channel.
 *  3. The provider list leaves out the one in use, or says it is usable when its connection is not there.
 *  4. A channel is missing: the page could not do with the provider what it does with Hermes's channels today (the
 *     board, a card, create, move, assign, comment, delete) plus the columns it now writes in.
 */

let fake: FakeHermes;
let ch: ReturnType<typeof kanbanChannels>;
beforeEach(() => {
  fake = new FakeHermes();
  // An agent of the seeded cards' project, which setAgent now checks (kanban-guards.test.ts, I-1).
  ch = kanbanChannels(() => hermesProvider(() => fake), () => [{ id: 'hermes', name: 'Hermes', inUse: true, state: 'connected' }],
    id => (id === 'agent-1' ? { projectPath: '/p' } : undefined));
});

async function seed(): Promise<string> {
  const r = await fake.create({ title: 't', body: 'b', tenant: '/p', assignee: TARS_LANE });
  if (!r.success) throw new Error('seed');
  return ((r.task as { task?: { id: string } }).task ?? (r.task as { id: string })).id;
}

describe('4. the channels', () => {
  it('are every one the page needs', () => {
    expect(Object.keys(ch).sort()).toEqual([
      'kanban:assign', 'kanban:boards', 'kanban:card', 'kanban:cards', 'kanban:columns', 'kanban:comment',
      'kanban:createCard', 'kanban:moveCard', 'kanban:providers', 'kanban:removeCard', 'kanban:setAgent',
    ]);
  });
});

describe('1. arguments from the window are checked', () => {
  it('refuses a missing or non-string id, column, title or priority, and writes nothing', async () => {
    const id = await seed();
    const before = JSON.stringify([...fake.tasks.values()]);
    const bad: Array<[string, unknown]> = [
      ['kanban:card', { id: 42 }],
      ['kanban:card', {}],
      ['kanban:moveCard', { id, column: 7 }],
      ['kanban:moveCard', { id: '', column: 'done' }],
      ['kanban:assign', { id, assignee: { name: 'x' } }],
      ['kanban:setAgent', { id, agentId: 5 }],
      ['kanban:comment', { id, body: null }],
      ['kanban:removeCard', { id: ['a'] }],
      ['kanban:createCard', { title: 3 }],
      ['kanban:createCard', { title: 'ok', priority: 'urgent' }],
      ['kanban:createCard', { title: 'ok', column: 9 }],
      ['kanban:cards', { project: 12 }],
      ['kanban:columns', { board: false }],
    ];
    for (const [name, args] of bad) {
      const r = await ch[name](args) as { ok: boolean; status?: number };
      expect([name, r.ok, r.status]).toEqual([name, false, 400]);
    }
    expect(JSON.stringify([...fake.tasks.values()])).toBe(before);
  });
});

describe('2. answers are the provider\'s', () => {
  it('a read, a write and a refusal in the one shape', async () => {
    const id = await seed();
    const cols = await ch['kanban:columns']({}) as { ok: boolean; value: Array<{ id: string }> };
    expect(cols.ok && cols.value.length).toBe(8);
    const moved = await ch['kanban:moveCard']({ id, column: 'scheduled' }) as { ok: boolean; value: { column: string } };
    expect(moved.ok && moved.value.column).toBe('scheduled');
    const claimed = await ch['kanban:setAgent']({ id, agentId: 'agent-1' }) as { ok: boolean };
    expect(claimed.ok && fake.tasks.get(id)!.assignee).toBe(laneOf('agent-1'));
    fake.signedOut = true;
    const refused = await ch['kanban:cards']({ project: '/p' }) as { ok: boolean; status: number; needsSignIn?: boolean };
    expect([refused.ok, refused.status, refused.needsSignIn]).toEqual([false, 503, true]);
  });

  it('a card created with its fields, read back with its comments, then removed', async () => {
    const made = await ch['kanban:createCard']({ title: 'New', body: 'b', project: '/p', column: 'todo', priority: 'low' }) as { ok: boolean; value: { id: string } };
    expect(made.ok).toBe(true);
    await ch['kanban:comment']({ id: made.value.id, body: 'note' });
    const card = await ch['kanban:card']({ id: made.value.id }) as { ok: boolean; value: { comments: Array<{ body: string }>; priority: string } };
    expect(card.ok && [card.value.priority, card.value.comments.map(c => c.body)]).toEqual(['low', ['note']]);
    expect((await ch['kanban:removeCard']({ id: made.value.id }) as { ok: boolean }).ok).toBe(true);
  });
});

describe('3. the provider list', () => {
  it('names each provider, the one in use, and whether it can be used', async () => {
    const r = await ch['kanban:providers']({}) as { ok: boolean; value: Array<{ id: string; inUse: boolean; state: string }> };
    expect(r.ok && r.value).toEqual([{ id: 'hermes', name: 'Hermes', inUse: true, state: 'connected' }]);
  });
});
