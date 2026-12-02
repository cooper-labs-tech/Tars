import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * When something the Slack or Discord bot was asked fails, the channel is told it failed in a fixed sentence, and the
 * reason goes to Tars's log (the Audit's I-1 on #734). A channel is read by everyone in it; an error's words can name
 * the home folder, quote a token, or carry the boot's refusal, which names a folder.
 *
 * How the replies can fail, written before the fix:
 * 1. a start that fails (Slack `start`, Discord `start`) says its error's words in the channel;
 * 2. a message to the Super Agent that fails says its error's words in the channel, on either bot;
 * 3. Discord's `usage` says its error's words (Slack's already says a fixed sentence);
 * 4. the reason is lost: no longer in Tars's log;
 * 5. the person who asked is not told it failed, or not where to look;
 * 6. the opposite: a refusal Tars writes for the channel (a chat's runner refused its slot, "2 chats are already
 *    working", the Audit's L2 on #379) is no longer said, and the person who asked does not know to wait.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
}));
vi.mock('../../../electron/core/window-manager', () => ({ getMainWindow: () => null }));
vi.mock('@slack/bolt', () => ({ App: class {}, LogLevel: { INFO: 'info' } }));
vi.mock('discord.js', () => {
  class Client { on() { return this; } once() { return this; } login() { return Promise.resolve(''); } destroy() { return Promise.resolve(); } }
  return { Client, Events: { ClientReady: 'ready', Error: 'error', MessageCreate: 'messageCreate' }, GatewayIntentBits: {}, Partials: {}, ChannelType: {} };
});

// What failing looks like: an error whose words a channel must not see.
const leak = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('../../../electron/services/bot-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/bot-core')>()),
  startWithTask: () => Promise.reject(leak.error),
}));
vi.mock('../../../electron/services/chat-senders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/chat-senders')>()),
  deliverFromChannel: () => Promise.reject(leak.error),
}));
vi.mock('../../../electron/services/claude-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/claude-service')>()),
  getClaudeStats: () => Promise.reject(leak.error),
}));

import { agents } from '../../../electron/core/agent-manager';
import { RefusedStart } from '../../../electron/services/bot-core';
import { handleSlackCommand } from '../../../electron/services/slack-bot';
import { handleDiscordCommand } from '../../../electron/services/discord-bot';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const token = `ghp_${'a1B2c3D4'.repeat(5)}`;
const words = [os.homedir(), token, 'Tars did not finish starting', 'EACCES'];
const settings = {} as AppSettings;

function agent(fields: Partial<AgentStatus>): AgentStatus {
  return { status: 'idle', skills: [], projectPath: path.join(os.homedir(), 'projects', 'harbor'), createdAt: '2026-12-02T08:00:00.000Z', lastActivity: '2026-12-02T08:00:00.000Z', ...fields } as AgentStatus;
}

async function reply(ask: (say: (msg: string) => Promise<unknown>) => Promise<void>): Promise<{ said: string[]; logged: unknown[][] }> {
  const said: string[] = [];
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await ask(async (msg: string) => { said.push(msg); });
  return { said, logged: error.mock.calls };
}

function expectToldWithoutWords(result: { said: string[]; logged: unknown[][] }, mark: string): void {
  expect(result.said).toHaveLength(1);
  const [said] = result.said;
  expect(said.startsWith(mark), said).toBe(true);
  expect(said).toMatch(/Tars's log/);
  for (const word of words) expect(said, word).not.toContain(word);
  expect(result.logged.some(args => args.includes(leak.error)), 'the reason is not in the log').toBe(true);
}

beforeEach(() => {
  vi.restoreAllMocks();
  agents.clear();
  agents.set('w1', agent({ id: 'w1', name: 'Builder', role: 'worker' }));
  agents.set('o1', agent({ id: 'o1', name: 'Lead', role: 'orchestrator' }));
  leak.error = new Error(`Tars did not finish starting: starting the API server failed (EACCES: permission denied, open '${path.join(os.homedir(), '.tars-private', 'api-token')}', token ${token})`);
});

describe('Slack', () => {
  it('1, 4, 5: a start that fails', async () => {
    expectToldWithoutWords(await reply(say => handleSlackCommand('start builder ship it', 'C1', say, settings)), ':x:');
  });

  it('2, 4, 5: a message to the Super Agent that fails', async () => {
    expectToldWithoutWords(await reply(say => handleSlackCommand('how is the release going?', 'C1', say, settings)), ':x:');
  });
});

describe('Discord', () => {
  it('1, 4, 5: a start that fails', async () => {
    expectToldWithoutWords(await reply(say => handleDiscordCommand('start builder ship it', 'C1', say, settings)), '❌');
  });

  it('2, 4, 5: a message to the Super Agent that fails', async () => {
    expectToldWithoutWords(await reply(say => handleDiscordCommand('how is the release going?', 'C1', say, settings)), '❌');
  });

  it('3, 4, 5: the usage, when it cannot be read', async () => {
    expectToldWithoutWords(await reply(say => handleDiscordCommand('usage', 'C1', say, settings)), '❌');
  });
});

describe('a refusal written for the channel', () => {
  const refusal = '2 chats are already working, the most this Mac runs at once.';

  it('6: is said on Slack, as it is written', async () => {
    leak.error = new RefusedStart(refusal);
    const { said } = await reply(say => handleSlackCommand('start builder ship it', 'C1', say, settings));
    expect(said).toEqual([`:x: ${refusal}`]);
  });

  it('6: is said on Discord, as it is written', async () => {
    leak.error = new RefusedStart(refusal);
    const { said } = await reply(say => handleDiscordCommand('start builder ship it', 'C1', say, settings));
    expect(said).toEqual([`❌ ${refusal}`]);
  });
});
