import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A send refused for a full chat limit, as the real sendToChat answers it (services/chat-runners.ts, freeSlot): its
 * `reason`, which the window shows, names the chats working; its `channel`, which Slack and Discord say in a channel
 * everyone in it reads, names none, since a chat's title is the user's own words (the Audit's C1 on #738).
 *
 * (Added by QA after the code, at #738's gate: a mutant that built `channel` with the working chats' titles, at the
 * one line that builds it, passed every test. The bots' tests hand them a refusal of their own, and chat-slots' 9b
 * reads the sentence alone.)
 *
 * How it can fail:
 * C1. `channel` built with the working chats' titles: a chat's title said in a channel.
 * C2. `channel` missing or empty: the bot says its fixed sentence, and the limit goes unsaid.
 * C3. `reason` without the titles: the window no longer says which chats work.
 */

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
/** The working chat's terminal, in which its CLI runs. */
const live = vi.hoisted(() => ({ terminal: { pid: 0 } as object }));

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn); } },
}));
// A CLI runs in the working chat's terminal; any other terminal is read as it is.
vi.mock('../../../electron/core/agent-pty', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../electron/core/agent-pty')>();
  return { ...real, cliRunningIn: (t: unknown, platform?: NodeJS.Platform) => t === live.terminal || real.cliRunningIn(t as never, platform) };
});
// No process table: the working chat is refused a sleep before one is read (it is in its turn).
vi.mock('../../../electron/services/stall-watch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/stall-watch')>()),
  readProcesses: async () => [],
}));

import { agents } from '../../../electron/core/agent-manager';
import { registerAgentLauncher } from '../../../electron/core/agent-launch';
import { setFreeSpaceReader } from '../../../electron/core/disk-space';
import { ptyProcesses } from '../../../electron/core/pty-manager';
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';
import { sendToChat } from '../../../electron/services/chat-runners';
import type { AgentStatus } from '../../../electron/types';

afterEach(() => {
  vi.unstubAllEnvs();
  setFreeSpaceReader(undefined);
  ptyProcesses.delete('pty-working');
});

describe('a send refused for a full chat limit', () => {
  it("C1 to C3: names the working chat to the window, and no chat to a channel", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-limit-channel-'));
    const project = path.join(dir, 'project');
    fs.mkdirSync(project);
    agents.clear();
    const put = (id: string, fields: Partial<AgentStatus>) => agents.set(id, {
      id, name: id, status: 'idle', provider: 'claude', projectPath: project, skills: [], output: [],
      lastActivity: '2026-10-29T08:00:00.000Z', ...fields,
    } as AgentStatus);
    put('lead', { role: 'orchestrator' });
    const store = registerChatHandlers({ agents, file: path.join(dir, 'chats.json') });
    const create = async (title: string) => (await handlers.get('chat:create')!({}, { projectPath: project, title })) as { id: string };
    const title = 'Payroll of the Lisbon offsite';
    const working = await create(title);
    const other = await create('Release notes');
    // The working chat's runner: in its turn (not at rest, so no sleep frees its slot), its CLI in its terminal.
    ptyProcesses.set('pty-working', live.terminal as never);
    put('runner-working', { role: 'worker', kind: 'chat', chatId: working.id, teamOrchestratorId: 'lead', status: 'running', ptyId: 'pty-working' });
    expect(store.setRunner(working.id, 'runner-working')).toMatchObject({ runnerId: 'runner-working' });
    const launched: string[] = [];
    registerAgentLauncher(async (id) => { launched.push(id); return { success: true }; });
    // The limit at its floor, one chat working at once: 5 GB, the figure a test build reads. The disk is not full.
    vi.stubEnv('DOROTHY_E2E', '1');
    vi.stubEnv('TARS_CHAT_RAM_GB', '5');
    setFreeSpaceReader(() => 100 * 1024 ** 3);

    const answer = await sendToChat(other.id, 'Draft the release notes', { sender: { kind: 'channel', channel: 'Slack' } });

    expect(answer).toMatchObject({ error: 'chat_limit', limit: 1 });
    const refused = answer as { reason: string; channel?: string; working?: Array<{ chatId: string }> };
    expect(refused.working?.map((w) => w.chatId), 'the chat that works').toEqual([working.id]);
    expect(refused.reason, 'C3: the window is told which chat works').toContain(title);
    expect(refused.channel?.trim(), 'C2: a channel is told the limit').toBeTruthy();
    expect(refused.channel, "C1: a channel is never told a chat's title").not.toContain(title);
    expect(launched, 'nothing launched').toEqual([]);
  });
});
