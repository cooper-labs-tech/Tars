/**
 * A project's Main is made when the project gets its orchestrator, at the moment it is named, not only at the launch
 * and on the window's chat:list (the orchestrator's call of 2026-12-05, after #753's step 4c: a phone's message to a
 * project whose orchestrator came after the launch, with no window listing the chats since, found no inbox and was
 * told "not loaded yet"). Written before the code, on 2026-12-06.
 *
 * The ways it can fail:
 *  1. An orchestrator named after the launch, through the window's own path (agent:update, `updateAgent`), leaves its
 *     project with no Main until a window lists the chats, rather than Main made at once: chat 1, "Main", its runner
 *     the new orchestrator, the inbox.
 *  2. One made as an orchestrator after the launch (the window's agent:create and the API's create each call
 *     `orchestratorMoved` once the fleet holds it) likewise.
 *  3. A phone's message to that project is then refused as "not loaded yet" (503), rather than going into Main under
 *     the phone's line, recorded as the owner's words for Main.
 *  4. Main is made again for a project whose Main the owner deleted (another chat made the inbox first), rather than
 *     staying deleted.
 *  5. A project that has its Main gets a second one when its orchestrator role moves to another agent, rather than
 *     Main following the new orchestrator.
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

import { agents } from '../../../electron/core/agent-manager';
import { registerAgentLauncher, type AgentLaunchOptions } from '../../../electron/core/agent-launch';
import { orchestratorMoved } from '../../../electron/core/chat-identity';
import { updateAgent } from '../../../electron/core/agent-update';
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';
import { ownerWords } from '../../../electron/services/owner-words';
import { sendMessage } from '../../../electron/services/mobile/phone-acts';
import { projectKeyOf } from '../../../electron/services/mobile/phone-state';
import type { AgentStatus } from '../../../electron/types';

const LINE = 'Message from the user via phone: ';

// One store for the file, as in the app: chat-runners keeps the first store it is given (startChatRunners runs once),
// so each test takes a project of its own. Made here, before any test names an orchestrator: Tars's launch.
const store = registerChatHandlers({ agents, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'main-when-named-')), 'chats.json') });

let project = '';
const launched: Array<{ id: string; prompt: string; options?: AgentLaunchOptions }> = [];

function put(id: string, fields: Partial<AgentStatus> = {}): void {
  agents.set(id, {
    id, name: id, status: 'stopped', provider: 'claude', projectPath: project, skills: [], output: [], role: 'worker',
    lastActivity: '2026-12-06T08:00:00.000Z', ...fields,
  } as AgentStatus);
}

const chatsOf = () => store.list().chats.filter((c) => c.projectPath === project);
const mains = () => chatsOf().filter((c) => c.number === 1);

beforeEach(() => {
  project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'main-when-named-')), 'tars');
  fs.mkdirSync(project);
  agents.clear();
  launched.length = 0;
  registerAgentLauncher(async (id, prompt, options) => {
    launched.push({ id, prompt, options });
    return { success: true };
  });
});

describe("a project's Main, when its orchestrator is named", () => {
  it('1. is made at once when the window names an orchestrator after the launch, with no chat listed since', async () => {
    put('helper');
    expect(chatsOf()).toEqual([]);
    expect(await updateAgent({ id: 'helper', role: 'orchestrator' })).toMatchObject({ success: true });
    expect(mains()).toEqual([expect.objectContaining({ number: 1, title: 'Main', runnerId: 'helper', inbox: true })]);
  });

  it('2. is made at once for an agent made as an orchestrator after the launch', () => {
    put('made', { role: 'orchestrator' });
    orchestratorMoved();
    expect(mains()).toEqual([expect.objectContaining({ number: 1, runnerId: 'made', inbox: true })]);
  });

  it("3. takes a phone's message to the project at once, under the phone's line, recorded for Main", async () => {
    put('helper');
    await updateAgent({ id: 'helper', role: 'orchestrator' });
    const r = await sendMessage({ project: projectKeyOf(project) }, { text: 'Ship it' });
    expect(r).toEqual({ status: 200, body: { state: 'started' } });
    expect(launched.map((l) => l.id)).toEqual(['helper']);
    expect(launched[0].prompt.startsWith(`${LINE}\n`)).toBe(true);
    const words = ownerWords.listFor({ id: 'helper', projectPath: project, orchestrator: true, projectOrchestrator: true })
      .filter((w) => w.via === 'phone');
    expect(words).toEqual([expect.objectContaining({ text: 'Ship it', chatId: mains()[0]?.id, about: 'a message to the project' })]);
  });

  it('4. stays deleted once the owner deleted it, when an orchestrator is named again', async () => {
    put('lead', { role: 'orchestrator' });
    await handlers.get('chat:list')!({});
    const main = mains()[0];
    expect(main).toBeDefined();
    const other = (await handlers.get('chat:create')!({}, { projectPath: project, title: 'Inbox' })) as { id: string };
    expect(store.setInbox(other.id)).toMatchObject({ id: other.id });
    expect(store.remove(main.id, () => [])).toEqual({ success: true });
    put('helper');
    expect(await updateAgent({ id: 'helper', role: 'orchestrator' })).toMatchObject({ success: true });
    expect(mains()).toEqual([]);
    expect(chatsOf().map((c) => c.id)).toEqual([other.id]);
  });

  it('5. follows the role when it moves to another agent of a project that has its Main, and is not made twice', async () => {
    put('lead', { role: 'orchestrator' });
    await handlers.get('chat:list')!({});
    const main = mains()[0];
    expect(main).toMatchObject({ runnerId: 'lead' });
    put('helper');
    expect(await updateAgent({ id: 'helper', role: 'orchestrator' })).toMatchObject({ success: true });
    expect(mains()).toEqual([expect.objectContaining({ id: main.id, runnerId: 'helper' })]);
  });
});
