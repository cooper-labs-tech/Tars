import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sid } from '../../fixtures/session-id';

/**
 * A load agent as a caller of Tars's API (the load-window sandbox plan's C3, § 5; written before the code). A load
 * session's terminal holds its agent's own token (CLAUDE_MGR_API_TOKEN), which its hooks present, and the sandbox will
 * open Tars's API port to it. The token named the agent on every route, so a session could reach any route an agent
 * may: attach a file to the vault (E3, measured on the first plan's bench), read the fleet, message another agent.
 *
 * How it fails:
 *  L1. A load agent's token opens a route that is not a hook route: the vault's attach (E3), the agents' listing, a
 *      message to another agent; each must be 403 `load_agent`, decided where the caller is resolved, before any route
 *      runs.
 *  L2. Its own hook routes stop taking it: its status lifecycle (`/api/hooks/*`, for itself).
 *  L3. Another agent's token, the shared token or Tars's own pass are refused as a load agent's.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-load-caller-'));
const privateTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-load-caller-private-'));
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
    VAULT_DIR: path.join(tmp, 'vault'),
    VAULT_DB_FILE: path.join(tmp, 'vault.db'),
    API_TOKEN_FILE: path.join(tmp, 'api-token'),
    BUS_FILE: path.join(tmp, 'bus.json'),
    HERMES_WEBHOOK_SECRET_FILE: path.join(privateTmp, 'hermes-webhook-secret'),
    HERMES_WEBHOOK_SECRET_LEGACY_FILE: path.join(tmp, 'hermes-webhook-secret'),
    HERMES_GATEWAYS_FILE: path.join(privateTmp, 'hermes-gateways.json'),
  };
});
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

import type { AgentStatus } from '../../../electron/types';

let api: typeof import('../../../electron/services/api-server');
let agents: typeof import('../../../electron/core/agent-manager')['agents'];
let tokens: typeof import('../../../electron/core/agent-tokens');
let sharedToken = '';
let loadToken = '';
let workToken = '';

const LOAD = { id: 'load-1', projectPath: '/projects/atlas', load: true };
const WORK = { id: 'work-1', projectPath: '/projects/atlas' };

function putAgent(a: { id: string; projectPath: string; load?: boolean }): void {
  agents.set(a.id, {
    ...a, name: a.id, status: 'idle', provider: 'codex', skills: [], output: [], lastActivity: new Date().toISOString(),
  } as AgentStatus);
}

function call(method: string, pathname: string, token: string, body?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { authorization: `Bearer ${token}`, ...(payload ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { let parsed: Record<string, unknown> = {}; try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; } resolve({ status: res.statusCode ?? 0, body: parsed }); });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeAll(async () => {
  port = await freePort();
  api = await import('../../../electron/services/api-server');
  ({ agents } = await import('../../../electron/core/agent-manager'));
  tokens = await import('../../../electron/core/agent-tokens');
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
  sharedToken = api.getApiToken();
}, 120_000);

afterAll(() => {
  api.stopApiServer();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(privateTmp, { recursive: true, force: true });
});

beforeEach(() => {
  agents.clear();
  putAgent(LOAD);
  putAgent(WORK);
  loadToken = tokens.mintAgentToken(LOAD.id);
  workToken = tokens.mintAgentToken(WORK.id);
});

describe('a load agent as a caller (C3)', () => {
  it('L1: its token opens no route but its hooks: the vault\'s attach, the fleet, a message, all 403 load_agent', async () => {
    for (const [method, route, body] of [
      ['POST', '/api/vault/documents/doc-1/attach', { file_path: path.join(tmp, 'agents.json') }],
      ['GET', '/api/agents', undefined],
      ['POST', `/api/agents/${WORK.id}/message`, { message: 'hello' }],
    ] as Array<[string, string, Record<string, unknown> | undefined]>) {
      const r = await call(method, route, loadToken, body);
      expect(r.status, `${method} ${route}`).toBe(403);
      expect(r.body.error, `${method} ${route}`).toBe('load_agent');
    }
  });

  it('L2: its own hook route still takes it', async () => {
    const r = await call('POST', '/api/hooks/status', loadToken, { agent_id: LOAD.id, session_id: sid('sess-load'), status: 'idle', source: 'startup' });
    expect(r.status).toBe(200);
    expect(agents.get(LOAD.id)!.currentSessionId).toBe(sid('sess-load'));
  });

  it('L3: another agent\'s token, the shared token and Tars\'s own pass are not refused as a load agent\'s', async () => {
    const attach = await call('POST', '/api/vault/documents/doc-1/attach', workToken, { file_path: path.join(tmp, 'agents.json') });
    expect(attach.body.error).not.toBe('load_agent');
    expect((await call('GET', '/api/agents', sharedToken)).status).toBe(200);
    expect((await call('GET', '/api/agents', tokens.internalToken())).status).toBe(200);
    expect((await call('GET', '/api/agents', workToken)).status).toBe(200);
  });
});
