/**
 * What a paired phone reads of the fleet and of a thread, `GET /api/mobile/v1/state` and
 * `GET /api/mobile/v1/threads/:id/history` (electron/services/mobile/phone-state.ts; reports/mobile/PLAN.md § 3.1 and
 * PR 3; board 05). Written before the code, on 2026-12-03.
 *
 * The ways it can fail:
 *  1. A chat's runner is listed twice, as its chat and as an agent of its own; or a chat's runner (kind `chat`) is
 *     listed as an agent.
 *  2. A chat shows a runner the fleet does not confirm: chats.json is in ~/.tars, which every agent may write, so a
 *     record naming another agent would show that agent's name, status and model as the chat's.
 *  3. "Needs you" is not first, or is read from what an agent reports (its status, its `waitingOn`) rather than from
 *     Tars's own records: the asks it holds and the questions still open.
 *  4. A title or a name reaches the phone uncleaned, unmasked or uncut: an automatic title is made of the first words
 *     of a conversation, which may hold a key; a name may hold a bidi override.
 *  5. A row carries more than the phone shows (a token, a path, a prompt, a command line, the skills): only the
 *     listed fields go.
 *  6. Pinned, snoozed and settled are lost, or a snooze past its end still counts.
 *  7. The rest is not newest first, by last activity.
 *  8. A thread's item reaches the phone unmasked, uncleaned, or run into one line; or cut without saying so.
 *  9. An item's sender (`from`) reaches the phone uncleaned.
 * 10. Paging: `before` and `limit` not honoured, a limit past 200 taken, or a malformed one (not a whole number)
 *     taken as anything but the default of 100; the items not oldest first; the total not the thread's.
 * 11. An item carries more than its number, id, kind, time, text and sender (its session id, a field of the record).
 * 12. (PR 4, step 4c; written before the code on 2026-12-04) A row carries no key of its project, by which the phone
 *     sends a message to the project (`POST /api/mobile/v1/projects/:key/messages`); or a key that differs between rows
 *     of one project, is the same for two projects, or holds the project's path, or anything a URL's path would have
 *     to escape (a folder's name may hold any character).
 */
import { describe, it, expect } from 'vitest';
import type { AgentStatus } from '../../../../electron/types';
import type { Chat } from '../../../../electron/services/chats';
import type { NumberedItem } from '../../../../electron/services/chat-history';
import { stateForPhone, historyForPhone } from '../../../../electron/services/mobile/phone-state';

const KEY = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const ZW = '\u{200b}';
const RLO = '\u{202e}';
const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const PROJECT = '/projects/tars';

function agent(id: string, more: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id, name: `Agent ${id}`, status: 'idle', projectPath: PROJECT, skills: ['secret-skill'], provider: 'claude', model: 'opus',
    lastActivity: '2026-12-03T10:00:00.000Z', role: 'worker', cliPath: '/opt/cli', worktreePath: '/projects/tars/.worktrees/x',
    currentSessionId: 'sess-1', prompt: 'do the thing', ...more,
  } as unknown as AgentStatus;
}

function chat(id: string, runnerId: string | null, more: Partial<Chat> = {}): Chat {
  return {
    id, projectPath: PROJECT, number: 2, title: 'Release', titleSource: 'user', runnerId, sessionIds: ['s1'], pinned: false,
    snoozedUntil: null, settledAt: null, inbox: false, createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-03T09:00:00.000Z',
    lastActivityAt: '2026-12-03T09:00:00.000Z', ...more,
  } as Chat;
}

function state(agents: AgentStatus[], chats: Chat[], held: { asks?: string[]; questions?: string[] } = {}) {
  const fleet = new Map(agents.map((a) => [a.id, a]));
  return stateForPhone({
    agents, chats,
    // As chat-runners.ts's runnerOf (core/chat-slots.ts, recordedRunner): the record's runner, when the fleet confirms
    // it runs this chat: of its project, Main's the orchestrator, another's the runner made for it.
    runnerOf: (c) => {
      const a = c.runnerId ? fleet.get(c.runnerId) : undefined;
      if (!a || a.projectPath !== c.projectPath) return undefined;
      const own = c.number === 1 ? a.role === 'orchestrator' && a.kind !== 'chat' : a.kind === 'chat' && a.chatId === c.id;
      return own ? a : undefined;
    },
    asks: (held.asks ?? []).map((agentId) => ({ agentId })),
    questions: (held.questions ?? []).map((agentId) => ({ agentId })),
    now: NOW,
  });
}

describe('the fleet a phone reads', () => {
  it('1. lists a chat once, with its runner, and never its runner as an agent of its own', () => {
    const lead = agent('lead', { role: 'orchestrator' });
    const runner = agent('r1', { kind: 'chat', chatId: 'c2' } as Partial<AgentStatus>);
    const orphan = agent('r9', { kind: 'chat', chatId: 'gone' } as Partial<AgentStatus>);
    const rows = state([lead, runner, orphan, agent('w1')], [chat('c1', 'lead', { number: 1, title: 'Main' }), chat('c2', 'r1')]).threads;
    expect(rows.map((r) => `${r.kind}:${r.id}`).sort()).toEqual(['agent:w1', 'chat:c1', 'chat:c2']);
    expect(rows.find((r) => r.id === 'c1')).toMatchObject({ kind: 'chat', thread: 'c1', agent: { id: 'lead', name: 'Agent lead' } });
    expect(rows.find((r) => r.id === 'w1')).toMatchObject({ kind: 'agent', thread: null });
  });

  it('2. shows no runner the fleet does not confirm, and a record naming an agent does not hide it', () => {
    // A record rewritten by an agent: chat c3 names worker w1, which the fleet does not make any chat's runner.
    const w1 = agent('w1', { status: 'running', model: 'secret-model' });
    const rows = state([w1], [chat('c3', 'w1')]).threads;
    const row = rows.find((r) => r.id === 'c3')!;
    expect(row).toMatchObject({ agent: null, status: null });
    expect(JSON.stringify(row)).not.toContain('secret-model');
    expect(rows.find((r) => r.id === 'w1')).toMatchObject({ kind: 'agent', status: 'running', model: 'secret-model' });
  });

  it('3. puts first what needs the owner, by the asks Tars holds and the open questions, never by what an agent says', () => {
    const says = agent('w2', { status: 'waiting', waitingOn: { kind: 'permission', text: 'trust me' }, lastActivity: '2026-12-03T11:59:00.000Z' } as Partial<AgentStatus>);
    const asks = agent('w3', { lastActivity: '2026-12-03T08:00:00.000Z' });
    const asksMain = agent('lead', { role: 'orchestrator', lastActivity: '2026-12-03T07:00:00.000Z' });
    const quiet = agent('w4', { lastActivity: '2026-12-03T11:00:00.000Z' });
    const rows = state([says, asks, asksMain, quiet], [chat('c1', 'lead', { number: 1, title: 'Main', lastActivityAt: '2026-12-03T07:00:00.000Z' })], { asks: ['w3'], questions: ['lead'] }).threads;
    expect(rows.slice(0, 2).map((r) => r.id).sort()).toEqual(['c1', 'w3']);
    expect(rows.find((r) => r.id === 'w3')!.needs).toEqual({ ask: true });
    expect(rows.find((r) => r.id === 'c1')!.needs).toEqual({ question: true });
    expect(rows.find((r) => r.id === 'w2')!.needs).toBeUndefined();
  });

  it('4. cleans, masks and cuts every title and name', () => {
    const named = agent('w5', { name: `Ship${RLO}per ${'x'.repeat(100)}` });
    const auto = chat('c5', null, { title: `deploy with ${KEY.slice(0, 24)}${ZW}${KEY.slice(24)}`, titleSource: 'auto' });
    const rows = state([named], [auto]).threads;
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{feff}]/u);
    expect(text).not.toContain('IjKlMnOp');
    expect(text).not.toContain('QrStUvWx');
    expect(Array.from(rows.find((r) => r.id === 'w5')!.name).length).toBeLessThanOrEqual(64);
  });

  it('5. sends only the fields the phone shows', () => {
    const rows = state([agent('w6'), agent('lead', { role: 'orchestrator' })], [chat('c1', 'lead', { number: 1, title: 'Main' })]).threads;
    expect(Object.keys(rows.find((r) => r.id === 'w6')!).sort()).toEqual(
      ['id', 'kind', 'lastActivity', 'model', 'name', 'project', 'projectKey', 'provider', 'role', 'status', 'thread'].sort());
    expect(Object.keys(rows.find((r) => r.id === 'c1')!).sort()).toEqual(
      ['agent', 'id', 'kind', 'lastActivity', 'model', 'name', 'number', 'pinned', 'project', 'projectKey', 'provider', 'settled', 'snoozed', 'status', 'thread'].sort());
    const text = JSON.stringify(rows);
    for (const secret of ['/opt/cli', '.worktrees', 'do the thing', 'secret-skill', 'sess-1', PROJECT]) expect(text).not.toContain(secret);
  });

  it('6. keeps pinned, snoozed until a time to come, and settled', () => {
    const rows = state([], [
      chat('c6', null, { pinned: true }),
      chat('c7', null, { snoozedUntil: '2026-12-03T13:00:00.000Z' }),
      chat('c8', null, { snoozedUntil: '2026-12-03T11:00:00.000Z' }),
      chat('c9', null, { settledAt: '2026-12-02T10:00:00.000Z' }),
    ]).threads;
    const flags = (id: string) => { const r = rows.find((x) => x.id === id)!; return [r.pinned, r.snoozed, r.settled]; };
    expect([flags('c6'), flags('c7'), flags('c8'), flags('c9')]).toEqual([[true, false, false], [false, true, false], [false, false, false], [false, false, true]]);
  });

  it('7. lists the rest newest first, by last activity', () => {
    const rows = state(
      [agent('a1', { lastActivity: '2026-12-03T08:00:00.000Z' }), agent('a2', { lastActivity: '2026-12-03T11:00:00.000Z' })],
      [chat('c10', null, { lastActivityAt: '2026-12-03T10:00:00.000Z' })],
    ).threads;
    expect(rows.map((r) => r.id)).toEqual(['a2', 'c10', 'a1']);
  });

  it("12. gives each row its project's key: one per project, the same on each of its rows, never its path", () => {
    const other = '/projects/tars web: v2';
    const rows = state(
      [agent('w1'), agent('w2', { projectPath: other }), agent('lead', { role: 'orchestrator' })],
      [chat('c1', 'lead', { number: 1, title: 'Main' }), chat('c2', null)],
    ).threads;
    const keyOf = (id: string) => (rows.find((r) => r.id === id) as { projectKey?: unknown }).projectKey;
    expect(new Set([keyOf('w1'), keyOf('c1'), keyOf('c2')]).size).toBe(1);
    expect(keyOf('w2')).not.toBe(keyOf('w1'));
    for (const r of rows) expect((r as { projectKey?: unknown }).projectKey, r.id).toMatch(/^[0-9a-f]{16}$/);
    const text = JSON.stringify(rows);
    expect(text).not.toContain(PROJECT);
    expect(text).not.toContain(other);
  });
});

function item(n: number, kind: NumberedItem['kind'], text: string, more: Partial<NumberedItem> = {}): NumberedItem {
  return { id: `i${n}`, sessionId: 'sess-secret', at: `2026-12-03T10:00:${String(n % 60).padStart(2, '0')}.000Z`, kind, text, n, ...more };
}

describe('a thread a phone reads', () => {
  it('8. masks and cleans every text line by line, and cuts a long one saying so', () => {
    const items = [
      item(0, 'user', `run it with ${KEY}`),
      item(1, 'text', `first${ZW} line\r\nsecond${RLO} line`),
      item(2, 'text', 'y'.repeat(9_000)),
    ];
    const page = historyForPhone(items, {});
    const text = JSON.stringify(page);
    expect(text).not.toContain('AbCdEfGh');
    expect(page.items[1].text).toBe('first line\nsecond line');
    expect(page.items[2]).toMatchObject({ cut: true });
    expect(Array.from(page.items[2].text).length).toBe(8_000);
    expect(page.items[0].cut).toBeUndefined();
  });

  it('9. cleans an item\'s sender', () => {
    const page = historyForPhone([item(0, 'message', 'hello', { from: `Lead${RLO}er` })], {});
    expect(page.items[0].from).toBe('Leader');
  });

  it('10. pages by before and limit, 100 by default and 200 at most, oldest first, with the thread\'s total', () => {
    const items = Array.from({ length: 450 }, (_, n) => item(n, 'text', `line ${n}`));
    const first = historyForPhone(items, {});
    expect([first.total, first.items.length, first.items[0].n, first.items.at(-1)!.n]).toEqual([450, 100, 350, 449]);
    const older = historyForPhone(items, { before: '350', limit: '50' });
    expect([older.items.length, older.items[0].n, older.items.at(-1)!.n]).toEqual([50, 300, 349]);
    expect(historyForPhone(items, { limit: '5000' }).items).toHaveLength(200);
    for (const bad of ['-1', '1.5', 'abc', '', '0x10', '1e3']) {
      expect(historyForPhone(items, { limit: bad }).items, bad).toHaveLength(100);
      expect(historyForPhone(items, { before: bad }).items.at(-1)!.n, bad).toBe(449);
    }
  });

  it('11. sends an item\'s number, id, kind, time, text and sender, and nothing else', () => {
    const page = historyForPhone([item(0, 'message', 'hi', { from: 'Lead' }), item(1, 'divider', 'session')], {});
    expect(Object.keys(page.items[0]).sort()).toEqual(['at', 'from', 'id', 'kind', 'n', 'text']);
    expect(JSON.stringify(page)).not.toContain('sess-secret');
  });
});
