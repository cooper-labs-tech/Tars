import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * update_agent never widens an agent's permission mode (2.0.7).
 *
 * POST /api/agents/:id/update, what update_agent calls, took any of Tars's four modes from the project's orchestrator
 * and from Tars's own pass: a worker the user set to normal could be put in bypass by its orchestrator, and its next
 * session ran so. A session's start already refused a wider mode, whoever asked (modeRefusal: /start, /dispatch, a
 * Hermes gateway's message, the Audit's NOW-3 of 2.0.4); the setting those sessions read from did not. Found on
 * 2026-12-08, reading the route for the T3 Code roadmap. Widening stays the user's, in the window (agent:update).
 *
 * The real API server, its real routes and the real token registry: the orchestrator calls with the token Tars mints
 * for its process, and Tars's own pass is the one the super chat presents.
 *
 * How it fails, written before the fix (2026-12-08):
 * 1. The project's orchestrator, with its own token, raises a worker's mode through the route (normal to auto, normal
 *    to bypass, plan to normal, auto to bypass): taken (200), written, and the worker's next session runs wider.
 * 2. Tars's own pass (the super chat) raises it the same way: a conversation widens what the user set.
 * 3. A worker whose record names no mode but skipPermissions, read as auto at its launch (levelOf), is raised to
 *    bypass because the check reads the raw field, or narrowed to normal is refused.
 * 4. A refused widening writes part of the call: the model or the name sent with it is taken, or agents.json changes.
 * 5. A narrower mode, or the same one, is refused: the orchestrator may still lower a worker's mode (bypass to auto,
 *    auto to normal, normal to plan) or name the one it has.
 * 6. The refusal is not a 403, or does not say the agent's mode and that the user widens it in Tars: the caller would
 *    retry instead of asking.
 * 7. The window's own path (agent:update, core/agent-update.ts) loses the widening: the user widens from the Agents page.
 * 8. A mode that is none of Tars's four no longer answers 400.
 *
 * Added the same evening, at the orchestrator's ask that the fix hold for every CLI Tars runs (written after the fix,
 * shown red on main's code):
 * 9. The rule holds for one provider and not another: a worker on codex, gemini, grok, opencode, pi, qwen-code, amp or
 *    an API-key provider is widened while a claude worker is not. Each maps Tars's four modes to its own flags, or to
 *    none, but the mode the route keeps is Tars's, whatever the provider.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-widen-'));
let port = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: picked } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(picked));
    });
  });
}

vi.mock('../../../electron/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/constants')>();
  return {
    ...actual,
    get API_PORT() { return port; },
    DATA_DIR: tmp,
    dataPath: (...segments: string[]) => path.join(tmp, ...segments),
    AGENTS_FILE: path.join(tmp, 'agents.json'),
    APP_SETTINGS_FILE: path.join(tmp, 'app-settings.json'),
    KANBAN_FILE: path.join(tmp, 'kanban-tasks.json'),
    TELEGRAM_DOWNLOADS_DIR: path.join(tmp, 'telegram-downloads'),
    VAULT_DIR: path.join(tmp, 'vault'),
    VAULT_DB_FILE: path.join(tmp, 'vault.db'),
    API_TOKEN_FILE: path.join(tmp, 'api-token'),
    BUS_FILE: path.join(tmp, 'bus.json'),
  };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

import type { AgentStatus } from '../../../electron/types';

// The launch these touch is darwin and linux's; on a Windows host they read it as linux.
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

let api: typeof import('../../../electron/services/api-server');
let agents: typeof import('../../../electron/core/agent-manager')['agents'];
let tokens: typeof import('../../../electron/core/agent-tokens');
let updateAgent: typeof import('../../../electron/core/agent-update')['updateAgent'];

const PROJECT = '/projects/alpha';
let leadToken = '';

function put(id: string, fields: Partial<AgentStatus>): AgentStatus {
  const agent = {
    id, name: id, status: 'idle', provider: 'claude', projectPath: PROJECT, skills: [], output: [],
    lastActivity: new Date().toISOString(), role: 'worker', ...fields,
  } as AgentStatus;
  agents.set(id, agent);
  return agent;
}

function call(pathname: string, token: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : {} }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}
const update = (id: string, body: Record<string, unknown>, token = leadToken) => call(`/api/agents/${id}/update`, token, body);

/** The record as agents.json would hold it, without what a clock moves. */
const recordOf = (id: string) => JSON.parse(JSON.stringify({ ...agents.get(id)!, lastActivity: undefined }));
const agentsFile = () => (fs.existsSync(path.join(tmp, 'agents.json')) ? fs.readFileSync(path.join(tmp, 'agents.json'), 'utf8') : '');

// The first import compiles the API server's module graph: as in api-who-may-drive-an-agent.test.ts, 120 s.
beforeAll(async () => {
  port = await freePort();
  api = await import('../../../electron/services/api-server');
  ({ agents } = await import('../../../electron/core/agent-manager'));
  tokens = await import('../../../electron/core/agent-tokens');
  ({ updateAgent } = await import('../../../electron/core/agent-update'));
  api.startApiServer(
    null, { notificationsEnabled: false } as never, () => null, null, null,
    () => {}, () => {}, async () => 'pty', () => ({ notificationsEnabled: false } as never),
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`never listened: ${api.getApiServerState().phase}`)), 5000);
    const check = () => {
      if (api.getApiServerState().phase !== 'listening') return;
      clearTimeout(timer);
      api.apiServerEmitter.off('state', check);
      resolve();
    };
    api.apiServerEmitter.on('state', check);
    check();
  });
}, 120_000);

afterAll(() => {
  api.stopApiServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  agents.clear();
  put('lead', { name: 'Lead', role: 'orchestrator', permissionMode: 'bypass' });
  put('w-plan', { permissionMode: 'plan' });
  put('w-normal', { permissionMode: 'normal' });
  put('w-auto', { permissionMode: 'auto' });
  put('w-bypass', { permissionMode: 'bypass' });
  // An older record: no mode, skipPermissions, which its launch reads as auto (core/permission-ceiling.ts levelOf).
  put('w-legacy', { permissionMode: undefined, skipPermissions: true } as Partial<AgentStatus>);
  leadToken = tokens.mintAgentToken('lead');
});

describe('the orchestrator, with its own token, never widens a worker\'s mode', () => {
  it('1. refuses normal to auto, normal to bypass, plan to normal and auto to bypass, and writes nothing', async () => {
    for (const [id, asked] of [['w-normal', 'auto'], ['w-normal', 'bypass'], ['w-plan', 'normal'], ['w-auto', 'bypass']] as const) {
      const before = recordOf(id);
      const file = agentsFile();
      const { status } = await update(id, { permissionMode: asked });
      expect(status, `${id} to ${asked}`).toBe(403);
      expect(recordOf(id), `${id} to ${asked}`).toEqual(before);
      expect(agentsFile(), `${id} to ${asked}`).toBe(file);
    }
  });

  it('3. reads a record with no mode but skipPermissions as auto: bypass refused, auto (its own) and normal taken', async () => {
    const before = recordOf('w-legacy');
    expect((await update('w-legacy', { permissionMode: 'bypass' })).status).toBe(403);
    expect(recordOf('w-legacy')).toEqual(before);
    expect((await update('w-legacy', { permissionMode: 'auto' })).status).toBe(200);
    expect(agents.get('w-legacy')!.permissionMode).toBe('auto');
    put('w-legacy', { permissionMode: undefined, skipPermissions: true } as Partial<AgentStatus>);
    expect((await update('w-legacy', { permissionMode: 'normal' })).status).toBe(200);
    expect(agents.get('w-legacy')!.permissionMode).toBe('normal');
  });

  it('4. takes nothing of a refused call: the model and the name sent with the wider mode stay as they were', async () => {
    const before = recordOf('w-normal');
    const { status } = await update('w-normal', { permissionMode: 'bypass', model: 'opus', name: 'Renamed' });
    expect(status).toBe(403);
    expect(recordOf('w-normal')).toEqual(before);
  });

  it('5. takes a narrower mode, and the same one', async () => {
    for (const [id, asked] of [['w-bypass', 'auto'], ['w-auto', 'normal'], ['w-normal', 'plan'], ['w-plan', 'plan']] as const) {
      const { status, body } = await update(id, { permissionMode: asked });
      expect(status, `${id} to ${asked}: ${JSON.stringify(body)}`).toBe(200);
      expect(agents.get(id)!.permissionMode, `${id} to ${asked}`).toBe(asked);
    }
  });

  it('6. answers 403 with the agent\'s mode, the one asked, and that the user widens it in Tars', async () => {
    const { status, body } = await update('w-normal', { permissionMode: 'bypass' });
    expect(status).toBe(403);
    const error = String(body.error);
    expect(error).toMatch(/\bnormal\b/);
    expect(error).toMatch(/\bbypass\b/);
    expect(error).toMatch(/narrow/);
    expect(error).toMatch(/in Tars/);
  });
});

describe('Tars\'s own pass, the super chat\'s, never widens one either', () => {
  it('2. refuses normal to bypass and writes nothing, and still narrows', async () => {
    const before = recordOf('w-normal');
    expect((await update('w-normal', { permissionMode: 'bypass' }, tokens.internalToken())).status).toBe(403);
    expect(recordOf('w-normal')).toEqual(before);
    expect((await update('w-auto', { permissionMode: 'normal' }, tokens.internalToken())).status).toBe(200);
    expect(agents.get('w-auto')!.permissionMode).toBe('normal');
  });
});

describe('the rule is Tars\'s, the same for every provider of the registry', () => {
  it('9. refuses normal to auto and to bypass for a worker on each provider, and still narrows it', async () => {
    const { getAllProviders } = await import('../../../electron/providers');
    const ids = getAllProviders().map(p => p.id);
    for (const cli of ['claude', 'codex', 'gemini', 'grok', 'opencode', 'pi', 'qwen-code', 'amp', 'openrouter']) {
      expect(ids, `the registry has ${cli}`).toContain(cli);
    }
    for (const provider of ids) {
      const id = `w-${provider}`;
      put(id, { provider, permissionMode: 'normal' });
      for (const asked of ['auto', 'bypass']) {
        const before = recordOf(id);
        const { status } = await update(id, { permissionMode: asked });
        expect(status, `${provider}: normal to ${asked}`).toBe(403);
        expect(recordOf(id), `${provider}: normal to ${asked}`).toEqual(before);
      }
      put(id, { provider, permissionMode: 'bypass' });
      const { status, body } = await update(id, { permissionMode: 'normal' });
      expect(status, `${provider}: bypass to normal: ${JSON.stringify(body)}`).toBe(200);
      expect(agents.get(id)!.permissionMode, `${provider}: bypass to normal`).toBe('normal');
    }
  });
});

describe('what stays as it was', () => {
  it('7. the window\'s path widens: agent:update\'s updateAgent takes normal to bypass', async () => {
    const result = await updateAgent({ id: 'w-normal', permissionMode: 'bypass' });
    expect(result.success, JSON.stringify(result)).toBe(true);
    expect(agents.get('w-normal')!.permissionMode).toBe('bypass');
  });

  it('8. a mode that is none of the four is still a 400', async () => {
    const before = recordOf('w-normal');
    const { status } = await update('w-normal', { permissionMode: 'yolo' });
    expect(status).toBe(400);
    expect(recordOf('w-normal')).toEqual(before);
  });
});
