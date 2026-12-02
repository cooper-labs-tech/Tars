import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * A boot step that throws before the API server starts no longer hangs every agent start (the root cause behind
 * #732, QA's D2 on #729).
 *
 * main.ts's whenReady callback notes the API phase 'starting', takes its boot steps, then calls initApiServer(). Every
 * agent start (the five `await apiListening()` callers) waits until the phase settles. A step that throws rejected the
 * whole callback: initApiServer never ran, the phase stayed 'starting', and every start waited forever, with no error.
 *
 * How the guard can fail, written before it (core/boot-guard.ts, core/api-listening.ts noteBootFailed):
 * G1. a step throws and the phase stays 'starting': a start waits forever;
 * G2. a start already waiting when the step throws keeps waiting (its waiter never woken);
 * G3. the refusal says "another process holds it" (NOT_LISTENING), which is false here;
 * G4. the refusal does not name the step, names an earlier one, or loses the error's own words;
 * G5. a message of several lines (a module not found, with its require stack) is carried whole;
 * G6. a thrown value that is not an Error (a string) makes the guard itself throw, or says nothing;
 * G7. the throw is swallowed: the boot's rejection, which the log and the error reports read, is gone;
 * G8. a throw after initApiServer, while the server still binds its port, is taken for a boot failure: starts are
 *     refused although the API comes up;
 * G9. a port given up by the server (phase 'failed', services/api-server.ts) now says the boot's sentence, or rejects,
 *     where it answered false and its callers said NOT_LISTENING;
 * G10. a boot that finishes is changed: the phase is the server's, as before.
 * G11. the sentence carries this machine or a secret off it: the Slack and Discord bots echo a failed start's error to
 *      their channels and start before the API server (the Audit's C1 on #734), and a step's error can name the
 *      home folder (S4's names <home>/.tars-private/api-token), the host, or quote a token. It goes out as an error
 *      report would send it: the home as ~, the host and the user masked, secrets masked, quoted prose by its length.
 *
 * The steps, main.ts from noteApiPhase('starting') to initApiServer(), read one by one at 6fac0172b (PR #734's body
 * gives the file:line of each), and which can throw out to the boot:
 * - Before the window opens (uncaught.windowOpened(), right after createWindow): a throw there makes Tars quit, code 1,
 *   and the next launch reports the abrupt end (core/uncaught-guard.ts, the Audit's L1 on #474): nothing waits, so
 *   nothing hangs. Of ensureDataDir, ensureSecretFileMode, narrowDataDir, the two migrations out of agents' reach,
 *   closeSecretsToOtherAccounts (async: it can only reject), ensureAgentInstructions, the status line (in a try),
 *   migrateFromClaudeManager, useTestPtyMax, loadAgents, sweepRunTokenFolders, beginRun, readSamples, startHealthMonitor,
 *   registerDiagnosticHandlers, startAgentAutosave, setupProtocolHandler and createWindow, only ensureDataDir throws on
 *   a user's machine (~/.tars missing and its home not writable, or the disk full); the others catch their own errors,
 *   or throw only on a programming error (a channel or a protocol registered twice).
 * - After the window opens, a throw hung every agent start until this guard. Of the window's notice,
 *   installDesktopShell, setUtilsMainWindow, initTray, the Node check, registerIpcHandlers and every other handler
 *   registration, setAccountEnvResolver, readAccountsSettings, startOverseerWatch, initVaultDb (since #732),
 *   startRelayRouting, onRelayStatus, startHermesSessionWatch and initSlackBot, none throws but on a programming error.
 *   Four throw on data a user's machine can hold, each measured below for real (S1 to S4):
 *   S1. registerChatHandlers: an agent of agents.json whose taskQueue was not a list, or a list holding null, threw
 *       here (services/chat-history.ts queueOf) until loadAgents read the queue as a list of tasks
 *       (__tests__/electron/core/agents-task-queue-load.test.ts). No other value of an agent's fields makes it throw:
 *       a probe at c1e919eef gave 17 of them each of null, 5, {}, [], 'x', true and [null], as a worker and as an
 *       orchestrator, and only taskQueue [null] threw. So S1 now holds that the step registers on those queues, as S2
 *       does for the relay; the guard itself is shown on synthetic throws (G1 to G11) and on S3 and S4;
 *   S2. startHermesRelay: ~/.tars-private/relay-outbox.json holding `null` threw here, even with the relay off, until
 *       the relay's lists were read as lists (__tests__/electron/services/relay-list-not-a-list.test.ts); nothing else
 *       it reads at boot can throw, so S2 now holds that the step starts on that file;
 *   S3. startDiscordBot: Discord on and a bot token that is not a string (`.trim()`). settings-secrets.json handed one
 *       until its read kept each secret of its own kind (__tests__/electron/services/secrets-wrong-type.test.ts); the
 *       step still throws on one handed to it, which S3 does;
 *   S4. initApiServer: no usable api-token and ~/.tars-private not a folder (or not writable, or the disk full):
 *       initApiToken throws before the server notes any phase, a boot failure by design (the API cannot start without
 *       its token), and says the folder's problem (__tests__/electron/services/api-token-folder.test.ts).
 * How the wiring can fail:
 * W1. a step is not named, or under another step's name: main.ts names each one just before it (boot.at);
 * W2. a step taken after the window opened is under no name: the first boot.at comes right after windowOpened();
 * W3. the API server's own start is not the boot's (initApiServer can throw before it notes a phase), or a step after
 *     it is: boot.apiStarted() comes right after initApiServer(), not before.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.0', on: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
}));
// The Discord step's own fault comes before any call to Discord: a client that does nothing.
vi.mock('discord.js', () => {
  class Client { on() { return this; } once() { return this; } login() { return Promise.resolve(''); } destroy() { return Promise.resolve(); } }
  return { Client, Events: { ClientReady: 'ready', Error: 'error', MessageCreate: 'messageCreate' }, GatewayIntentBits: {}, Partials: {} };
});

import { noteApiPhase, apiListening, NOT_LISTENING } from '../../../electron/core/api-listening';
import { guardBoot } from '../../../electron/core/boot-guard';
import { DATA_DIR, PRIVATE_DIR } from '../../../electron/constants';

const SAID = /^Tars did not finish starting: (.+) failed \((.+)\), so no agent starts until Tars is restarted$/;

/** Settles within the turn, or says it did not. */
async function settled<T>(p: Promise<T>): Promise<{ value?: T; error?: Error } | 'pending'> {
  const marker = Symbol('pending');
  const out = await Promise.race([
    p.then(value => ({ value }), (error: Error) => ({ error })),
    new Promise<typeof marker>(resolve => setTimeout(() => resolve(marker), 20)),
  ]);
  return out === marker ? 'pending' : out as { value?: T; error?: Error };
}

beforeEach(() => {
  // A new boot: what the last one left is forgotten.
  noteApiPhase('starting');
});

describe('the guard around the boot', () => {
  it('G1, G3, G4: a step that throws settles the phase, and every start is refused with the step and its error', async () => {
    const thrown = new Error("EACCES: permission denied, open '/home/u/.tars/agents.json'");
    await expect(guardBoot(async (boot) => {
      boot.at('making the data folder');
      boot.at('loading the agents');
      throw thrown;
    })).rejects.toBe(thrown);
    const answer = await settled(apiListening());
    expect(answer).not.toBe('pending');
    const error = (answer as { error?: Error }).error!;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(SAID);
    expect(error.message.match(SAID)![1]).toBe('loading the agents');
    expect(error.message.match(SAID)![2]).toBe("EACCES: permission denied, open '/home/u/.tars/agents.json'");
    expect(error.message).not.toContain(NOT_LISTENING);
    expect(error.message).not.toMatch(/another process/);
  });

  it('G2: a start already waiting is woken and refused', async () => {
    const waiting = apiListening();
    expect(await settled(waiting)).toBe('pending');
    await guardBoot(async (boot) => { boot.at('opening the window'); throw new Error('no display'); }).catch(() => {});
    const answer = await settled(waiting);
    expect(answer).not.toBe('pending');
    expect((answer as { error?: Error }).error?.message).toMatch(/^Tars did not finish starting: opening the window failed \(no display\)/);
  });

  it('G5: only the first line of a long message', async () => {
    const thrown = new Error("Cannot find module 'x.node'\nRequire stack:\n- /a/b.js\n- /a/c.js");
    await guardBoot(async (boot) => { boot.at('registering the handlers'); throw thrown; }).catch(() => {});
    const answer = await settled(apiListening());
    expect((answer as { error?: Error }).error?.message).toBe(
      "Tars did not finish starting: registering the handlers failed (Cannot find module 'x.node'), so no agent starts until Tars is restarted",
    );
  });

  it('G6: a thrown string is said too, and goes on as thrown', async () => {
    await expect(guardBoot(async (boot) => { boot.at('starting the relay'); throw 'boom'; })).rejects.toBe('boom');
    const answer = await settled(apiListening());
    expect((answer as { error?: Error }).error?.message).toMatch(/^Tars did not finish starting: starting the relay failed \(boom\)/);
  });

  it('G7: the boot still rejects with the very error, for the log and the error reports', async () => {
    const thrown = new TypeError('x is not a function');
    await expect(guardBoot(async (boot) => { boot.at('a step'); throw thrown; })).rejects.toBe(thrown);
  });

  it('G8: a throw once the API server was started is the server\'s to settle, not the boot\'s', async () => {
    const waiting = apiListening();
    await guardBoot(async (boot) => {
      boot.at('starting the API server');
      boot.apiStarted();
      throw new Error('a later step');
    }).catch(() => {});
    expect(await settled(waiting)).toBe('pending');
    noteApiPhase('listening');
    expect(await settled(waiting)).toEqual({ value: true });
    expect(await settled(apiListening())).toEqual({ value: true });
  });

  it('G9: a port given up still answers false, and its callers still say NOT_LISTENING', async () => {
    noteApiPhase('failed');
    expect(await settled(apiListening())).toEqual({ value: false });
  });

  it('G9: a port given up after a boot that failed on another start is not that boot\'s', async () => {
    await guardBoot(async (boot) => { boot.at('a step'); throw new Error('x'); }).catch(() => {});
    noteApiPhase('starting');
    noteApiPhase('failed');
    expect(await settled(apiListening())).toEqual({ value: false });
  });

  it('G11: the sentence leaves as an error report would: no home, host, user or secret in it', async () => {
    const token = `ghp_${'a1B2c3D4'.repeat(5)}`;
    const home = os.homedir();
    const host = os.hostname();
    await guardBoot(async (boot) => {
      boot.at('starting the API server');
      throw new Error(`EACCES: permission denied, open '${path.join(home, '.tars-private', 'api-token')}' on ${host}, token ${token}`);
    }).catch(() => {});
    const message = ((await settled(apiListening())) as { error?: Error }).error?.message ?? '';
    expect(message).toMatch(/^Tars did not finish starting: starting the API server failed \(EACCES: permission denied, open '~[/\\]\.tars-private[/\\]api-token'/);
    expect(message).not.toContain(home);
    expect(message).not.toContain(token);
    expect(message).toContain('[redacted]');
    if (host.length >= 3) {
      expect(message).not.toMatch(new RegExp(`(?<![A-Za-z0-9._-])${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9._-])`, 'i'));
      expect(message).toContain('<host>');
    }
  });

  it('G10: a boot that finishes leaves the phase to the server', async () => {
    const waiting = apiListening();
    await expect(guardBoot(async (boot) => { boot.at('a step'); boot.apiStarted(); })).resolves.toBeUndefined();
    expect(await settled(waiting)).toBe('pending');
    noteApiPhase('listening');
    expect(await settled(waiting)).toEqual({ value: true });
  });
});

/** The names main.ts gives the steps taken after its window opens, in order, each with the call it names first. */
const STEPS: Array<[name: string, call: string]> = [
  ['setting up the window', 'installDesktopShell('],
  ['registering the handlers', 'registerIpcHandlers(deps)'],
  ['loading the chats', 'registerChatHandlers('],
  ["starting the overseer's watch", 'startOverseerWatch('],
  ['opening the vault', 'initVaultDb('],
  ['registering the vault, review and queue handlers', 'registerVaultHandlers('],
  ['starting the Hermes relay', 'startHermesRelay('],
  ['starting the Slack bot', 'initSlackBot('],
  ['starting the Discord bot', 'startDiscordBot('],
  ['starting the API server', 'initApiServer('],
];
const nameOf = (call: string): string => STEPS.find(([, c]) => c === call)![0];

/** Runs one real step inside the guard, under the name main.ts gives it, and gives back what a start is answered. */
async function bootFailingAt(name: string, step: () => unknown): Promise<{ thrown: unknown; answer: Awaited<ReturnType<typeof settled>> }> {
  let thrown: unknown;
  await guardBoot(async (boot) => { boot.at(name); step(); }).catch((err) => { thrown = err; });
  return { thrown, answer: await settled(apiListening()) };
}

function expectRefusedFor(result: Awaited<ReturnType<typeof bootFailingAt>>, name: string, words: RegExp): void {
  expect(result.thrown, 'the step did not throw: the inventory is wrong').toBeDefined();
  expect(result.answer).not.toBe('pending');
  const message = (result.answer as { error?: Error }).error?.message ?? '';
  expect(message).toMatch(SAID);
  expect(message.match(SAID)![1]).toBe(name);
  expect(message.match(SAID)![2]).toMatch(words);
}

describe('each step that can throw on a user\'s machine, for real', () => {
  it('S1: the chats register on queues that are not lists of tasks, and no start is refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const project = fs.mkdtempSync(path.join(DATA_DIR, 'project-'));
    const agent = (id: string, taskQueue: unknown) => ({ id, name: `Agent ${id}`, projectPath: project, status: 'idle', skills: [], taskQueue });
    fs.writeFileSync(path.join(DATA_DIR, 'agents.json'), JSON.stringify({ version: 4, agents: [agent('a1', [null]), agent('a2', {})] }));
    const { loadAgents, agents } = await import('../../../electron/core/agent-manager');
    const { registerChatHandlers } = await import('../../../electron/handlers/chat-handlers');
    try {
      loadAgents();
      const result = await bootFailingAt(nameOf('registerChatHandlers('), () => registerChatHandlers({ agents, file: path.join(project, 'chats.json') }));
      expect(result.thrown).toBeUndefined();
      expect(result.answer).toBe('pending');
    } finally {
      agents.clear();
      vi.restoreAllMocks();
    }
  });

  it('S2: the Hermes relay starts on an outbox holding null, and no start is refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.mkdirSync(PRIVATE_DIR, { recursive: true });
    fs.writeFileSync(path.join(PRIVATE_DIR, 'relay-outbox.json'), 'null');
    const { startHermesRelay, stopHermesRelay } = await import('../../../electron/services/hermes-relay');
    try {
      const result = await bootFailingAt(nameOf('startHermesRelay('), () => startHermesRelay({ enabled: () => false, pollMs: 0 }));
      expect(result.thrown).toBeUndefined();
      expect(result.answer).toBe('pending');
    } finally {
      stopHermesRelay();
      vi.restoreAllMocks();
    }
  });

  it('S3: the Discord bot, on, handed a token that is not a string', async () => {
    const { initDiscordBot, stopDiscordBot } = await import('../../../electron/services/discord-bot');
    try {
      const settings = { discordEnabled: true, discordBotToken: { a: 1 } } as never;
      const result = await bootFailingAt(nameOf('startDiscordBot('), () => initDiscordBot(() => settings, () => {}, null));
      expectRefusedFor(result, 'starting the Discord bot', /trim is not a function/);
    } finally {
      stopDiscordBot();
    }
  });

  it('S4: the API server, with no token and ~/.tars-private not a folder', async () => {
    fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
    fs.writeFileSync(PRIVATE_DIR, 'a file where the private folder goes');
    try {
      const api = await import('../../../electron/services/api-server');
      const result = await bootFailingAt(nameOf('initApiServer('), () => api.startApiServer(
        null, {} as never, () => null, null, null, () => {}, () => {}, async () => 'pty', () => ({}) as never,
      ));
      expectRefusedFor(result, 'starting the API server', /^Tars cannot keep its API token in ~[/\\]\.tars-private: it is a file, not a folder$/);
      expect(api.getApiServerState().phase, 'the server noted nothing before it threw').toBe('stopped');
    } finally {
      fs.rmSync(PRIVATE_DIR, { force: true });
    }
  });
});

describe('main.ts names each step it takes after its window opens', () => {
  const main = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8');
  const from = main.indexOf('app.whenReady().then(');
  /**
   * Where main.ts says `boot.at('<name>');`, in either quotes, after its whenReady, as code on a line of its own (not
   * in a comment: a step name commented out survived the first form of this check); -1 when it does not.
   */
  const marker = (name: string): number => {
    const said = new RegExp(`^[ \\t]*boot\\.at\\((['"])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\);`, 'gm');
    said.lastIndex = from;
    return said.exec(main)?.index ?? -1;
  };

  it('runs its boot inside the guard', () => {
    expect(main).toContain('app.whenReady().then(() => guardBoot(async (boot) => {');
  });

  it('W1: each name comes just before its step, in order, with no other name between', () => {
    let last = from;
    for (const [i, [name, call]] of STEPS.entries()) {
      const at = marker(name);
      expect(at, `no boot.at for "${name}"`).toBeGreaterThan(last);
      const next = i + 1 < STEPS.length ? marker(STEPS[i + 1][0]) : main.indexOf('boot.apiStarted();', from);
      expect(next, `no boot.at for "${i + 1 < STEPS.length ? STEPS[i + 1][0] : 'boot.apiStarted()'}"`).toBeGreaterThan(at);
      const callAt = main.indexOf(call, at);
      expect(callAt, `${call} is not under "${name}"`).toBeGreaterThan(at);
      expect(callAt, `${call} is not under "${name}"`).toBeLessThan(next);
      last = at;
    }
  });

  it('W2: the first name comes right after the window opens', () => {
    const opened = main.indexOf('uncaught.windowOpened();', from);
    const between = main.slice(opened + 'uncaught.windowOpened();'.length, marker(STEPS[0][0]));
    expect(between.split('\n').filter(line => line.trim() && !line.trim().startsWith('//'))).toEqual([]);
  });

  it('W3: the API server\'s start is the boot\'s, and what follows it is not', () => {
    const started = main.indexOf('initApiServer();', from);
    const handed = main.indexOf('boot.apiStarted();', from);
    expect(handed).toBeGreaterThan(started);
    expect(main.slice(started + 'initApiServer();'.length, handed).trim()).toBe('');
  });
});
