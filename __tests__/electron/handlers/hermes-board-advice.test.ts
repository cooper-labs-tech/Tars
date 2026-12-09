/**
 * What the Kanban says when Tars cannot talk to the Hermes gateway: the board's advice, said by main.
 *
 * The board, and every page that reaches the gateway through viaGateway (electron/handlers/hermes-handlers.ts: the
 * schedules, the gateway's MCP servers and memory providers), read the rejection's own text to choose its advice
 * (src/components/KanbanBoard/hermes-error.ts): an errno, "timeout", "CERT", "Invalid gateway URL". Through the IPC
 * wrapper (electron/core/ipc-handle.ts) that text no longer crosses, so every failure read "Could not reach Hermes".
 * Main says the advice now, chosen by the cause's code (errorCode, electron/utils/answer-error.ts), never by the
 * error's words, and the window shows it as it is.
 *
 * How it fails, written before the change:
 * 1. Nothing listening at the gateway's address, or a host that does not resolve, reads "Tars could not finish that"
 *    and a clause, and the advice is lost: Hermes does not answer at its address, so start it or check the address
 *    in Settings.
 * 2. A gateway that goes quiet loses its advice: it did not answer in time, and may be offline or out of reach.
 * 3. A certificate the system refuses loses its advice: check the certificate, or use http for a tunnelled port.
 * 4. An address in Settings that is not a URL reads "Invalid gateway URL", or the generic sentence. It must say in
 *    Tars's words, with no code, that the address set in Settings is not a valid one, and to correct it there; never
 *    repeating what was typed, which can hold anything.
 * 5. The advice names more of the gateway than its host and port: a path, or the name and password a URL can hold.
 * 6. A Kanban call that fails for a cause with no advice says "Tars could not finish that." instead of its own
 *    sentence (the board read, a task added, changed, read or deleted, a comment added), or the error's words.
 * 7. The error is lost to the log: whatever the window reads, the error itself is logged whole.
 * 8. A connection file Tars cannot use (not JSON, no connection in it, no address its mode needs, or one the system
 *    will not let Tars read) is answered with the file's full path, which holds the account's name, and with no code
 *    the window can act on. It must answer Tars's sentence, "Tars could not read the Hermes connection; save it again
 *    in Settings, Hermes.", with a code: malformed for a file that holds no connection Tars can use, denied for one the
 *    system will not let it read. The path, and why the file cannot be used, go to the log.
 * 9. The gateway's probe (probeHermes: Settings' Test, the gateway check, the Chat's send) answers the error's own
 *    words ("connect ECONNREFUSED 127.0.0.1:9119", "getaddrinfo ENOTFOUND" and the host), which name the address as
 *    it was typed, and the window cannot choose the advice from them. It must answer the board's advice, chosen by
 *    the same code (offline, timeout, the certificate), naming the gateway by its host and port alone; Tars's own
 *    sentence for a failure with no advice, and a Refusal's words as they are. The error's words go to the log.
 * 10. The Brain page's Hermes source (memoryStatus, which memory:sources answers with the saved connection) gives the
 *    error's own words as its detail when the gateway cannot be read. It must give the same advice, chosen by the same
 *    code, Tars's sentence for a failure with no advice, and a Refusal's words as they are; the error goes to the log.
 * 11. Settings' sign-in (signInHermes, hermes:signIn) answers the error's own words when it cannot reach the gateway.
 *    It must answer the same advice, "Tars could not sign in to Hermes." for a failure with no advice, and a Refusal's
 *    words as they are; the error goes to the log.
 * 12. A Brain search (searchMemory, which memory:search and the agents' memory_search answer) lists the Hermes error's
 *    own words. It must list the same advice, "Tars could not search the Hermes memory." for a failure with no advice,
 *    and a Refusal's words as they are; the error goes to the log.
 * 13. Saving the connection (hermes:connection:save) answers a failure's own words, which name the private folder's
 *    file by its full path. It must answer "Tars could not save the Hermes connection.", with the cause's code when one
 *    fits; the error goes to the log.
 * 14. The Hermes gateways' calls (hermes:gateways:add, copySecret, rotate, setProjects) answer what they throw as it
 *    is: a machine error's words, with the private folder's path. A machine error must read Tars's sentence for the
 *    call, with the cause's code when one fits, and be logged whole; Tars's own sentences (a gateway with no name, one
 *    that is not there, projects not named by absolute paths, an id that is no gateway's) read word for word.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';

type Listener = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const { handlers, failure, socket } = vi.hoisted(() => ({
  handlers: new Map<string, Listener>(),
  failure: { next: undefined as unknown },
  socket: { next: undefined as unknown },
}));
// Every https request of the case fails with the error the case gives, as a socket's own: a host that does not
// resolve, a gateway gone quiet, a certificate refused. Every one, as the Brain's source makes two at once and none may
// leave the machine. The probe reaches the gateway through hermesRequest, never mocked here.
vi.mock('https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('https')>();
  const { EventEmitter } = await import('node:events');
  const request = (...args: Parameters<typeof actual.request>) => {
    const err = socket.next;
    if (err === undefined) return actual.request(...args);
    const req = Object.assign(new EventEmitter(), {
      write: () => true,
      end: () => { setImmediate(() => req.emit('error', err)); },
      destroy: () => {},
    });
    return req;
  };
  return { ...actual, default: { ...actual, request }, request };
});
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Listener) => { handlers.set(channel, fn); } },
  app: { getPath: () => '/tmp', getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
}));
vi.mock('child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile: (_file: string, _args: string[], _opts: unknown, cb: (err: Error) => void) => cb(Object.assign(new Error('not installed'), { code: 'ENOENT' })),
}));
// A Kanban call that rejects, once, with the error the case gives: as the client rejects (hermes-unanswered.test.ts
// drives the real one into a gateway gone quiet), where no real gateway can be made to fail that way here.
vi.mock('../../../electron/services/hermes-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/hermes-client')>();
  const once = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
    const err = failure.next;
    failure.next = undefined;
    return err === undefined ? call(...args) : Promise.reject(err);
  };
  return {
    ...actual,
    fetchHermesBoard: once(actual.fetchHermesBoard),
    createHermesTask: once(actual.createHermesTask),
    updateHermesTask: once(actual.updateHermesTask),
    getHermesTask: once(actual.getHermesTask),
    deleteHermesTask: once(actual.deleteHermesTask),
    addHermesTaskComment: once(actual.addHermesTaskComment),
  };
});

const home = os.homedir(); // a throwaway HOME, per __tests__/setup/home-isolation.ts
const file = path.join(home, '.tars-private', 'hermes-connection.json');

/** The gateway Settings, Hermes saved. */
function gatewayAt(connection: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ authMode: 'token', ...connection }), { mode: 0o600 });
}

/** A port nothing listens on: one the system gave, then closed. */
async function closedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** What the window reads of its call: the error Electron sends, as it writes it. */
async function theWindowReads(channel: string, ...args: unknown[]): Promise<string> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  try {
    await handler({ sender: 'the window' }, ...args);
  } catch (err) {
    return String(err);
  }
  throw new Error(`${channel} did not reject`);
}

const NOT_ANSWERING = (at: string) => `Error: Hermes does not answer at ${at}. Start Hermes, or check its address in Settings.`;
const NOT_IN_TIME = (at: string) => `Error: Hermes did not answer in time at ${at}. It may be offline, or out of the network's reach.`;
const CERTIFICATE = (at: string) => `Error: The certificate of Hermes at ${at} was refused. Check it, or use http for a tunnelled port.`;
const NOT_A_URL = 'Error: The Hermes address set in Settings is not a valid URL. Correct it in Settings, Hermes.';
const CONNECTION_UNUSABLE = 'Tars could not read the Hermes connection; save it again in Settings, Hermes.';

/** What the window gets back from a call that answers rather than rejects. */
async function theWindowGets(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  return handler({ sender: 'the window' }, ...args);
}

/** A connection file as it is on disk, whatever it holds. */
function connectionFile(content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
}

let logged: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
const warnings = () => warned.mock.calls.flat().map(String).join('\n');
// The handlers bring the overseer with them: loaded once, with the time that takes.
beforeAll(async () => {
  (await import('../../../electron/handlers/hermes-handlers')).registerHermesHandlers();
}, 120_000);
beforeEach(() => {
  failure.next = undefined;
  socket.next = undefined;
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(file, { force: true });
});

describe('a gateway Tars cannot talk to: the board\'s advice, from main', () => {
  it('1. nothing listening at its address: Hermes does not answer there, on the board and the schedules alike', async () => {
    const port = await closedPort();
    gatewayAt({ mode: 'local', localPort: port });
    expect(await theWindowReads('hermes:kanban:board', {})).toBe(NOT_ANSWERING(`127.0.0.1:${port}`));
    expect(await theWindowReads('hermes:crons:list')).toBe(NOT_ANSWERING(`127.0.0.1:${port}`));
  });

  it('1. a host that does not resolve: the same advice, its address to check', async () => {
    gatewayAt({ mode: 'remote', url: 'https://hermes.example-company.invalid' });
    failure.next = Object.assign(new Error('getaddrinfo ENOTFOUND hermes.example-company.invalid'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'hermes.example-company.invalid' });
    expect(await theWindowReads('hermes:kanban:board', {})).toBe(NOT_ANSWERING('hermes.example-company.invalid'));
  });

  it('2. a gateway gone quiet: it did not answer in time', async () => {
    gatewayAt({ mode: 'local', localPort: 9 });
    failure.next = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    expect(await theWindowReads('hermes:kanban:board', {})).toBe(NOT_IN_TIME('127.0.0.1:9'));
  });

  it('3. a certificate the system refuses: check it, or use http for a tunnelled port', async () => {
    gatewayAt({ mode: 'remote', url: 'https://hermes.example-company.invalid:8443' });
    failure.next = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    expect(await theWindowReads('hermes:kanban:board', {})).toBe(CERTIFICATE('hermes.example-company.invalid:8443'));
  });

  it('4. an address that is not a URL: said in Tars\'s words, without what was typed', async () => {
    gatewayAt({ mode: 'remote', url: 'my hermes box' });
    const shown = await theWindowReads('hermes:kanban:board', {});
    expect(shown).toBe(NOT_A_URL);
    expect(shown).not.toContain('my hermes box');
  });

  it('5. the gateway named by its host and port only: no path, no name or password', async () => {
    const port = await closedPort();
    gatewayAt({ mode: 'remote', url: `http://someone:hunter2@127.0.0.1:${port}/hermes` });
    const shown = await theWindowReads('hermes:kanban:board', {});
    expect(shown).toBe(NOT_ANSWERING(`127.0.0.1:${port}`));
    for (const leak of ['someone', 'hunter2', '/hermes']) expect(shown, leak).not.toContain(leak);
  });

  it('7. the error itself is logged whole', async () => {
    const port = await closedPort();
    gatewayAt({ mode: 'local', localPort: port });
    await theWindowReads('hermes:kanban:board', {});
    const errors = logged.mock.calls.flat().filter((x): x is NodeJS.ErrnoException => x instanceof Error);
    expect(errors.map(e => e.code)).toContain('ECONNREFUSED');
  });
});

describe('a Kanban call that fails for a cause with no advice: its own sentence (6)', () => {
  it.each([
    ['hermes:kanban:board', [{}], 'Tars could not read the Hermes board.'],
    ['hermes:kanban:createTask', [{ title: 'a task' }], 'Tars could not add the task to the Hermes board.'],
    ['hermes:kanban:updateTask', [{ taskId: 't1', patch: { title: 'b' } }], 'Tars could not change the task on the Hermes board.'],
    ['hermes:kanban:getTask', [{ taskId: 't1' }], 'Tars could not read the task on the Hermes board.'],
    ['hermes:kanban:deleteTask', [{ taskId: 't1' }], 'Tars could not delete the task from the Hermes board.'],
    ['hermes:kanban:addComment', [{ taskId: 't1', body: 'a comment' }], 'Tars could not add the comment to the Hermes board.'],
  ] as const)('%s', async (channel, args, sentence) => {
    gatewayAt({ mode: 'local', localPort: 9 });
    failure.next = Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${home}/.tars-private/a' -> '/Volumes/b'`), { code: 'EXDEV' });
    expect(await theWindowReads(channel, ...args)).toBe(`Error: ${sentence}`);
  });
});

describe('a connection file Tars cannot use: Tars\'s sentence and a code, the path to the log (8)', () => {
  it.each([
    ['not JSON', '{"mode": "local", "localPort": 9119'],
    ['no connection in it', 'null'],
    ['no mode', '{"localPort":9119}'],
    ['local with no port', '{"mode":"local","authMode":"token"}'],
    ['remote with no URL', '{"mode":"remote"}'],
  ])('%s: malformed, on the board and the schedules alike', async (_what, content) => {
    connectionFile(content);
    for (const [channel, args] of [['hermes:kanban:board', [{}]], ['hermes:crons:list', []]] as const) {
      expect(await theWindowGets(channel, ...args), channel).toEqual({ success: false, error: CONNECTION_UNUSABLE, code: 'malformed' });
    }
    expect(warnings()).toContain(file);
  });

  it('one the system will not let Tars read: denied', async (ctx) => {
    connectionFile('{"mode":"local","localPort":9}');
    fs.chmodSync(file, 0o000);
    try {
      // Root reads through a 000 mode, and Windows keeps no such mode: there the file reads, and this case has nothing to say.
      let readable = true;
      try { fs.readFileSync(file); } catch { readable = false; }
      if (readable) ctx.skip();
      expect(await theWindowGets('hermes:kanban:board', {})).toEqual({ success: false, error: CONNECTION_UNUSABLE, code: 'denied' });
      expect(warnings()).toContain(file);
    } finally {
      fs.chmodSync(file, 0o600);
    }
  });
});

describe('the gateway\'s probe: the board\'s advice, from main (9)', () => {
  /** The advice as an answered value carries it: the sentence, without the "Error: " a rejection is shown with. */
  const advice = (shown: string) => shown.replace(/^Error: /, '');
  /** What Settings sends to its Test: the connection as typed in the form, nothing saved. */
  const typed = (connection: Record<string, unknown>) => ({ authMode: 'token', ...connection });
  const probed = async (channel: string, arg: unknown) => (await theWindowGets(channel, arg)) as { success: boolean; error?: string };
  const AT = 'hermes.example-company.invalid:8443';

  it('Settings\' Test, nothing listening: Hermes does not answer there', async () => {
    const port = await closedPort();
    const r = await probed('hermes:connection:test', typed({ mode: 'local', localPort: port }));
    expect(r.success).toBe(false);
    expect(r.error).toBe(advice(NOT_ANSWERING(`127.0.0.1:${port}`)));
  });

  it.each([
    ['a host that does not resolve', Object.assign(new Error(`getaddrinfo ENOTFOUND ${AT}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }), NOT_ANSWERING(AT)],
    ['a gateway gone quiet', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), NOT_IN_TIME(AT)],
    ['a certificate the system refuses', Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), CERTIFICATE(AT)],
  ])('Settings\' Test, %s: the same advice as the board', async (_what, cause, shown) => {
    socket.next = cause;
    const r = await probed('hermes:connection:test', typed({ mode: 'remote', url: `https://${AT}` }));
    expect(r.error).toBe(advice(shown));
  });

  it('a failure with no advice: Tars\'s sentence, not the error\'s words', async () => {
    socket.next = Object.assign(new Error('write EPROTO 8:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' });
    const r = await probed('hermes:connection:test', typed({ mode: 'remote', url: `https://${AT}` }));
    expect(r.error).toBe('Tars could not reach Hermes.');
  });

  it('an address that is not a URL: the Refusal\'s words, as they are', async () => {
    const r = await probed('hermes:connection:test', typed({ mode: 'remote', url: 'my hermes box' }));
    expect(r.error).toBe(advice(NOT_A_URL));
  });

  it('the gateway check names the gateway by its host and port only: no path, no name or password', async () => {
    const port = await closedPort();
    const r = await probed('hermes:testGateway', `http://someone:hunter2@127.0.0.1:${port}/hermes`);
    expect(r.error).toBe(advice(NOT_ANSWERING(`127.0.0.1:${port}`)));
    for (const leak of ['someone', 'hunter2', '/hermes']) expect(r.error, leak).not.toContain(leak);
  });

  it('the Chat\'s send, nothing listening: the same advice', async () => {
    const port = await closedPort();
    gatewayAt({ mode: 'local', localPort: port });
    const { askOverseer } = await import('../../../electron/services/overseer-turn');
    expect(await askOverseer('hello')).toEqual({ ok: false, reason: 'gateway_unreachable', error: advice(NOT_ANSWERING(`127.0.0.1:${port}`)) });
  });

  it('the error\'s words go to the log', async () => {
    const port = await closedPort();
    await probed('hermes:connection:test', typed({ mode: 'local', localPort: port }));
    const said = [...warned.mock.calls, ...logged.mock.calls].flat().map(x => (x instanceof Error ? x.message : String(x))).join('\n');
    expect(said).toContain('ECONNREFUSED');
  });
});

describe('the Brain page\'s Hermes source: the board\'s advice, from main (10)', () => {
  const advice = (shown: string) => shown.replace(/^Error: /, '');
  const AT = 'hermes.example-company.invalid:8443';
  /** The Hermes source as memory:sources answers it, for the connection given (the channel passes the saved one). */
  async function hermesSource(connection: Record<string, unknown>) {
    const { memoryStatus } = await import('../../../electron/services/memory-hub');
    const sources = await memoryStatus({ settings: {}, hermes: { authMode: 'token', ...connection } as never });
    return sources.find(s => s.id === 'hermes');
  }

  it('nothing listening: Hermes does not answer there', async () => {
    const port = await closedPort();
    expect(await hermesSource({ mode: 'local', localPort: port })).toMatchObject({ reachable: false, detail: advice(NOT_ANSWERING(`127.0.0.1:${port}`)) });
  });

  it.each([
    ['a host that does not resolve', Object.assign(new Error(`getaddrinfo ENOTFOUND ${AT}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }), NOT_ANSWERING(AT)],
    ['a gateway gone quiet', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), NOT_IN_TIME(AT)],
    ['a certificate the system refuses', Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), CERTIFICATE(AT)],
  ])('%s: the same advice as the board', async (_what, cause, shown) => {
    socket.next = cause;
    expect((await hermesSource({ mode: 'remote', url: `https://${AT}` }))?.detail).toBe(advice(shown));
  });

  it('a failure with no advice: Tars\'s sentence, not the error\'s words', async () => {
    socket.next = Object.assign(new Error('write EPROTO 8:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' });
    expect((await hermesSource({ mode: 'remote', url: `https://${AT}` }))?.detail).toBe('Tars could not read the Hermes memory.');
  });

  it('an address that is not a URL: the Refusal\'s words, as they are', async () => {
    expect((await hermesSource({ mode: 'remote', url: 'my hermes box' }))?.detail).toBe(advice(NOT_A_URL));
  });

  it('the error\'s words go to the log', async () => {
    const port = await closedPort();
    await hermesSource({ mode: 'local', localPort: port });
    const said = [...warned.mock.calls, ...logged.mock.calls].flat().map(x => (x instanceof Error ? x.message : String(x))).join('\n');
    expect(said).toContain('ECONNREFUSED');
  });
});

describe('Settings\' sign-in: the board\'s advice, from main (11)', () => {
  const advice = (shown: string) => shown.replace(/^Error: /, '');
  const AT = 'hermes.example-company.invalid:8443';
  /** What Settings sends to sign in: the connection as typed in the form, and the credentials. */
  const signIn = async (connection: Record<string, unknown>) =>
    (await theWindowGets('hermes:signIn', { connection: { authMode: 'oauth', ...connection }, username: 'someone', password: 'hunter2' })) as { success: boolean; error?: string };

  it('nothing listening: Hermes does not answer there', async () => {
    const port = await closedPort();
    expect(await signIn({ mode: 'local', localPort: port })).toEqual({ success: false, error: advice(NOT_ANSWERING(`127.0.0.1:${port}`)) });
  });

  it.each([
    ['a host that does not resolve', Object.assign(new Error(`getaddrinfo ENOTFOUND ${AT}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }), NOT_ANSWERING(AT)],
    ['a gateway gone quiet', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), NOT_IN_TIME(AT)],
    ['a certificate the system refuses', Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), CERTIFICATE(AT)],
  ])('%s: the same advice as the board', async (_what, cause, shown) => {
    socket.next = cause;
    expect((await signIn({ mode: 'remote', url: `https://${AT}` })).error).toBe(advice(shown));
  });

  it('a failure with no advice: Tars\'s sentence, not the error\'s words', async () => {
    socket.next = Object.assign(new Error('write EPROTO 8:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' });
    expect((await signIn({ mode: 'remote', url: `https://${AT}` })).error).toBe('Tars could not sign in to Hermes.');
  });

  it('an address that is not a URL: the Refusal\'s words, as they are', async () => {
    expect((await signIn({ mode: 'remote', url: 'my hermes box' })).error).toBe(advice(NOT_A_URL));
  });

  it('the error\'s words go to the log', async () => {
    const port = await closedPort();
    await signIn({ mode: 'local', localPort: port });
    const said = [...warned.mock.calls, ...logged.mock.calls].flat().map(x => (x instanceof Error ? x.message : String(x))).join('\n');
    expect(said).toContain('ECONNREFUSED');
  });
});

describe('a Brain search\'s Hermes error: the board\'s advice, from main (12)', () => {
  const advice = (shown: string) => shown.replace(/^Error: /, '');
  const AT = 'hermes.example-company.invalid:8443';
  /** What a Brain search lists for Hermes, as memory:search and memory_search answer it. */
  async function hermesErrors(connection: Record<string, unknown>) {
    const { searchMemory } = await import('../../../electron/services/memory-hub');
    const found = await searchMemory({ query: 'deploy', settings: {}, hermes: { authMode: 'token', ...connection } as never, sources: ['hermes'] });
    return found.errors.filter(e => e.source === 'hermes').map(e => e.error);
  }

  it('nothing listening: Hermes does not answer there', async () => {
    const port = await closedPort();
    expect(await hermesErrors({ mode: 'local', localPort: port })).toEqual([advice(NOT_ANSWERING(`127.0.0.1:${port}`))]);
  });

  it.each([
    ['a host that does not resolve', Object.assign(new Error(`getaddrinfo ENOTFOUND ${AT}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }), NOT_ANSWERING(AT)],
    ['a gateway gone quiet', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), NOT_IN_TIME(AT)],
    ['a certificate the system refuses', Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), CERTIFICATE(AT)],
  ])('%s: the same advice as the board', async (_what, cause, shown) => {
    socket.next = cause;
    expect(await hermesErrors({ mode: 'remote', url: `https://${AT}` })).toEqual([advice(shown)]);
  });

  it('a failure with no advice: Tars\'s sentence, not the error\'s words', async () => {
    socket.next = Object.assign(new Error('write EPROTO 8:error:0A00010B:SSL routines:ssl3_get_record:wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' });
    expect(await hermesErrors({ mode: 'remote', url: `https://${AT}` })).toEqual(['Tars could not search the Hermes memory.']);
  });

  it('an address that is not a URL: the Refusal\'s words, as they are', async () => {
    expect(await hermesErrors({ mode: 'remote', url: 'my hermes box' })).toEqual([advice(NOT_A_URL)]);
  });

  it('the error\'s words go to the log', async () => {
    const port = await closedPort();
    await hermesErrors({ mode: 'local', localPort: port });
    const said = [...warned.mock.calls, ...logged.mock.calls].flat().map(x => (x instanceof Error ? x.message : String(x))).join('\n');
    expect(said).toContain('ECONNREFUSED');
  });
});

/** Everything the log was told, errors by their message: where a path that left the answer must be. */
const theLog = () => [...warned.mock.calls, ...logged.mock.calls].flat().map(x => (x instanceof Error ? x.message : String(x))).join('\n');
/** An empty folder where a file goes: any write of the file fails, as root too. */
const inTheWay = (at: string) => fs.mkdirSync(at, { recursive: true });
/** What inTheWay left, whatever mode a write gave it on the way (a secret file is set to 0600). */
function clear(at: string): void {
  try { fs.chmodSync(at, 0o700); } catch { /* not there */ }
  fs.rmSync(at, { recursive: true, force: true });
}

describe('saving the connection: Tars\'s sentence and a code, the path to the log (13)', () => {
  const SAVE = 'Tars could not save the Hermes connection.';
  const save = async () => (await theWindowGets('hermes:connection:save', { mode: 'local', localPort: 9119, authMode: 'token' })) as Record<string, unknown>;

  it('a folder where the file goes: the sentence and the cause in words, never the path', async () => {
    inTheWay(file);
    try {
      const answer = await save();
      // EISDIR, which Tars names since QA's F1 on #847.
      expect(answer).toEqual({ success: false, error: `${SAVE.slice(0, -1)}: it is a folder, not a file.`, code: 'not-a-file' });
      expect(JSON.stringify(answer)).not.toContain(home);
      expect(theLog()).toContain(file);
    } finally {
      clear(file);
    }
  });

  it('a private folder the system will not let Tars write: denied', async (ctx) => {
    const folder = path.dirname(file);
    fs.mkdirSync(folder, { recursive: true });
    fs.chmodSync(folder, 0o500);
    try {
      // Root writes through a 500 mode, and Windows keeps no such mode: there the save succeeds, and this case has nothing to say.
      let writable = true;
      try { fs.writeFileSync(path.join(folder, 'probe'), ''); fs.rmSync(path.join(folder, 'probe')); } catch { writable = false; }
      if (writable) ctx.skip();
      const answer = await save();
      expect(answer).toEqual({ success: false, error: 'Tars could not save the Hermes connection: the system did not allow it.', code: 'denied' });
      expect(theLog()).toContain(folder);
    } finally {
      fs.chmodSync(folder, 0o700);
    }
  });
});

describe('the Hermes gateways: Tars\'s own sentences word for word, a machine error in Tars\'s words (14)', () => {
  type Answer = { success: boolean; error?: string; code?: string };
  const call = async (channel: string, params: unknown) => (await theWindowGets(channel, params)) as Answer;
  const ID = 'gw-abc123';
  async function files() {
    const { HERMES_GATEWAYS_FILE, HERMES_WEBHOOK_SECRET_FILE } = await import('../../../electron/constants');
    return { registry: HERMES_GATEWAYS_FILE, secretOf: (id: string) => path.join(path.dirname(HERMES_WEBHOOK_SECRET_FILE), `hermes-webhook-${id}.secret`) };
  }
  /** A gateway the registry has, without the dialog adding one opens. */
  async function registered() {
    const { registry } = await files();
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, JSON.stringify({ gateways: [{ id: ID, label: 'VPS', projects: [] }] }), { mode: 0o600 });
  }
  afterEach(async () => {
    const { registry, secretOf } = await files();
    clear(registry);
    clear(secretOf(ID));
  });

  it.each([
    ['hermes:gateways:add', { label: '' }, 'A gateway is added with a name.'],
    ['hermes:gateways:rotate', { id: 'gw-ffffff' }, 'There is no such gateway.'],
    ['hermes:gateways:copySecret', { id: 'gw-ffffff' }, 'There is no such gateway.'],
    ['hermes:gateways:setProjects', { id: 'gw-ffffff', projects: ['/work/alpha'] }, 'There is no such gateway.'],
    ['hermes:gateways:setProjects', { id: ID, projects: ['work/alpha'] }, 'A gateway reaches projects named by their absolute paths.'],
    ['hermes:gateways:rotate', { id: '../../.ssh/id_ed25519' }, 'Not a gateway: an id is "default" or "gw-" and 6 hex.'],
  ])('%s %j: Tars\'s own sentence, word for word', async (channel, params, sentence) => {
    expect(await call(channel, params)).toEqual({ success: false, error: sentence });
  });

  it('adding one, the registry cannot be written: Tars\'s sentence, the path to the log', async () => {
    const { registry } = await files();
    inTheWay(registry);
    const answer = await call('hermes:gateways:add', { label: 'VPS' });
    expect(answer).toEqual({ success: false, error: 'Tars could not add the gateway: it is a folder, not a file.', code: 'not-a-file' });
    expect(theLog()).toContain(registry);
  });

  it('its projects, the registry cannot be written: Tars\'s sentence, the path to the log', async () => {
    const { registry } = await files();
    inTheWay(registry);
    const answer = await call('hermes:gateways:setProjects', { id: 'default', projects: ['/work/alpha'] });
    expect(answer).toEqual({ success: false, error: 'Tars could not save the gateway\'s projects: it is a folder, not a file.', code: 'not-a-file' });
    expect(theLog()).toContain(registry);
  });

  it.each([
    ['hermes:gateways:rotate', 'Tars could not give the gateway a new secret.'],
    ['hermes:gateways:copySecret', 'Tars could not copy the gateway\'s secret.'],
  ])('%s, its secret cannot be written: Tars\'s sentence, the path to the log', async (channel, sentence) => {
    await registered();
    const { secretOf } = await files();
    inTheWay(secretOf(ID));
    const answer = await call(channel, { id: ID });
    expect(answer).toEqual({ success: false, error: `${sentence.slice(0, -1)}: it is a folder, not a file.`, code: 'not-a-file' });
    expect(JSON.stringify(answer)).not.toContain(home);
    expect(theLog()).toContain(secretOf(ID));
  });
});
