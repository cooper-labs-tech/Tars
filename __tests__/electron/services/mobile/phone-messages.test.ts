/**
 * A paired phone's messages (electron/services/mobile/phone-acts.ts `sendMessage`; reports/mobile/PLAN.md § 3.1's write
 * rows and PR 4; the Audit's S1 and S9 on the plan). Written before the code, on 2026-12-04.
 *
 * The ways a message from a phone (`POST /api/mobile/v1/threads/:id/messages`, `POST /api/mobile/v1/projects/:key/messages`,
 * `{ text }`) can fail:
 *  1. (N6) A body is taken past what it may say: not an object, no text, text that is not text, nothing left once what
 *     does not show is removed, or past 4,096 characters (never cut: the owner's words go in whole or not at all),
 *     rather than 400 with nothing typed, nothing started and nothing recorded.
 *  2. (S1) The message goes in under any line but "Message from the user via phone: ", with characters that do not
 *     show, or without the phone's sender for a launch (its words would be retyped under Tars's line); or the owner's
 *     words are not recorded as the phone's, for the chat's project and the chat.
 *  3. (S9) A message to a chat whose runner is stopped or asleep starts another agent than its own, makes a new one, or
 *     starts it in a mode, on a model or a provider chosen for that launch rather than its own.
 *  4. (S9) A message to a chat with no runner yet makes one, rather than 409 with no agent made, nothing started and
 *     nothing recorded.
 *  5. A message to a thread Tars does not have, or to a project no agent of the fleet works in, is said as delivered,
 *     rather than 404; to a project with no orchestrator, rather than 409; something is started or recorded for it.
 *  6. A message to a project goes anywhere but its inbox chat: Main, unless the owner made another chat the inbox; or
 *     the owner's words do not say it was a message to the project.
 *  7. A message that could not go in (its runner failed to start) is said as delivered, or recorded as the owner's
 *     words, rather than 503 with the reason.
 * Written on 2026-12-05, before their code, for the Audit's S1 and N3 on 4c:
 *  8. (S1) A message to a chat whose agent waits on a permission or a question, as its hook reports, is typed into the
 *     dialog (its Enter would answer it), or refused as a failure (503), rather than as the agent's state: 409, the
 *     reason saying to answer it first, as the window is told, with nothing typed and nothing recorded.
 *  9. (N3) A message to a project whose chats remain but whose agents are all gone (its key still in the phone's state)
 *     is 404 "no project", rather than 409 saying it has no orchestrator.
 * Typed into a runner that runs, and queued behind what holds its field: e2e/mobile-act.spec.ts, on the real terminal.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn); } },
}));
/** The terminals whose CLI runs, as node-pty would name it: only those this file opens (case 8). */
const running = vi.hoisted(() => new Set<unknown>());
vi.mock('../../../../electron/core/agent-pty', async (original) => ({
  ...(await original<typeof import('../../../../electron/core/agent-pty')>()),
  cliRunningIn: (terminal: unknown) => running.has(terminal),
}));

import { agents } from '../../../../electron/core/agent-manager';
import { registerAgentLauncher, type AgentLaunchOptions } from '../../../../electron/core/agent-launch';
import { registerChatHandlers } from '../../../../electron/handlers/chat-handlers';
import { ownerWords } from '../../../../electron/services/owner-words';
import { sendMessage } from '../../../../electron/services/mobile/phone-acts';
import { projectKeyOf } from '../../../../electron/services/mobile/phone-state';
import { ptyProcesses } from '../../../../electron/core/pty-manager';
import type { AgentStatus } from '../../../../electron/types';

const ZW = String.fromCodePoint(0x200b);
const RLO = String.fromCodePoint(0x202e);
const LINE = 'Message from the user via phone: ';

let dir = '';
let project = '';
// One store for the file, as in the app: chat-runners keeps the first store it is given (startChatRunners runs once),
// so each test takes a project of its own rather than a store of its own.
const store = registerChatHandlers({ agents, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-chats-')), 'chats.json') });
const launched: Array<{ id: string; prompt: string; options?: AgentLaunchOptions }> = [];
let launchAnswer: { success: boolean; error?: string } = { success: true };

function put(id: string, fields: Partial<AgentStatus>): void {
  agents.set(id, {
    id, name: id, status: 'stopped', provider: 'claude', projectPath: project, skills: [], output: [],
    lastActivity: '2026-12-04T08:00:00.000Z', ...fields,
  } as AgentStatus);
}

const create = async (title: string) => (await handlers.get('chat:create')!({}, { projectPath: project, title })) as { id: string };
const main = () => store.list().chats.find((c) => c.projectPath === project && c.number === 1)!;
const phoneWords = (projectPath = project) =>
  ownerWords.listFor({ id: 'lead', projectPath, orchestrator: true, projectOrchestrator: true }).filter((w) => w.via === 'phone');

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-messages-'));
  project = path.join(dir, 'tars');
  fs.mkdirSync(project);
  agents.clear();
  launched.length = 0;
  launchAnswer = { success: true };
  put('lead', { role: 'orchestrator' });
  // The window lists the chats, which gives a project whose orchestrator is new its Main.
  await handlers.get('chat:list')!({});
  registerAgentLauncher(async (id, prompt, options) => {
    launched.push({ id, prompt, options });
    return launchAnswer;
  });
});

describe('a message from a phone', () => {
  it('1. refuses a body past what it may say: 400, nothing started, nothing recorded; at the cap, whole', async () => {
    const bad = [undefined, null, 'hi', [], {}, { text: 7 }, { text: '' }, { text: ` ${ZW} \n ` }, { text: 'x'.repeat(4_097) }];
    for (const body of bad) {
      expect((await sendMessage({ thread: main().id }, body)).status, JSON.stringify(body)?.slice(0, 30)).toBe(400);
    }
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
    expect((await sendMessage({ thread: main().id }, { text: 'y'.repeat(4_096) })).status).toBe(200);
    expect(launched[0].prompt).toContain('y'.repeat(4_096));
  });

  it("2. goes in under the phone's own line, cleaned, its lines kept, and is recorded as the phone's for the chat", async () => {
    const r = await sendMessage({ thread: main().id }, { text: `Ship${ZW} it${RLO}\nthen tag it` });
    expect(r).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched).toHaveLength(1);
    expect(launched[0].options?.sender).toEqual({ kind: 'user', via: 'phone' });
    expect(launched[0].prompt.startsWith(`${LINE}\n`)).toBe(true);
    expect(launched[0].prompt).toContain('Ship it\nthen tag it');
    expect(launched[0].prompt).not.toMatch(/[\u{200b}\u{202e}]/u);
    expect(phoneWords()).toEqual([expect.objectContaining({ text: 'Ship it\nthen tag it', via: 'phone', chatId: main().id, about: 'a message to a chat' })]);
  });

  it('3. starts the chat\'s own runner, stopped or asleep, in its own mode, never another agent nor a new one', async () => {
    // Main's runner is the project's orchestrator, stopped.
    expect(await sendMessage({ thread: main().id }, { text: 'Are you there?' })).toEqual({ status: 200, body: { state: 'started' } });
    // Another chat, whose runner sleeps.
    const chat = await create('Release');
    put('runner', { role: 'worker', kind: 'chat', chatId: chat.id, teamOrchestratorId: 'lead', status: 'asleep' });
    expect(store.setRunner(chat.id, 'runner')).toMatchObject({ runnerId: 'runner' });
    expect(await sendMessage({ thread: chat.id }, { text: 'Wake up' })).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['lead', 'runner']);
    for (const l of launched) {
      expect(l.options).toMatchObject({ message: true, sender: { kind: 'user', via: 'phone' } });
      expect(l.options?.permissionMode).toBeUndefined();
      expect(l.options?.model).toBeUndefined();
      expect(l.options?.provider).toBeUndefined();
    }
    expect([...agents.keys()].sort()).toEqual(['lead', 'runner']);
  });

  it('4. a chat with no runner yet gets none: 409, no agent made, nothing started, nothing recorded', async () => {
    const chat = await create('Fresh');
    const r = await sendMessage({ thread: chat.id }, { text: 'Hello' });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: expect.any(String) });
    expect(launched).toEqual([]);
    expect([...agents.keys()]).toEqual(['lead']);
    expect(store.get(chat.id)?.runnerId).toBeFalsy();
    expect(phoneWords()).toEqual([]);
  });

  it('5. a thread or a project Tars does not have is 404, a project with no orchestrator 409, and nothing goes', async () => {
    expect((await sendMessage({ thread: 'no-such-thread' }, { text: 'Hello' })).status).toBe(404);
    expect((await sendMessage({ project: projectKeyOf(path.join(dir, 'other')) }, { text: 'Hello' })).status).toBe(404);
    // A key that is only the start of a project's.
    expect((await sendMessage({ project: projectKeyOf(project).slice(0, 8) }, { text: 'Hello' })).status).toBe(404);
    const lone = path.join(dir, 'lone');
    fs.mkdirSync(lone);
    put('worker', { role: 'worker', projectPath: lone });
    expect((await sendMessage({ project: projectKeyOf(lone) }, { text: 'Hello' })).status).toBe(409);
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
    expect(phoneWords(lone)).toEqual([]);
  });

  it("6. a message to a project goes to its inbox: Main, or the chat the owner made the inbox", async () => {
    const key = projectKeyOf(project);
    expect(await sendMessage({ project: key }, { text: 'To the project' })).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['lead']);
    expect(launched[0].prompt.startsWith(`${LINE}\n`)).toBe(true);
    expect(phoneWords().map((w) => [w.text, w.about, w.chatId])).toEqual([['To the project', 'a message to the project', main().id]]);

    const chat = await create('Inbox');
    put('runner', { role: 'worker', kind: 'chat', chatId: chat.id, teamOrchestratorId: 'lead', status: 'asleep' });
    store.setRunner(chat.id, 'runner');
    expect(store.setInbox(chat.id)).toMatchObject({ id: chat.id });
    launched.length = 0;
    expect((await sendMessage({ project: key }, { text: 'To the inbox' })).status).toBe(200);
    expect(launched.map((l) => l.id)).toEqual(['runner']);
  });

  it('7. a message that could not go in is 503 with the reason, and is not recorded', async () => {
    launchAnswer = { success: false, error: 'The CLI could not start.' };
    const r = await sendMessage({ thread: main().id }, { text: 'Hello' });
    expect(r).toMatchObject({ status: 503, body: { error: expect.stringContaining('could not start') } });
    expect(phoneWords()).toEqual([]);
  });

  it('8. a chat whose agent waits on a permission refuses the message as its state: 409, answer it first, nothing typed', async () => {
    const written: string[] = [];
    const terminal = { write: (data: string) => { written.push(data); }, process: 'claude' };
    running.add(terminal);
    ptyProcesses.set('pty-lead', terminal as never);
    try {
      put('lead', { role: 'orchestrator', status: 'waiting', waitingReason: 'permission', ptyId: 'pty-lead' });
      const r = await sendMessage({ thread: main().id }, { text: 'Are you there?' });
      expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/answer/i) } });
      expect(written).toEqual([]);
      expect(launched).toEqual([]);
      expect(phoneWords()).toEqual([]);
    } finally {
      ptyProcesses.delete('pty-lead');
      running.delete(terminal);
    }
  });

  it("9. a project whose chats remain and whose agents are gone is 409 'no orchestrator', not 404", async () => {
    agents.delete('lead');
    const r = await sendMessage({ project: projectKeyOf(project) }, { text: 'Hello' });
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/orchestrator/) } });
    expect(launched).toEqual([]);
    expect(phoneWords()).toEqual([]);
  });
});
