import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A chat's runner launched by a message keeps that message's sender for the launch (the QA's F7 on #569; the Audit's
 * L2): the delivery check retypes the task under it, never as Tars, if the launch's turn does not start.
 *
 * How it can fail:
 * F7. sendToChat launches the runner without the sender: its task would be retyped under Tars's line.
 * M1. (the Audit's M1 on #713, 2026-12-10, before the fix) The message the runner is launched on is never in its
 *     inbox: it is the launch's prompt, never typed through writeProgrammaticInput, where the inbox records. It must be
 *     recorded under its sender's line, typed into the terminal the runner starts in, as the session's prompt.
 */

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
import { registerChatHandlers } from '../../../electron/handlers/chat-handlers';
import { sendToChat } from '../../../electron/services/chat-runners';
import { createAgentInbox, resetAgentInbox } from '../../../electron/services/agent-inbox';
import { senderLine } from '../../../electron/core/pty-manager';
import type { AgentStatus } from '../../../electron/types';

describe("a chat's runner launched by a message", () => {
  it("F7. is launched with that message's sender; M1. which is in its inbox, typed into its new terminal", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-launch-sender-'));
    const project = path.join(dir, 'project');
    fs.mkdirSync(project);
    agents.clear();
    const put = (id: string, fields: Partial<AgentStatus>) => agents.set(id, {
      id, name: id, status: 'idle', provider: 'claude', projectPath: project, skills: [], output: [],
      lastActivity: '2026-10-29T08:00:00.000Z', ...fields,
    } as AgentStatus);
    put('lead', { role: 'orchestrator' });
    const store = registerChatHandlers({ agents, file: path.join(dir, 'chats.json') });
    const chat = (await handlers.get('chat:create')!({}, { projectPath: project, title: 'Release' })) as { id: string };
    put('runner', { role: 'worker', kind: 'chat', chatId: chat.id, teamOrchestratorId: 'lead', status: 'stopped' });
    expect(store.setRunner(chat.id, 'runner')).toMatchObject({ runnerId: 'runner' });
    const launched: Array<{ id: string; options?: AgentLaunchOptions }> = [];
    // The launch opens the runner's terminal, as startAgentCli does.
    registerAgentLauncher(async (id, _prompt, options) => {
      launched.push({ id, options });
      agents.get(id)!.ptyId = 'pty-runner';
      return { success: true };
    });
    const inbox = createAgentInbox({ file: path.join(dir, 'agent-inbox.json'), writeDelayMs: 0 });
    resetAgentInbox(inbox);

    try {
      await sendToChat(chat.id, 'LAUNCH-SENDER rebase onto main', { sender: { kind: 'channel', channel: 'Slack' } });
    } finally {
      resetAgentInbox(undefined);
    }

    expect(launched.map((l) => l.id)).toEqual(['runner']);
    expect(launched[0].options?.sender).toEqual({ kind: 'channel', channel: 'Slack' });
    const slack = { kind: 'channel' as const, channel: 'Slack' };
    expect(inbox.list('runner')).toEqual([expect.objectContaining({
      sender: slack, header: senderLine(slack), text: 'LAUNCH-SENDER rebase onto main', state: 'typed', typedIntoTerminal: 'pty-runner', launch: true,
    })]);
  });
});
