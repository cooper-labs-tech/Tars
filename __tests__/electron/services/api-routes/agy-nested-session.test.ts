import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

/**
 * An agy run inside another agent's terminal does not take that agent's session (the Audit's L1 on #871 at
 * fed7c9155d). agy's hooks are its global ones, and an agy started from the terminal of an agent whose environment
 * carries DOROTHY_AGENT_ID (codex, gemini, grok, opencode, pi, amp, agy) runs them under that agent's id and token.
 * The hooks route tells the terminal's own CLI from a nested one by the CLI's pid (core/terminal-cli.ts), which
 * Claude Code hands its hooks as CLAUDE_PID; agy sets none, and its posts named no CLI, which the route takes as
 * the terminal's. The hook's parent is agy itself (measured, the project's reports/antigravity/MEASURE.md, section 7).
 *
 * The real hooks (hooks/antigravity/*.sh, and the Node runner Windows runs) post to a stand-in of Tars's API; each
 * post is then handed to the real hooks route, for an agent whose terminal is, or is not, the hook's parent. The
 * hook's parent here is this test's process.
 *
 * How it fails, written before the code (2026-12-11):
 * N1. A nested agy's SessionStart registers its conversation as the agent's session, though the agent owns one.
 * N2. It does even when the terminal's environment hands it the terminal's own CLAUDE_PID (a claude family agent's
 *     terminal, or a CLAUDE_PID left over): the hook must name its own parent, not what it inherited.
 * N3. For an agent nobody owns, a nested agy's turn and Stop are adopted and drive its status.
 * N4. The terminal's own agy no longer registers, or no longer drives the status: the check refuses its own CLI.
 * N5. (seen on our Linux VM at 80299e33d2, the E2E's stand-in refused) agy runs its commands through `sh -c` (its
 *     settings schema says so of its other commands). macOS's sh is bash, which execs a lone command, so the hook's
 *     parent is agy there; Linux's dash stays between them. Named as its parent, the hook names that shell, a
 *     grandchild of the terminal, and the terminal's own agy is refused its session.
 */

vi.mock('electron', () => ({ app: { getPath: () => '/Users/test', getAppPath: () => process.cwd() }, BrowserWindow: vi.fn() }));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../../electron/core/pty-manager', () => ({ ptyProcesses: new Map(), writeProgrammaticInput: vi.fn(), rememberTerminalOwner: vi.fn(), noteSubmitted: vi.fn() }));
vi.mock('../../../../electron/utils/path-builder', () => ({ buildFullPath: vi.fn(() => '/usr/bin') }));

import { agents } from '../../../../electron/core/agent-manager';
import { registerHooksRoutes } from '../../../../electron/services/api-routes/hooks-routes';
import { ptyProcesses } from '../../../../electron/core/pty-manager';
import type { RouteApp, RouteContext, RouteRequest } from '../../../../electron/services/api-routes/types';
import type { AgentStatus } from '../../../../electron/types';

const HOOKS = path.join(__dirname, '../../../../hooks');
const posix = process.platform !== 'win32';
const OWN = '11111111-2222-4333-8444-555555555555';
const CONV = '70f8c145-acab-4120-8d41-7e4fde654f4f';
const INSTANCE = 'tars-instance-for-agy-nested';
const TOKEN = 'agent-token-agy-nested';
/** Another agent's terminal: no process of this test, and not this test's parent. */
const OTHER_TERMINAL = 3_999_998;

type Captured = { headers: http.IncomingHttpHeaders; body: Record<string, unknown> };
let server: http.Server;
let port = 0;
let captured: Captured[] = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nested-'));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = req.url ?? '';
      if (url.startsWith('/api/health')) {
        const challenge = new URL(url, 'http://x').searchParams.get('challenge') ?? '';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ proof: crypto.createHash('sha256').update(`${INSTANCE}:${challenge}`).digest('hex') }));
        return;
      }
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(raw); } catch { body = { raw }; }
      captured.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"success":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});
afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => { captured = []; agents.clear(); ptyProcesses.clear(); });

function hookEnv(inherited: Record<string, string> = {}): NodeJS.ProcessEnv {
  const h = fs.mkdtempSync(path.join(tmp, 'home-'));
  fs.mkdirSync(path.join(h, '.tars'), { recursive: true });
  return {
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, HOME: h, USERPROFILE: h,
    DOROTHY_AGENT_ID: 'a1', CLAUDE_AGENT_ID: 'a1', DOROTHY_PROJECT_PATH: tmp,
    CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: TOKEN, TARS_INSTANCE_ID: INSTANCE, ...inherited,
  };
}

function run(exe: string, args: string[], env: NodeJS.ProcessEnv, stdin: string): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, windowsHide: true });
    child.on('error', reject);
    child.on('close', resolve);
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

type Script = 'session-start' | 'turn-start' | 'on-stop';
type Runner = { name: string; run: (s: Script, env: NodeJS.ProcessEnv, stdin: string) => Promise<number | null> };
const runners: Runner[] = [
  ...(posix ? [{ name: 'the .sh (macOS, Linux)', run: (s: Script, e: NodeJS.ProcessEnv, i: string) => run('/bin/bash', [path.join(HOOKS, 'antigravity', `${s}.sh`)], e, i) }] : []),
  { name: 'the Node runner (Windows)', run: (s: Script, e: NodeJS.ProcessEnv, i: string) => run(process.execPath, [path.join(HOOKS, 'tars-hook.mjs'), `antigravity/${s}`], e, i) },
];

const common = { conversationId: CONV, rootConversationId: CONV, cwd: tmp, workspacePaths: [tmp], lastUserInput: 'nested work', modelName: 'gemini-4-neon' };
const PAYLOADS: Record<Script, Record<string, unknown>> = {
  'session-start': { ...common, hookEventName: 'SessionStart' },
  'turn-start': { ...common, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 1 },
  'on-stop': { ...common, hookEventName: 'Stop', executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true },
};

const ctx = {
  mainWindow: null, appSettings: {}, getAppSettings: () => ({}), getTelegramBot: () => null, getSlackApp: () => null,
  slackResponseChannel: null, slackResponseThreadTs: null, handleStatusChangeNotificationCallback: vi.fn(), sendNotificationCallback: vi.fn(),
  initAgentPtyCallback: vi.fn(async () => 'x'), agentStatusEmitter: { emit: vi.fn(), on: vi.fn() },
} as unknown as RouteContext;

function routes(): RouteApp {
  const list: Array<{ method: string; pattern: string | RegExp; handler: (req: RouteRequest, send: unknown) => unknown }> = [];
  const add = (method: string) => (pattern: string | RegExp, handler: (req: RouteRequest, send: unknown) => unknown) => { list.push({ method, pattern, handler }); };
  const a = { routes: list, get: add('GET'), post: add('POST'), put: add('PUT'), delete: add('DELETE'), patch: add('PATCH') } as unknown as RouteApp;
  registerHooksRoutes(a, ctx);
  return a;
}

/** What the hook posted, handed to the real route as it came: its body, and its headers. */
async function hookThenRoute(a: RouteApp, runner: Runner, script: Script, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  captured = [];
  expect(await runner.run(script, env, JSON.stringify(PAYLOADS[script]))).toBe(0);
  expect(captured, `${script} posted nothing`).toHaveLength(1);
  const [{ headers, body }] = captured;
  const route = (a as unknown as { routes: Array<{ pattern: unknown; handler: (req: RouteRequest, send: unknown) => unknown }> }).routes.find((r) => r.pattern === '/api/hooks/status')!;
  const answer: Record<string, unknown> = {};
  void route.handler({ body, params: {}, raw: { headers } } as unknown as RouteRequest, ((payload: Record<string, unknown>) => { Object.assign(answer, payload); }) as never);
  // The route may ask the process table (ps, or /proc) whose child the CLI is.
  await new Promise((r) => setTimeout(r, 1500));
  return answer;
}

function agent(terminalPid: number, over: Partial<AgentStatus> = {}): AgentStatus {
  const a = { id: 'a1', name: 'Worker', provider: 'codex', status: 'running', ptyId: 'pty-a1', output: [], projectPath: tmp, skills: [], ...over } as AgentStatus;
  agents.set(a.id, a);
  ptyProcesses.set('pty-a1', { pid: terminalPid, write: vi.fn(), kill: vi.fn() } as never);
  return a;
}

describe.each(runners.map((r) => [r.name, r] as const))('an agy in an agent\'s terminal, through %s', (_name, runner) => {
  it('N1. a nested agy\'s SessionStart does not take the session of the agent whose terminal it runs in', async () => {
    const a = agent(OTHER_TERMINAL, { currentSessionId: OWN, resumableSessionId: OWN });
    const answer = await hookThenRoute(routes(), runner, 'session-start', hookEnv());
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(OWN);
    expect(answer).toMatchObject({ stale: true, foreign: true });
  }, 60_000);

  it('N2. nor when the terminal hands it its own CLAUDE_PID', async () => {
    const a = agent(OTHER_TERMINAL, { currentSessionId: OWN, resumableSessionId: OWN });
    const answer = await hookThenRoute(routes(), runner, 'session-start', hookEnv({ CLAUDE_PID: String(OTHER_TERMINAL) }));
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(OWN);
  }, 60_000);

  it('N3. for an agent nobody owns, a nested agy\'s turn and Stop are not adopted and leave its status', async () => {
    const a = agent(OTHER_TERMINAL, { status: 'waiting' });
    const r = routes();
    const turn = await hookThenRoute(r, runner, 'turn-start', hookEnv());
    expect(a.currentSessionId, JSON.stringify(turn)).toBeUndefined();
    expect(a.status).toBe('waiting');
    const stop = await hookThenRoute(r, runner, 'on-stop', hookEnv());
    expect(stop).toMatchObject({ stale: true });
    expect(a.status).toBe('waiting');
  }, 60_000);

  it('N4. the terminal\'s own agy registers its conversation and drives the status', async () => {
    // The hook's parent is this process: as agy is the terminal's process when Tars launched it.
    const a = agent(process.pid, { status: 'idle' });
    const r = routes();
    await hookThenRoute(r, runner, 'session-start', hookEnv());
    expect(a.currentSessionId).toBe(CONV);
    await hookThenRoute(r, runner, 'turn-start', hookEnv());
    expect(a.status).toBe('running');
  }, 60_000);

  // No sh on Windows, and the runner names no CLI there (agy goes through cmd /c, whose parent Node cannot read).
  it.skipIf(!posix)('N5. the terminal\'s own agy, which runs its hooks through a shell that stays (dash), registers its conversation', async () => {
    // This process is agy, the terminal's child (the terminal is this process's parent); the hook goes through
    // `sh -c` with a compound command, so that even macOS's sh stays between agy and the hook, as dash does.
    const a = agent(process.ppid, { status: 'idle' });
    const throughShell: Runner = { name: runner.name, run: (s, e, i) => run('/bin/sh', ['-c', `${shellCommandOf(runner, s)}; true`], e, i) };
    const r = routes();
    const answer = await hookThenRoute(r, throughShell, 'session-start', hookEnv());
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(CONV);
  }, 60_000);
});

/** The command agy would hand `sh -c` for this runner's script (each word quoted). */
function shellCommandOf(runner: Runner, script: Script): string {
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  return runner.name.includes('.sh')
    ? q(path.join(HOOKS, 'antigravity', `${script}.sh`))
    : [process.execPath, path.join(HOOKS, 'tars-hook.mjs'), `antigravity/${script}`].map(q).join(' ');
}
