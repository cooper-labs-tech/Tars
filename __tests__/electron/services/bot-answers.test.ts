import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'os';

/**
 * What Slack and Discord read when a bot command fails (electron/services/slack-bot.ts, discord-bot.ts), and what
 * send_discord answers the agent when Discord cannot be written to. A channel is read by everyone in it.
 *
 * How this can fail, written before the code:
 * 1. a start that fails says the error's own text in the channel: a spawn's command line, a path under the home, an
 *    errno, prefixed "Error:";
 * 2. Discord's usage that cannot be read says the error's text;
 * 3. a message the orchestrator cannot be given says the error's text;
 * 4. send_discord answers Discord's or the network's words (an API error naming the channel, a host), or its status
 *    is no longer 502;
 * 5. a start refused on purpose (no room for a chat's runner) loses its words, or says them after "Error:";
 * 6. the cause dropped, or the error not in the log.
 * Written before a full machine's sentence passed through answerError:
 * 7. a start, or a message the orchestrator is given, that finds no terminal left on the machine reads Tars's sentence
 *    (or "NoTerminalLeft: ..."), and loses how many terminals are in use and what frees one, which a person in a
 *    channel cannot see from there: the channel must read that sentence word for word, after the bot's mark.
 * Written before Discord's refusals were named:
 * 8. send_discord, refused by Discord with a status that says why (401 the bot's token, 403 the channel, 404 no such
 *    channel, 5xx Discord's own failure), answers the bare sentence, so the agent cannot tell the user what to fix. Each
 *    must read its clause in Tars's words, and nothing of Discord's (its message, its code, the channel's address);
 *    another status, no clause; the status of the answer stays 502, and the error goes to the log.
 *
 * The bots and their command handling are the real ones; the start, the delivery, the usage read and Discord's client
 * throw what a test plants.
 */

const h = vi.hoisted(() => ({ fail: { at: '', err: null as unknown } }));
/** Throws what the test planted, when the command reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
}));
vi.mock('../../../electron/core/window-manager', () => ({ getMainWindow: () => null }));
vi.mock('../../../electron/services/claude-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/services/claude-service')>()),
  getClaudeStats: async () => { failAt('getClaudeStats'); return null; },
}));
vi.mock('../../../electron/services/bot-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/bot-core')>();
  return { ...actual, startWithTask: async (...args: Parameters<typeof actual.startWithTask>) => { failAt('startWithTask'); return actual.startWithTask(...args); } };
});
vi.mock('../../../electron/services/chat-senders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/chat-senders')>();
  return { ...actual, deliverFromChannel: async (...args: Parameters<typeof actual.deliverFromChannel>) => { failAt('deliverFromChannel'); return actual.deliverFromChannel(...args); } };
});
vi.mock('discord.js', () => {
  class Client {
    user = { id: '1100000000000000001', tag: 'Tars#0001' };
    channels = { fetch: async (id: string) => { failAt('fetch'); return { id, send: async () => undefined }; } };
    on() { return this; }
    once() { return this; }
    login(token: string) { return Promise.resolve(token); }
    destroy() { return Promise.resolve(); }
  }
  return {
    Client,
    Events: { ClientReady: 'ready', Error: 'error', MessageCreate: 'messageCreate' },
    GatewayIntentBits: { Guilds: 1, GuildMessages: 512, MessageContent: 32768, DirectMessages: 4096 },
    Partials: { Channel: 1 },
  };
});
vi.mock('@slack/bolt', () => ({
  App: class {
    event() {}
    message() {}
    use() {}
    start() { return Promise.resolve(); }
    stop() { return Promise.resolve(); }
  },
  LogLevel: { DEBUG: 'debug', INFO: 'info' },
}));

import { agents } from '../../../electron/core/agent-manager';
import { setSlotGate } from '../../../electron/core/agent-launch';
import { NoTerminalLeft } from '../../../electron/core/pty-pool';
import { openTerminals, useTestPtyMax } from '../../../electron/core/pty-spawn';
import { handleDiscordCommand, initDiscordBot, stopDiscordBot, getDiscordClient, sendDiscordMessage } from '../../../electron/services/discord-bot';
import { handleSlackCommand } from '../../../electron/services/slack-bot';
import type { AgentStatus, AppSettings } from '../../../electron/types';

const SETTINGS = {
  discordEnabled: true, discordBotToken: 'dc-bot-token', discordChannelId: 'C-TEAM', discordAllowedUserIds: ['1'],
  cliPaths: { claude: '/opt/tars-test/bin/claude' },
} as unknown as AppSettings;

/** What a bot says for a command: every line it sent. */
async function discord(text: string): Promise<string[]> {
  const said: string[] = [];
  await handleDiscordCommand(text, 'C-TEAM', async line => { said.push(line); }, SETTINGS);
  return said;
}
async function slack(text: string): Promise<string[]> {
  const said: string[] = [];
  await handleSlackCommand(text, 'C123', async line => { said.push(line); }, SETTINGS);
  return said;
}

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.fail = { at: '', err: null };
  agents.clear();
  const base = { provider: 'claude', skills: [], output: [], lastActivity: new Date().toISOString(), permissionMode: 'bypass', projectPath: os.tmpdir() };
  agents.set('agent-lead', { ...base, id: 'agent-lead', name: 'Lead', role: 'orchestrator', status: 'idle' } as AgentStatus);
  agents.set('agent-rest', { ...base, id: 'agent-rest', name: 'Rest', role: 'worker', status: 'idle' } as AgentStatus);
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  setSlotGate(undefined);
  stopDiscordBot();
  errored.mockRestore();
  warned.mockRestore();
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(os.homedir());
  for (const p of planted) expect(text).not.toContain(p);
}

type Carrier = [string, () => unknown, string, string[]];
/** What a command can meet: [what, the error, the clause Tars adds, words the channel must not read]. */
const CARRIERS: Carrier[] = [
  ['a spawn\'s command line',
    () => Object.assign(new Error('spawn /opt/tars-test/bin/claude ENOENT'), { code: 'ENOENT', errno: -2, syscall: 'spawn /opt/tars-test/bin/claude', path: '/opt/tars-test/bin/claude', spawnargs: ['--model', 'opus'] }),
    ': the program is not installed', ['spawn', 'ENOENT', '/opt/tars-test']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${os.homedir()}/.tars/agents.json'`), { code: 'EACCES', errno: -13, syscall: 'open' }),
    ': the system did not allow it', ['EACCES', 'permission denied', 'agents.json']],
  ['an error Tars has no words for',
    () => new Error(`token xoxb-0123-secret found in ${os.homedir()}/.claude/projects/p/s.jsonl`),
    '', ['xoxb-0123-secret', 's.jsonl']],
];

/** Each command: [bot and command, what it types, the call it fails at, its mark, Tars's sentence]. */
const COMMANDS: Array<[string, (text: string) => Promise<string[]>, string, string, string, string]> = [
  ['Discord, a start', discord, 'start rest Rebase onto main', 'startWithTask', '❌', 'Tars could not start the agent.'],
  ['Discord, the usage', discord, 'usage', 'getClaudeStats', '❌', 'Tars could not read the usage.'],
  ['Discord, a message to the orchestrator', discord, 'Rebase onto main', 'deliverFromChannel', '❌', 'Tars could not give the message to the orchestrator.'],
  ['Slack, a start', slack, 'start rest Rebase onto main', 'startWithTask', ':x:', 'Tars could not start the agent.'],
  ['Slack, a message to the orchestrator', slack, 'Rebase onto main', 'deliverFromChannel', ':x:', 'Tars could not give the message to the orchestrator.'],
];
const CASES = COMMANDS.flatMap(command => CARRIERS.map(carrier => [command[0], carrier[0], command, carrier] as const));

/** What writing to Discord can meet. */
const DISCORD_CARRIERS: Carrier[] = [
  ['Discord\'s words, naming the channel',
    () => Object.assign(new Error('Missing Access'), { name: 'DiscordAPIError[50001]', code: 50001, status: 403, method: 'POST', url: 'https://discord.com/api/v10/channels/C-TEAM/messages' }),
    ': the bot may not post in that channel', ['Missing Access', '50001', 'discord.com']],
  ['a host the system could not find',
    () => Object.assign(new Error('getaddrinfo ENOTFOUND discord.com'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'discord.com' }),
    ': the server could not be reached', ['ENOTFOUND', 'getaddrinfo', 'discord.com']],
];

/** Discord's refusal as discord.js rejects with it: its words, its name with Discord's code, the status, the address. */
const discordRefused = (status: number, code: number, message: string) => () =>
  Object.assign(new Error(message), { name: `DiscordAPIError[${code}]`, code, status, method: 'POST', url: 'https://discord.com/api/v10/channels/C-TEAM/messages' });

/** Why Discord refused a post, by its status: [what, the error, the clause Tars adds]. */
const DISCORD_REFUSALS: Array<[string, () => unknown, string]> = [
  ['401, a token Discord no longer takes', discordRefused(401, 0, '401: Unauthorized'), ': the bot\'s token was refused, so check it in Settings > Discord'],
  ['403, Missing Access', discordRefused(403, 50001, 'Missing Access'), ': the bot may not post in that channel'],
  ['403, Missing Permissions', discordRefused(403, 50013, 'Missing Permissions'), ': the bot may not post in that channel'],
  ['404, Unknown Channel', discordRefused(404, 10003, 'Unknown Channel'), ': there is no such channel'],
  ['503, Discord failing on its side',
    () => Object.assign(new Error('Service Unavailable'), { name: 'HTTPError', status: 503, method: 'POST', url: 'https://discord.com/api/v10/channels/C-TEAM/messages' }),
    ': the service failed on its side'],
  ['400, a status Tars has no words for', discordRefused(400, 50035, 'Invalid Form Body'), ''],
];

/** The refusal a chat's runner meets when the machine has no room for it, as the slot gate words it. */
const NO_ROOM = 'Rest is not started: the machine has 2 GB of memory free, under the 4 GB a chat\'s runner takes.';

describe('what a channel reads when a bot command fails', () => {
  it.each(CASES)('%s, on %s: its sentence, the clause, the error in the log (1 to 3, 6)',
    async (_command, _what, [, bot, text, at, mark, sentence], [, planted, clause, words]) => {
      const err = planted();
      h.fail = { at, err };
      const said = await bot(text);
      expect(said).toEqual([`${mark} ${sentence.replace(/\.$/, '')}${clause}.`]);
      holdsNone(said[0], ...words);
      expect(logged()).toContain((err as Error).message);
    });

  it.each(DISCORD_CARRIERS)('4. send_discord, on %s: the sentence, the clause, 502', async (_what, planted, clause, words) => {
    initDiscordBot(() => SETTINGS, () => {}, null);
    expect(getDiscordClient()).not.toBeNull();
    const err = planted();
    h.fail = { at: 'fetch', err };
    const answer = await sendDiscordMessage('Rebased onto main', SETTINGS);
    expect(answer).toEqual({ ok: false, status: 502, error: `Tars could not post to Discord${clause}.` });
    holdsNone((answer as { error: string }).error, ...words);
    expect(logged()).toContain((err as Error).message);
  });

  it.each(DISCORD_REFUSALS)('8. send_discord, refused with %s: the clause in Tars\'s words, 502, the log', async (_what, planted, clause) => {
    initDiscordBot(() => SETTINGS, () => {}, null);
    const err = planted() as Error & { code?: number };
    h.fail = { at: 'fetch', err };
    const answer = await sendDiscordMessage('Rebased onto main', SETTINGS);
    expect(answer).toEqual({ ok: false, status: 502, error: `Tars could not post to Discord${clause}.` });
    holdsNone((answer as { error: string }).error, err.message, 'discord.com', 'C-TEAM', 'DiscordAPIError', ...(err.code ? [String(err.code)] : []));
    expect(logged()).toContain(err.message);
  });

  it.each([['Discord', discord, '❌'], ['Slack', slack, ':x:']] as const)('5. %s: a start refused on purpose keeps its words', async (_bot, bot, mark) => {
    setSlotGate(async () => ({ ok: false as const, error: NO_ROOM }));
    expect(await bot('start rest Rebase onto main')).toEqual([`${mark} ${NO_ROOM}`]);
  });

  it.each([
    ['Discord, a start', discord, 'start rest Rebase onto main', '❌'],
    ['Discord, a message to the orchestrator', discord, 'Rebase onto main', '❌'],
    ['Slack, a start', slack, 'start rest Rebase onto main', ':x:'],
    ['Slack, a message to the orchestrator', slack, 'Rebase onto main', ':x:'],
  ] as const)('7. %s, on a machine with no terminal left: its sentence word for word', async (_command, bot, text, mark) => {
    // The pool of a spec: full once Tars's own terminals reach 0, so the agent's real start throws NoTerminalLeft.
    useTestPtyMax(0);
    try {
      const open = openTerminals();
      const full = new NoTerminalLeft({ inUse: open, max: 0, tars: open, open }).message;
      expect(await bot(text)).toEqual([`${mark} ${full}`]);
      expect(logged()).toContain(full);
    } finally {
      useTestPtyMax(null);
    }
  });
});
