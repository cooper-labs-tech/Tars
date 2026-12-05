/**
 * The window's side of a permission question the state mod asked Tars
 * (services/permission-asks.ts): agent:answerPermission answers it, and the
 * window's Stop and Delete, the API's stop and DELETE, and the quit each end a
 * question still held.
 *
 * How it fails, written before the code (2026-10-05):
 * 1. The window has no way to answer: no IPC, or one that is not in the
 *    preload, or whose type the renderer does not have.
 * 2. The answer reaches the mod without saying who gave it, or as "you",
 *    which the model reads as itself: the window is the user.
 * 3. A stop or a delete leaves the question held: the mod's request open on a
 *    CLI that is being ended, and a later answer taken for a gone session.
 * 4. The quit leaves the questions held: a request open while the app exits.
 *
 * And for an answer to land only on the question it was given for, written before the code (2026-12-04). The
 * window names the question by its own `askedAt` (AgentStatus.permissionAsk), which it already holds:
 * 5. An answer naming a question Tars no longer holds is taken for the question held now, the agent's next one: it
 *    must be refused, saying why, and the question held now stays held, the agent still waiting on it.
 * 6. An answer naming a question that ended, with no question held since, is not told apart from one with nothing to
 *    answer: it must say why too.
 * 7. An answer naming the question held does not land.
 * 8. Two questions asked within the same millisecond share an askedAt, so an answer naming the first lands on the
 *    second.
 * 9. Something that is not a question's askedAt (a number, null, an empty string) is taken as naming none.
 * 10. The channel drops what the answer names: the preload does not pass it on, or the renderer's type has no place
 *     for it or for why it was refused.
 * 11. (Superseded by 13 once every answer in the window names its question.) An answer naming no question no longer
 *     lands on the question held, before the window's answers name theirs.
 * 12. An answer is checked against another agent's question: one naming a teammate's question lands on this agent's,
 *     or one naming this agent's own is refused while a teammate's is held too.
 * And once the window's answers all name their question, written before the code (2026-12-04):
 * 13. An answer naming no question is taken for the question held: it must be refused, saying why, and the question
 *     held stays held. The preload and the type still let a caller leave it out.
 * 14. A refused answer leaves no line in permissions.log, which records every decision with who decided, so an allow
 *     that changed nothing cannot be told later; or its line holds what it said (a deny's reason) or what was asked.
 *     Nor is a line written for an agent Tars does not know.
 * 15. An answer that names the question held but that the question does not take (an allow of a call not shown whole,
 *     a decision none of allow, deny and ask) is written nowhere, though permissions.log holds every answer not taken;
 *     or it is, without why; or its return changes for the window.
 *
 * The handlers are the real ones; the question is held as the route holds it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const { tmpHome } = vi.hoisted(() => ({
  tmpHome: `${process.env.TMPDIR?.replace(/\/$/, '') || '/tmp'}/tars-permission-ipc-${process.pid}-${Date.now()}`,
}));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn() } }));
vi.mock('electron', () => ({
  app: { getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '1.9.3', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { agents } from '../../../electron/core/agent-manager';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import {
  dropPermissionAsks, endPermissionAsks, holdPermissionAsk, PERMISSION_LOG, resetPermissionAsks, type PermissionAnswer, type PermissionPending,
} from '../../../electron/services/permission-asks';
import type { AgentStatus, AppSettings } from '../../../electron/types';

fs.mkdirSync(tmpHome, { recursive: true });

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = { agents, ptyProcesses, saveAgents: vi.fn(), getAppSettings: () => ({} as AppSettings) };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}
registerIpcHandlers(deps());

const ROOT = path.join(__dirname, '../../..');

function held(): { agent: AgentStatus; answer: Promise<PermissionAnswer | PermissionPending> } {
  const agent = {
    id: 'a1', name: 'Backend', status: 'running', projectPath: tmpHome, skills: [], output: [],
    currentSessionId: '11111111-1111-4111-8111-111111111111', lastActivity: new Date().toISOString(),
  } as unknown as AgentStatus;
  agents.set('a1', agent);
  const answer = holdPermissionAsk(agent, { tool: 'Bash', toolUseId: 'toolu_1', fields: { command: 'rm -rf build' }, waitingOn: { kind: 'permission', text: 'rm -rf build' } }, () => undefined);
  return { agent, answer };
}

/** Whether it has settled once what is already due has run. */
async function settled<T>(p: Promise<T>): Promise<boolean> {
  let done = false;
  void p.then(() => { done = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  return done;
}

beforeEach(() => {
  agents.clear();
  resetPermissionAsks();
});

describe("the window's answer", () => {
  it('1, 2. agent:answerPermission allows the held call, as the user', async () => {
    const { agent, answer } = held();
    expect(await handlers.get('agent:answerPermission')!({}, 'a1', 'allow', undefined, agent.permissionAsk!.askedAt)).toEqual({ success: true });
    expect(await answer).toMatchObject({ decision: 'allow', reason: 'the user allowed it in Tars' });
    expect(agent.status).toBe('running');
  });

  it('2. a deny carries the reason the window gave', async () => {
    const { agent, answer } = held();
    await handlers.get('agent:answerPermission')!({}, 'a1', 'deny', 'not on main', agent.permissionAsk!.askedAt);
    expect(await answer).toMatchObject({ decision: 'deny', reason: 'the user refused it in Tars: not on main' });
  });

  it('1. says when there was nothing to answer', async () => {
    expect(await handlers.get('agent:answerPermission')!({}, 'a1', 'allow', undefined, '2026-12-04T10:00:00.000Z'))
      .toEqual({ success: false, error: 'the question it answers has ended' });
  });

  it('1, 10, 13. is in the preload and typed for the renderer, the question it answers required, and why it was refused', () => {
    const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.ts'), 'utf8');
    const types = fs.readFileSync(path.join(ROOT, 'src/types/electron.d.ts'), 'utf8');
    // Required as an argument, so no caller leaves it out; a caller whose question is gone passes undefined, refused.
    expect(preload).toMatch(/answerPermission: \(id: string, decision: 'allow' \| 'deny' \| 'ask', reason: string \| undefined, askedAt: string \| undefined\) =>\s*ipcRenderer\.invoke\('agent:answerPermission', id, decision, reason, askedAt\)/);
    expect(types).toContain("answerPermission: (id: string, decision: 'allow' | 'deny' | 'ask', reason: string | undefined, askedAt: string | undefined) => Promise<{ success: boolean; error?: string }>;");
  });
});

describe('an answer lands only on the question it was given for', () => {
  const answer = (...args: unknown[]) => handlers.get('agent:answerPermission')!({}, 'a1', ...args);
  /** The agent asks again, about another call: the question held is now that one. */
  const next = (agent: AgentStatus) => holdPermissionAsk(agent, { tool: 'Bash', toolUseId: 'toolu_2', fields: { command: 'git push --force' }, waitingOn: { kind: 'permission', text: 'git push --force' } }, () => undefined);
  const ended = { success: false, error: 'the question it answers has ended' };
  const namesNone = { success: false, error: 'it names no question' };
  const log = () => (fs.existsSync(PERMISSION_LOG) ? fs.readFileSync(PERMISSION_LOG, 'utf8') : '');

  // The questions left held end, their waits with them.
  afterEach(() => { endPermissionAsks(); vi.useRealTimers(); });

  it('5. naming a question that ended is refused, saying why, and the next question stays held', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { agent, answer: first } = held();
    const shown = agent.permissionAsk!.askedAt;
    vi.setSystemTime(Date.now() + 1_000);
    const second = next(agent);
    expect(await first).toEqual({ decision: 'ask' });
    expect(agent.permissionAsk!.askedAt).not.toBe(shown);

    expect(await answer('allow', undefined, shown)).toEqual(ended);
    expect(await answer('deny', 'no', shown)).toEqual(ended);
    expect(agent).toMatchObject({ status: 'waiting', waitingReason: 'permission', permissionAsk: { subject: 'git push --force' } });
    expect(await settled(second)).toBe(false);
  });

  it('6. naming a question that ended, with none held since, says why', async () => {
    const { agent, answer: first } = held();
    const shown = agent.permissionAsk!.askedAt;
    dropPermissionAsks('a1');
    expect(await first).toEqual({ decision: 'ask' });
    expect(await answer('allow', undefined, shown)).toEqual(ended);
  });

  it('7. naming the question held lands on it: an allow, a deny with its reason, a hand back', async () => {
    for (const [decision, reason, decided] of [
      ['allow', undefined, { decision: 'allow', reason: 'the user allowed it in Tars' }],
      ['deny', 'not on main', { decision: 'deny', reason: 'the user refused it in Tars: not on main' }],
      ['ask', undefined, { decision: 'ask' }],
    ] as const) {
      const { agent, answer: pending } = held();
      expect(await answer(decision, reason, agent.permissionAsk!.askedAt), decision).toEqual({ success: true });
      expect(await pending, decision).toMatchObject(decided);
    }
  });

  it('5, 7. the question asked after one that ended is answered by its own askedAt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { agent } = held();
    const shown = agent.permissionAsk!.askedAt;
    vi.setSystemTime(Date.now() + 1_000);
    const second = next(agent);
    expect(await answer('allow', undefined, shown)).toEqual(ended);
    expect(await answer('allow', undefined, agent.permissionAsk!.askedAt)).toEqual({ success: true });
    expect(await second).toMatchObject({ decision: 'allow' });
  });

  it('8. two questions asked within the same millisecond are told apart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));
    const { agent } = held();
    const shown = agent.permissionAsk!.askedAt;
    const second = next(agent);
    expect(agent.permissionAsk!.askedAt).not.toBe(shown);
    expect(await answer('allow', undefined, shown)).toEqual(ended);
    expect(await settled(second)).toBe(false);
    expect(agent.status).toBe('waiting');
  });

  it('9. what is not a question\'s askedAt names none held, and is refused', async () => {
    const { agent, answer: pending } = held();
    for (const askedAt of [null, 0, Date.parse(agent.permissionAsk!.askedAt), { askedAt: agent.permissionAsk!.askedAt }]) {
      expect(await answer('allow', undefined, askedAt), String(askedAt)).toEqual(namesNone);
    }
    expect(await answer('allow', undefined, '')).toEqual(ended);
    expect(await settled(pending)).toBe(false);
    expect(agent.status).toBe('waiting');
  });

  it("12. each agent's answer is checked against its own question, a teammate's held too", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { agent: first, answer: forFirst } = held();
    vi.setSystemTime(Date.now() + 1_000);
    const second = { ...first, id: 'a2', name: 'Frontend', status: 'running', permissionAsk: undefined } as AgentStatus;
    agents.set('a2', second);
    const forSecond = holdPermissionAsk(second, { tool: 'Bash', toolUseId: 'toolu_9', fields: { command: 'npm publish' }, waitingOn: { kind: 'permission', text: 'npm publish' } }, () => undefined);
    const toA2 = (...args: unknown[]) => handlers.get('agent:answerPermission')!({}, 'a2', ...args);

    expect(await toA2('allow', undefined, first.permissionAsk!.askedAt)).toEqual(ended);
    expect(await settled(forSecond)).toBe(false);
    // This agent's own question, answered while the teammate's is held too.
    expect(await answer('deny', undefined, first.permissionAsk!.askedAt)).toEqual({ success: true });
    expect(await forFirst).toMatchObject({ decision: 'deny' });
    expect(await settled(forSecond)).toBe(false);
    expect(await toA2('allow', undefined, second.permissionAsk!.askedAt)).toEqual({ success: true });
    expect(await forSecond).toMatchObject({ decision: 'allow' });
  });

  it('13. naming none is refused, saying why, and the question held stays held', async () => {
    const { agent, answer: pending } = held();
    expect(await answer('allow')).toEqual(namesNone);
    expect(await answer('deny', 'no')).toEqual(namesNone);
    expect(await settled(pending)).toBe(false);
    expect(agent).toMatchObject({ status: 'waiting', waitingReason: 'permission', permissionAsk: { subject: 'rm -rf build' } });
  });

  it('14. a refused answer is written to permissions.log with why, never what it said nor what was asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { agent } = held();
    const shown = agent.permissionAsk!.askedAt;
    vi.setSystemTime(Date.now() + 1_000);
    void next(agent);
    const before = log().length;

    await answer('deny', 'REASON-TYPED-IN-THE-WINDOW', shown);
    await answer('allow');
    await answer('yes', undefined, shown);
    await handlers.get('agent:answerPermission')!({}, 'nobody', 'allow', undefined, shown);

    const added = log().slice(before).split('\n').filter(Boolean);
    expect(added).toHaveLength(3);
    expect(added[0]).toMatch(/ \[permission\] Backend \(a1\) the user's deny not taken by Tars: the question it answers has ended$/);
    expect(added[1]).toMatch(/ \[permission\] Backend \(a1\) the user's allow not taken by Tars: it names no question$/);
    expect(added[2]).toMatch(/ \[permission\] Backend \(a1\) the user's answer not taken by Tars: the question it answers has ended$/);
    for (const line of added) {
      for (const content of ['REASON-TYPED', 'rm -rf', 'git push', shown]) expect(line, content).not.toContain(content);
    }
  });

  it('15. an answer its question does not take is written down with why, and the window reads the same', async () => {
    const { agent } = held();
    dropPermissionAsks('a1');
    // A file tool, asked by its path alone: the window may refuse it, never allow it.
    const pending = holdPermissionAsk(agent, { tool: 'Write', toolUseId: 'toolu_w', fields: { file_path: '/p/notes.md' }, waitingOn: { kind: 'permission', text: 'Write /p/notes.md' }, withheld: true }, () => undefined);
    const askedAt = agent.permissionAsk!.askedAt;
    const before = log().length;

    expect(await answer('allow', undefined, askedAt)).toEqual({ success: false });
    expect(await answer('yes', 'REASON-TYPED-IN-THE-WINDOW', askedAt)).toEqual({ success: false });
    expect(await settled(pending)).toBe(false);
    expect(await answer('deny', undefined, askedAt)).toEqual({ success: true });
    expect(await pending).toMatchObject({ decision: 'deny' });

    const added = log().slice(before).split('\n').filter(Boolean);
    expect(added).toHaveLength(3);
    expect(added[0]).toMatch(/ \[permission\] Backend \(a1\) the user's allow not taken by Tars: what it asks was not shown whole, so the window may refuse it but not allow it$/);
    expect(added[1]).toMatch(/ \[permission\] Backend \(a1\) the user's answer not taken by Tars: it is not allow, deny or ask$/);
    expect(added[2]).toMatch(/ \[permission\] Backend \(a1\) Write deny by the user: Write \/p\/notes\.md$/);
    for (const line of added.slice(0, 2)) expect(line).not.toContain('REASON-TYPED');
  });
});

describe('the status event the window reads', () => {
  // The question's own event carries permissionAsk (and waitingReason): the
  // type the renderer reads it with must say so, preload and type together
  // (the Audit's recheck of #318, the type gap).
  it('declares permissionAsk and waitingReason, in the preload and in the renderer\'s type', () => {
    const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.ts'), 'utf8');
    const types = fs.readFileSync(path.join(ROOT, 'src/types/electron.d.ts'), 'utf8');
    const onStatus = (text: string) => text.slice(text.indexOf('onStatus'), text.indexOf('=>', text.indexOf('onStatus')));
    for (const text of [preload, types]) {
      expect(onStatus(text)).toMatch(/waitingReason\?: string/);
      expect(onStatus(text)).toMatch(/permissionAsk\?: AgentStatus\['permissionAsk'\] \| null/);
    }
  });
});

describe('a question still held', () => {
  it("3. ends with the window's Stop", async () => {
    const { answer } = held();
    await handlers.get('agent:stop')!({}, 'a1');
    expect(await answer).toEqual({ decision: 'ask' });
  });

  it("3. ends with the window's Delete", async () => {
    const { answer } = held();
    await handlers.get('agent:remove')!({}, 'a1');
    expect(await answer).toEqual({ decision: 'ask' });
  });

  it('3, 4. ends with the API\'s DELETE, and the quit has a step for every question', () => {
    const routes = fs.readFileSync(path.join(ROOT, 'electron/services/api-routes/agent-routes.ts'), 'utf8');
    const deleteRoute = routes.slice(routes.indexOf('// DELETE /api/agents/:id'));
    // Through the window's removal since 28/10 (the Audit's L4 on #523), which drops the agent's questions.
    expect(deleteRoute).toMatch(/removeAgent\(agent\.id\)/);
    const removal = fs.readFileSync(path.join(ROOT, 'electron/core/agent-remove.ts'), 'utf8');
    expect(removal).toMatch(/dropPermissionAsks\(id\)/);
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
    expect(main).toMatch(/\['endPermissionAsks', endPermissionAsks\]/);
  });
});
