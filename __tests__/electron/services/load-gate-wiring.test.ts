import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The endpoint proxy listens on a port of a real Tars (API_PORT + 2): never started here.
vi.mock('../../../electron/services/endpoint-proxy', () => ({ startEndpointProxy: () => ({ close: () => {} }), stopEndpointProxy: () => {} }));

import * as runtime from '../../../electron/services/traces-runtime';
import { piFoldersOf } from '../../../electron/services/load-session';
import { ENDPOINT_PROXY_PORT } from '../../../electron/constants';

/**
 * A load session reaches the endpoint through its arrival's gate (services/load-gate.ts), since its sandbox opens the
 * gate's port and not the endpoint proxy's: its harness is pointed at `http://127.0.0.1:<gate>/v1`, and the gate asks
 * the traces runtime whose endpoint session a token opened.
 *
 * How it fails, written before the code:
 *  W1. A load agent's harness is pointed at the endpoint proxy rather than its gate: codex's base_url, qwen-code's
 *      OPENAI_BASE_URL, opencode's baseURL, pi's provider in its models.json.
 *  W2. A load agent with no gate (no arrival prepared) gets a launch on an endpoint, or a token for one.
 *  W3. Another agent's harness is pointed anywhere but the endpoint proxy.
 *  W4. An endpoint session's token does not name its agent (endpointTokenAgent), a closed session's still does, or a
 *      token never minted names one.
 */

const GATE = 41002;
const ATGATE = `http://127.0.0.1:${GATE}/v1`;
const project = '/work/demo';
const endpoint = { id: 'ep-0a0b0c', name: 'Stand-in', baseUrl: 'http://127.0.0.1:1/v1', approved: true, approvedBaseUrl: 'http://127.0.0.1:1/v1', allowTraces: true, models: ['open-coder-1'] };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-load-gate-wiring-'));
  const agentOf = (id: string, provider: string, over: Record<string, unknown> = {}) => [id, { id, name: id, projectPath: project, provider, model: 'open-coder-1', endpointId: endpoint.id, status: 'running', ...over }] as const;
  const wt = (n: string) => path.join(dir, n);
  const agents = new Map<string, Record<string, unknown>>([
    agentOf('load-codex', 'codex', { load: true, loadGatePort: GATE, worktreePath: wt('a') }),
    agentOf('load-qwen', 'qwen-code', { load: true, loadGatePort: GATE, worktreePath: wt('b') }),
    agentOf('load-opencode', 'opencode', { load: true, loadGatePort: GATE, worktreePath: wt('c') }),
    agentOf('load-pi', 'pi', { load: true, loadGatePort: GATE, worktreePath: wt('d') }),
    agentOf('load-nogate', 'codex', { load: true, worktreePath: wt('e') }),
    agentOf('work-codex', 'codex'),
  ]);
  const settings = { inferenceEndpoints: [endpoint], traces: { projects: [], capBytes: 1024 ** 3, retentionDays: 30, pairs: [] } };
  runtime.configureTraces({ getSettings: () => settings as never, setSettings: () => {}, writeSettings: () => {}, getAgent: (id) => agents.get(id) as never, emit: () => {} });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const baseUrlArg = (args: string[]) => args.find(a => a.includes('.base_url='));

describe('a load session\'s endpoint, through its gate', () => {
  it('W1: codex, qwen-code, opencode and pi pointed at the gate, never at the endpoint proxy', () => {
    const codex = runtime.endpointLaunchForAgent('load-codex', 'codex')!;
    expect(baseUrlArg(codex.args)).toBe(`model_providers.tars-endpoint.base_url="${ATGATE}"`);
    const qwen = runtime.endpointLaunchForAgent('load-qwen', 'qwen-code')!;
    expect(qwen.env.OPENAI_BASE_URL).toBe(ATGATE);
    const opencode = runtime.endpointLaunchForAgent('load-opencode', 'opencode')!;
    expect(JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT).provider['tars-endpoint'].options.baseURL).toBe(ATGATE);
    expect(runtime.endpointLaunchForAgent('load-pi', 'pi')).not.toBeNull();
    const pi = JSON.parse(fs.readFileSync(path.join(piFoldersOf({ id: 'load-pi', load: true, worktreePath: path.join(dir, 'd') }).agentDir, 'models.json'), 'utf8'));
    expect(pi.providers['tars-endpoint'].baseUrl).toBe(ATGATE);
    for (const l of [codex, qwen, opencode]) expect(JSON.stringify(l)).not.toContain(`:${ENDPOINT_PROXY_PORT}`);
  });

  it('W2: a load agent with no gate gets no launch and no token', () => {
    expect(runtime.endpointLaunchForAgent('load-nogate', 'codex')).toBeNull();
    const s = runtime.openEndpointSession('load-nogate');
    expect(s).toEqual({ env: {} });
  });

  it('W3: another agent\'s harness stays on the endpoint proxy', () => {
    expect(baseUrlArg(runtime.endpointLaunchForAgent('work-codex', 'codex')!.args)).toBe(`model_providers.tars-endpoint.base_url="${runtime.PROXY_BASE}"`);
  });

  it('W4: an endpoint session\'s token names its agent while it is open, and only then', () => {
    const s = runtime.openEndpointSession('load-codex');
    expect(s.token).toBeTruthy();
    expect(runtime.endpointTokenAgent(s.token!)).toBe('load-codex');
    runtime.closeEndpointSession(s.token);
    expect(runtime.endpointTokenAgent(s.token!)).toBeUndefined();
    expect(runtime.endpointTokenAgent('tep_never_minted')).toBeUndefined();
  });
});
