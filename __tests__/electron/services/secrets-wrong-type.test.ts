import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A secret of settings-secrets.json that is not of its kind is read as unset, and said once, where the file is read
 * (services/settings-secrets.ts), not thrown on by whoever uses it (#734's S3: a Discord bot token that is not a string
 * made initDiscordBot throw at boot on `.trim()`).
 *
 * How the read can fail, written before the fix:
 * 1. a discordBotToken that is an object, a number, a list or a boolean reaches the settings: initDiscordBot throws at
 *    boot, where it means no bot;
 * 2. it is dropped without a word: nothing in the log names the field;
 * 3. it is said at every read (the settings are read again at each CLI launch) instead of once;
 * 4. the line says the value, or part of it: it may be a secret;
 * 5. a string token is changed or dropped, or an empty one is said;
 * 6. cliApiKeys, the one secret that is a map of the CLIs' keys, is dropped as not a string.
 */

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0', on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
}));
// Nothing here reaches Discord: a client that does nothing, as long as it is made.
vi.mock('discord.js', () => {
  class Client { on() { return this; } once() { return this; } login() { return Promise.resolve(''); } destroy() { return Promise.resolve(); } }
  return { Client, Events: { ClientReady: 'ready', Error: 'error', MessageCreate: 'messageCreate' }, GatewayIntentBits: {}, Partials: {} };
});

import { PRIVATE_DIR } from '../../../electron/constants';
import type { AppSettings } from '../../../electron/types';

const file = path.join(PRIVATE_DIR, 'settings-secrets.json');
const VALUE_WORDS = 'kept-out-of-the-log-123';

function seed(secrets: Record<string, unknown>): void {
  fs.mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
}

async function fresh() {
  vi.resetModules();
  return import('../../../electron/services/settings-secrets');
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('a secret that is not of its kind', () => {
  it('1: a Discord token that is not a string means no bot, at boot', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    seed({ discordBotToken: { token: VALUE_WORDS } });
    const { readSecrets } = await fresh();
    const secrets = readSecrets();
    expect(secrets.discordBotToken).toBeUndefined();
    const { initDiscordBot, stopDiscordBot } = await import('../../../electron/services/discord-bot');
    try {
      expect(() => initDiscordBot(() => ({ discordEnabled: true, ...secrets }) as AppSettings, () => {}, null)).not.toThrow();
      expect(log.mock.calls.map(args => args.join(' '))).toContain('Discord bot disabled or no bot token');
    } finally {
      stopDiscordBot();
    }
  });

  it('1: a number, a list and a boolean are each read as unset', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const held of [5, ['x'], true]) {
      seed({ discordBotToken: held });
      const { readSecrets } = await fresh();
      expect(readSecrets().discordBotToken, JSON.stringify(held)).toBeUndefined();
    }
  });

  it('2, 3, 4: said once, naming the field and never its value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    seed({ discordBotToken: { token: VALUE_WORDS } });
    const { readSecrets } = await fresh();
    readSecrets();
    readSecrets();
    readSecrets();
    const lines = [...warn.mock.calls, ...error.mock.calls].map(args => args.join(' '));
    const said = lines.filter(line => line.includes('discordBotToken'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('discordBotToken is an object, not a string');
    expect(lines.join('\n')).not.toContain(VALUE_WORDS);
  });

  it('5, 6: a string token and the CLIs\' map of keys are kept; an empty token goes without a word', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cliApiKeys = { gemini: { key: 'AIzaKeptAsItIs0123456789' } };
    seed({ discordBotToken: 'MTA.kept-as-it-is', slackBotToken: '', cliApiKeys });
    const { readSecrets } = await fresh();
    const secrets = readSecrets();
    expect(secrets.discordBotToken).toBe('MTA.kept-as-it-is');
    expect(secrets.slackBotToken).toBeUndefined();
    expect(secrets.cliApiKeys).toEqual(cliApiKeys);
    expect(warn).not.toHaveBeenCalled();
  });
});
