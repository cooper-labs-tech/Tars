import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * What agents read when a memory backend, the loopback or a project's folder fails: the cause in Tars's words
 * (answerError, electron/utils/answer-error.ts), never the error's text, and the error in the log.
 *
 * How it fails, written before the code:
 * 1. A memory backend over MCP (services/mcp-http-client.ts) that refuses a call with a JSON-RPC error: its message,
 *    the server's own text (a path of the server's, a token it echoes), reaches the probe's error, an agent's
 *    memory_search and memory_write, and the Brain page, where Tars's sentence must stand and the server's text go to
 *    the log. Or, over-corrected, Tars's own sentences are lost: a refused token keeps "not authorised (check the
 *    token)", a body that does not parse keeps "unreadable response", a tool that fails names the tool.
 * 2. A backend that answers a failure status: the status's number is all it says, where answerStatus has words for
 *    it, and the body (which can echo a key) is read nowhere. The body must reach the log only.
 * 3. A backend that cannot be reached (nothing listens, or no answer in time): fetch's error text (`fetch failed`,
 *    `connect ECONNREFUSED 127.0.0.1:port`, `The operation was aborted due to timeout`) reaches the probe, the search
 *    and the write, where each must say, in Tars's words, which backend Tars could not talk to and the cause. Amended
 *    after the code, with 7: it had each say what Tars could not do.
 * 4. A note written into an Obsidian vault, or into a project's own memory, that fails on the file system: the fs
 *    error's message (the vault's path, the home's) reaches the agent, where the cause in words must.
 * 5. The super chat handing a message to an agent over the loopback (services/overseer-gate.ts) when nothing answers
 *    there: the socket error's text (`connect ECONNREFUSED 127.0.0.1:31415`) reaches the Chat's action card and the
 *    Hermes prompt, where the cause in words must. Or, over-corrected, the local API's own refusal (its `error`,
 *    already Tars's words) is lost.
 * 6. A project's folder Tars cannot make (utils/project-files.ts, ensureProjectFiles): the why that an agent's
 *    identity and tars_guide write into its prompt holds the fs error's message (a file of its own, its code), where
 *    it must say the cause in words, in a clause that fits the parentheses it is written into. The folder's own path
 *    stays: it is the agent's folder, which the same prompt names whenever it exists (start-without-task-guide.test.ts
 *    and project-files.test.ts 11 pin it). Amended after the code, which had taken the path out too.
 * 7. A backend that is off, too slow, or whose certificate is refused: that is the user's state, not a fault of
 *    Tars's, yet every call (the probe, an agent's search and its write) logs fetch's failure at error level, which the
 *    error reports take: one report per call for one stopped server. It must be a refusal in words, logged at warn
 *    with the error whole. Or, over-corrected, a failure that is none of these, a fault, is no longer logged at error.
 *    Written after the code.
 *
 * Planted: an MCP server on the loopback, which answers each case as it is told to; fs failing at one path with an
 * error naming a file under ~/.tars-private; the local API's port with nothing listening on it.
 */

const h = vi.hoisted(() => ({
  plant: null as null | { call: 'mkdirSync' | 'writeFileSync'; endsWith: string; err: unknown },
  apiPort: 0,
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  /** `name`, which throws what the case planted when its first argument ends with the planted path. */
  const failing = (name: 'mkdirSync' | 'writeFileSync') => (...args: unknown[]) => {
    const p = h.plant;
    if (p && p.call === name && String(args[0]).endsWith(p.endsWith)) throw p.err;
    return (actual[name] as (...a: unknown[]) => unknown)(...args);
  };
  const mocked = { ...actual, mkdirSync: failing('mkdirSync'), writeFileSync: failing('writeFileSync') };
  return { ...mocked, default: mocked };
});
vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/constants')>();
  return { ...actual, get API_PORT() { return h.apiPort; } };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.6' },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));

import { probeMcpEndpoint } from '../../../electron/services/mcp-http-client';
import { searchMemory, writeMemory, writeProjectMemory, type MemorySettings } from '../../../electron/services/memory-hub';
import { sendToAgent } from '../../../electron/services/overseer-gate';
import { ensureProjectFiles, projectFilesDir } from '../../../electron/utils/project-files';
import { agents } from '../../../electron/core/agent-manager';
import type { AgentStatus } from '../../../electron/types';

const SECRET_FILE = path.join(os.homedir(), '.tars-private', 'settings-secrets.json');
const PLANTED_KEY = 'sk-live-0123456789PLANTED';
const DENIED = 'the system did not allow it';
const OFFLINE = 'the server could not be reached';
/** An error as fs throws it on a file under the home. */
const errno = (code: string, syscall = 'mkdir') => Object.assign(
  new Error(`${code}: it failed, ${syscall} '${SECRET_FILE}'`), { code, errno: -13, syscall, path: SECRET_FILE });

/** Nothing an agent must not read: the home, a code, a name of an error, the planted key, a socket's address. */
function holdsNone(text: string | undefined): void {
  const t = text ?? '';
  expect(t).not.toContain(os.homedir());
  expect(t).not.toContain(PLANTED_KEY);
  expect(t).not.toMatch(/\bE[A-Z]{2,}\b|Error\b|fetch failed|127\.0\.0\.1|tars-private/);
}

let warned: ReturnType<typeof vi.spyOn>;
let errored: ReturnType<typeof vi.spyOn>;
const logged = () => [...warned.mock.calls, ...errored.mock.calls].flat()
  .map(v => (v instanceof Error ? `${v.name}: ${v.message} ${String((v as { cause?: unknown }).cause ?? '')}` : String(v))).join('\n');

beforeEach(() => {
  h.plant = null;
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  h.plant = null;
  vi.restoreAllMocks();
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

type Mode = 'rpc-error' | 'denied' | 'unreadable' | 'status' | 'tool-fails';

describe('a memory backend over MCP', () => {
  const mcp = { mode: 'rpc-error' as Mode };
  let server: http.Server;
  let url = '';
  const settings = (at = url): MemorySettings => ({ memoryGbrainEnabled: true, memoryGbrainMcpUrl: at, memoryGbrainAuthToken: 'tok' });
  const endpoint = (at = url) => ({ url: at, token: 'tok', label: 'gbrain' });
  /** What the probe, an agent's search and an agent's write say. */
  const told = async (at = url) => ({
    probe: (await probeMcpEndpoint(endpoint(at))).error,
    search: (await searchMemory({ query: 'deploy', settings: settings(at), sources: ['gbrain'] })).errors[0]?.error,
    write: (await writeMemory({ content: 'remember this', targets: ['gbrain'], projectPath: path.join(os.homedir(), 'p'), settings: settings(at) }))[0]?.error,
  });

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const json = (body: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (mcp.mode === 'denied') { res.writeHead(401); res.end(`bad token ${PLANTED_KEY}`); return; }
        if (mcp.mode === 'status') { res.writeHead(500); res.end(`internal error reading ${SECRET_FILE} with ${PLANTED_KEY}`); return; }
        if (mcp.mode === 'unreadable') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<html>${PLANTED_KEY}</html>`); return; }
        const msg = JSON.parse(raw || '{}') as { id?: number; method?: string };
        if (msg.id === undefined) { res.writeHead(202); res.end(); return; }
        if (msg.method === 'initialize') return json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {} } });
        if (mcp.mode === 'rpc-error') return json({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `cannot open ${SECRET_FILE}: ${PLANTED_KEY}` } });
        if (msg.method === 'tools/list') {
          return json({ jsonrpc: '2.0', id: msg.id, result: { tools: [
            { name: 'search_memory', inputSchema: { properties: { query: {} } } },
            { name: 'add_memory', inputSchema: { properties: { content: {} } } },
          ] } });
        }
        return json({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `failed at ${SECRET_FILE}` }] } });
      });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/mcp`;
  });
  afterAll(async () => {
    await new Promise<void>(r => server.close(() => r()));
  });

  it("1. a JSON-RPC error: Tars's sentence, the server's text in the log only", async () => {
    mcp.mode = 'rpc-error';
    const { probe, search, write } = await told();
    expect({ probe, search, write }).toEqual({ probe: 'gbrain refused tools/list', search: 'gbrain refused tools/list', write: 'gbrain refused tools/list' });
    for (const text of [probe, search, write]) holdsNone(text);
    expect(logged()).toContain(PLANTED_KEY);
  });

  it("1. Tars's own sentences kept: a refused token, a body that does not parse, a tool that fails", async () => {
    mcp.mode = 'denied';
    expect(await told()).toEqual({
      probe: 'gbrain: not authorised (check the token)', search: 'gbrain: not authorised (check the token)', write: 'gbrain: not authorised (check the token)',
    });
    mcp.mode = 'unreadable';
    expect((await told()).probe).toBe('gbrain: unreadable response');
    mcp.mode = 'tool-fails';
    expect((await told()).write).toBe('gbrain: tool add_memory failed');
  });

  it('2. a failure status: its words, the body in the log only', async () => {
    mcp.mode = 'status';
    const { probe, search, write } = await told();
    const said = 'gbrain could not answer: the service failed on its side.';
    expect({ probe, search, write }).toEqual({ probe: said, search: said, write: said });
    expect(logged()).toContain(PLANTED_KEY);
  });

  /** What Tars says of a backend it could not talk to. */
  const unreached = (why: string) => `Tars could not talk to gbrain: ${why}.`;

  it('3. nothing listening: the backend Tars could not talk to, and the cause in words', async () => {
    const closed = `http://127.0.0.1:${await freePort()}/mcp`;
    const { probe, search, write } = await told(closed);
    expect({ probe, search, write }).toEqual({ probe: unreached(OFFLINE), search: unreached(OFFLINE), write: unreached(OFFLINE) });
    for (const text of [probe, search, write]) holdsNone(text);
    expect(logged()).toMatch(/ECONNREFUSED/);
  });

  /** fetch failing as it does, planted: every call meets it before any socket. */
  const fetchFails = (err: unknown) => vi.spyOn(globalThis, 'fetch').mockRejectedValue(err);
  const NOWHERE = 'http://127.0.0.1:9/mcp';

  it('7. a backend off, too slow, or refusing its certificate: a refusal in words at warn, no error report', async () => {
    const closed = `http://127.0.0.1:${await freePort()}/mcp`;
    expect(await told(closed)).toEqual({ probe: unreached(OFFLINE), search: unreached(OFFLINE), write: unreached(OFFLINE) });
    expect(logged()).toMatch(/ECONNREFUSED/);

    const slow = 'it took too long to answer';
    fetchFails(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    expect(await told(NOWHERE)).toEqual({ probe: unreached(slow), search: unreached(slow), write: unreached(slow) });
    expect(logged()).toContain('aborted due to timeout');

    const refused = "the server's certificate was refused";
    fetchFails(new TypeError('fetch failed', { cause: Object.assign(new Error(`certificate has expired, ${PLANTED_KEY}`), { code: 'CERT_HAS_EXPIRED' }) }));
    const tls = await told(NOWHERE);
    expect(tls).toEqual({ probe: unreached(refused), search: unreached(refused), write: unreached(refused) });
    for (const text of Object.values(tls)) holdsNone(text);
    expect(logged()).toContain('certificate has expired');

    expect(errored, 'no error report for a backend the user left off').not.toHaveBeenCalled();
  });

  it('7. a failure that is none of these is still a fault, logged at error', async () => {
    fetchFails(new TypeError('fetch failed', { cause: new Error('a fault of its own') }));
    expect((await told(NOWHERE)).search).toBe('Tars could not search the gbrain memory.');
    expect(errored).toHaveBeenCalled();
  });
});

describe('a note written on the file system', () => {
  let root: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-agents-read-')));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("4. an Obsidian vault, and a project's memory: the cause in words, no path", async () => {
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault);
    h.plant = { call: 'mkdirSync', endsWith: `${path.sep}Tars`, err: errno('EACCES') };
    const [note] = await writeMemory({ content: 'remember this', targets: ['obsidian'], projectPath: path.join(root, 'p'), settings: { obsidianVaultPaths: [vault] } });
    expect(note).toMatchObject({ target: 'obsidian', success: false, error: `The note could not be written into the Obsidian vault: ${DENIED}.` });
    holdsNone(note.error);

    h.plant = { call: 'writeFileSync', endsWith: `${path.sep}MEMORY.md`, err: errno('EACCES', 'open') };
    const written = writeProjectMemory(path.join(root, 'harbor'), 'remember this');
    expect(written).toEqual({ success: false, error: `The note could not be written into the project's memory: ${DENIED}.` });
    holdsNone(written.error);
    expect(logged()).toContain(SECRET_FILE);
  });
});

describe('a message handed to an agent over the loopback', () => {
  const put = () => agents.set('a-builder', {
    id: 'a-builder', name: 'Builder', status: 'idle', projectPath: path.join(os.homedir(), 'harbor'), skills: [], output: [], lastActivity: '',
  } as unknown as AgentStatus);

  beforeEach(async () => {
    h.apiPort = await freePort();
    put();
  });
  afterEach(() => {
    agents.delete('a-builder');
  });

  it('5. nothing listening: the cause in words', async () => {
    const sent = await sendToAgent('a-builder', 'ship it');
    expect(sent).toEqual({ success: false, error: `Tars could not hand the message to Builder: ${OFFLINE}.` });
    holdsNone(sent.error);
    expect(logged()).toMatch(/ECONNREFUSED/);
  });

  it("5. the local API's own refusal, as it says it", async () => {
    const refusal = 'Builder is busy on a task another agent asked for';
    const api = http.createServer((_req, res) => { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: refusal })); });
    await new Promise<void>(r => api.listen(h.apiPort, '127.0.0.1', r));
    try {
      expect(await sendToAgent('a-builder', 'ship it')).toEqual({ success: false, error: refusal });
    } finally {
      await new Promise<void>(r => api.close(() => r()));
    }
  });
});

describe("a project's folder that cannot be made", () => {
  it('6. the why is a clause: the folder, and the cause in words', () => {
    h.plant = { call: 'mkdirSync', endsWith: `${path.sep}reports`, err: errno('EACCES') };
    const project = path.join(os.homedir(), 'projects', 'harbor');
    const folder = ensureProjectFiles(project);
    expect(folder).toEqual({ dir: null, why: `${projectFilesDir(project)} could not be made: ${DENIED}` });
    expect(folder.why).not.toContain(SECRET_FILE);
    expect(logged()).toContain(SECRET_FILE);
  });
});
