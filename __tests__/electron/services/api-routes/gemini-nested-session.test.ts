import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

/**
 * A Gemini CLI run inside another agent's terminal does not take that agent's session (BAC-668, the same gap as the
 * Audit's L1 on #871 for agy). Gemini's hooks are its global ones (~/.gemini/settings.json), and a gemini started from
 * the terminal of an agent whose environment carries DOROTHY_AGENT_ID (codex, gemini, grok, opencode, pi, amp) runs
 * them under that agent's id and token. The hooks route tells the terminal's own CLI from a nested one by the CLI's
 * pid (core/terminal-cli.ts), which Claude Code hands its hooks as CLAUDE_PID; gemini sets none, and its posts named
 * no CLI, which the route takes as the terminal's.
 *
 * What the hook's parent is, measured with gemini 0.73.0 on macOS on 2026-12-11 (the project's
 * reports/gemini-pid/: measure.sh, out/chain.txt). Gemini relaunches itself into a child node process with
 * GEMINI_CLI_NO_RELAUNCH=true (more heap), and that child runs each hook as `bash -c <command>`, which execs a lone
 * command: the hook's parent is the child, whose parent is the gemini the terminal started, whose parent is the
 * terminal's shell. So the CLI a hook names is the topmost of the gemini processes above it, never its parent alone.
 *
 * The real hooks (hooks/gemini/*.sh, and the Node runner) are run by a stand-in `gemini` that does what was measured,
 * post to a stand-in of Tars's API, and each post is handed to the real hooks route, for an agent whose terminal is,
 * or is not, the stand-in's parent (this test's process).
 *
 * How it fails, written before the code (2026-12-11):
 * G1. A nested gemini's SessionStart registers its session as the agent's, though the agent owns one.
 * G2. It does even when the terminal's environment hands it the terminal's own CLAUDE_PID: the hook must name its own
 *     CLI, not what it inherited.
 * G3. For an agent nobody owns, a nested gemini's BeforeAgent and AfterAgent are adopted and drive its status.
 * G4. The terminal's own gemini, which relaunched itself, is refused its session: a hook that names its parent names
 *     gemini's child, a grandchild of the terminal.
 * G5. The same when gemini was told not to relaunch (GEMINI_CLI_NO_RELAUNCH set by the user): the CLI is the hook's
 *     parent, the terminal's child.
 * G6. The same when the hook runs through a shell that stays (a compound command): the shell is named.
 * G7. (The Audit on #894, 3c31ee836a.) A gemini the terminal's gemini starts through its shell tool, which bash 5 (and
 *     any bash on `exec`) execs, is a direct child of the terminal gemini's relaunched child, and inherits its
 *     GEMINI_CLI_NO_RELAUNCH: a walk up through every gemini names the terminal's, and the nested SessionStart takes
 *     the session. The walk climbs one step at most, the relaunch's: the nested gemini names the relaunched child.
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
const SESSION = '70f8c145-acab-4120-8d41-7e4fde654f4f';
const INSTANCE = 'tars-instance-for-gemini-nested';
const TOKEN = 'agent-token-gemini-nested';
/** Another agent's terminal: no process of this test, and not this test's parent. */
const OTHER_TERMINAL = 3_999_998;

type Captured = { headers: http.IncomingHttpHeaders; body: Record<string, unknown> };
let server: http.Server;
let port = 0;
let captured: Captured[] = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-nested-'));

/**
 * The stand-in, a node script named `gemini` as npm installs it: without GEMINI_CLI_NO_RELAUNCH it relaunches itself
 * into a child with it set, as gemini 0.73.0 does; the child runs the hook command it is given as `bash -c`, with the
 * event on stdin, as gemini's HookRunner does on macOS and Linux. `STAY_SHELL=1` makes that command compound.
 * `NESTED=1` makes the child start, instead, through `bash -c 'exec gemini ...'` as its shell tool would, a nested
 * gemini that runs the hook itself (it inherits GEMINI_CLI_NO_RELAUNCH) and exits once it has. It
 * then says HOOK-DONE and stays alive until the test releases it: a real gemini is alive while its hooks post, and the
 * route reads the named process's parent then.
 */
const GEMINI = path.join(tmp, 'bin', 'gemini');
const STAND_IN = `#!${process.execPath}
const { spawn } = require('child_process');
const args = process.argv.slice(2);
if (!process.env.GEMINI_CLI_NO_RELAUNCH) {
  const child = spawn(process.execPath, ['--max-old-space-size=512', __filename, ...args], { stdio: 'inherit', env: { ...process.env, GEMINI_CLI_NO_RELAUNCH: 'true' } });
  child.on('close', (code) => process.exit(code ?? 1));
} else {
  const [command, payload] = args;
  const nests = process.env.NESTED === '1';
  const line = nests ? 'exec "$NESTED_GEMINI" "$NESTED_COMMAND" "$NESTED_PAYLOAD"' : process.env.STAY_SHELL === '1' ? command + '; true' : command;
  const env = nests ? { ...process.env, NESTED: 'inner', NESTED_GEMINI: __filename, NESTED_COMMAND: command, NESTED_PAYLOAD: payload } : process.env;
  const hook = spawn('bash', ['-c', line], { stdio: ['pipe', 'ignore', 'inherit'], env });
  hook.stdin.end(nests ? '' : payload);
  hook.on('close', (code) => {
    if (process.env.NESTED === 'inner') process.exit(code ?? 1);
    process.stdout.write('HOOK-DONE ' + code + '\\n');
    const fs = require('fs');
    const until = Date.now() + 60000;
    const wait = setInterval(() => {
      if (fs.existsSync(process.env.RELEASE_FILE) || Date.now() > until) { clearInterval(wait); process.exit(code ?? 1); }
    }, 50);
  });
}
`;

beforeAll(async () => {
  fs.mkdirSync(path.dirname(GEMINI), { recursive: true });
  fs.writeFileSync(GEMINI, STAND_IN, { mode: 0o755 });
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

function hookEnv(more: Record<string, string> = {}): NodeJS.ProcessEnv {
  const h = fs.mkdtempSync(path.join(tmp, 'home-'));
  fs.mkdirSync(path.join(h, '.tars'), { recursive: true });
  return {
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, HOME: h, USERPROFILE: h,
    DOROTHY_AGENT_ID: 'a1', CLAUDE_AGENT_ID: 'a1', DOROTHY_PROJECT_PATH: tmp,
    CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: TOKEN, TARS_INSTANCE_ID: INSTANCE, ...more,
  };
}

/**
 * The stand-in gemini, started by this process (the terminal, or not), running one hook: resolved with the hook's
 * exit code once it ended, the stand-in still alive; `release` lets it exit, and resolves when it has.
 */
let released = 0;
function geminiRuns(command: string, env: NodeJS.ProcessEnv, payload: string): Promise<{ code: number; release: () => Promise<void> }> {
  const releaseFile = path.join(tmp, `release-${++released}`);
  return new Promise((resolve, reject) => {
    const child = spawn(GEMINI, [command, payload], { env: { ...env, RELEASE_FILE: releaseFile }, stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise<void>((r) => child.on('close', () => r()));
    let out = '';
    child.on('error', reject);
    child.stdout.on('data', (d) => {
      out += String(d);
      const m = /HOOK-DONE (\d+)/.exec(out);
      if (m) resolve({ code: Number(m[1]), release: async () => { fs.writeFileSync(releaseFile, ''); await exited; } });
    });
    child.on('close', () => { if (!/HOOK-DONE/.test(out)) reject(new Error(`the stand-in ended before its hook did: ${out}`)); });
  });
}

type Script = 'session-start' | 'user-prompt-submit' | 'on-stop';
const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
type Runner = { name: string; command: (s: Script) => string };
const runners: Runner[] = posix ? [
  { name: 'the .sh (macOS, Linux)', command: (s) => q(path.join(HOOKS, 'gemini', `${s}.sh`)) },
  { name: 'the Node runner', command: (s) => [process.execPath, path.join(HOOKS, 'tars-hook.mjs'), `gemini/${s}`].map(q).join(' ') },
] : [];

const PAYLOADS: Record<Script, Record<string, unknown>> = {
  'session-start': { session_id: SESSION, cwd: tmp, hook_event_name: 'SessionStart', source: 'startup' },
  'user-prompt-submit': { session_id: SESSION, cwd: tmp, hook_event_name: 'BeforeAgent', prompt: 'nested work' },
  'on-stop': { session_id: SESSION, cwd: tmp, hook_event_name: 'AfterAgent', prompt: 'nested work', prompt_response: 'done' },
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

/** The status post the hook made, handed to the real route as it came: its body, and its headers. */
async function hookThenRoute(a: RouteApp, runner: Runner, script: Script, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  captured = [];
  const ran = await geminiRuns(runner.command(script), env, JSON.stringify(PAYLOADS[script]));
  expect(ran.code).toBe(0);
  // session-start.sh posts in the background: wait for it.
  for (let i = 0; i < 50 && !captured.some((c) => c.body.status !== undefined); i++) await new Promise((r) => setTimeout(r, 100));
  const post = captured.find((c) => c.body.status !== undefined);
  expect(post, `${script} posted no status`).toBeDefined();
  const route = (a as unknown as { routes: Array<{ pattern: unknown; handler: (req: RouteRequest, send: unknown) => unknown }> }).routes.find((r) => r.pattern === '/api/hooks/status')!;
  const answer: Record<string, unknown> = {};
  void route.handler({ body: post!.body, params: {}, raw: { headers: post!.headers } } as unknown as RouteRequest, ((payload: Record<string, unknown>) => { Object.assign(answer, payload); }) as never);
  // The route may ask the process table (ps, or /proc) whose child the CLI is, while gemini still runs.
  await new Promise((r) => setTimeout(r, 1500));
  await ran.release();
  return answer;
}

function agent(terminalPid: number, over: Partial<AgentStatus> = {}): AgentStatus {
  const a = { id: 'a1', name: 'Worker', provider: 'codex', status: 'running', ptyId: 'pty-a1', output: [], projectPath: tmp, skills: [], ...over } as AgentStatus;
  agents.set(a.id, a);
  ptyProcesses.set('pty-a1', { pid: terminalPid, write: vi.fn(), kill: vi.fn() } as never);
  return a;
}

describe.each(runners.map((r) => [r.name, r] as const))('a gemini in an agent\'s terminal, through %s', (_name, runner) => {
  it('G1. a nested gemini\'s SessionStart does not take the session of the agent whose terminal it runs in', async () => {
    const a = agent(OTHER_TERMINAL, { currentSessionId: OWN, resumableSessionId: OWN });
    const answer = await hookThenRoute(routes(), runner, 'session-start', hookEnv());
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(OWN);
    expect(answer).toMatchObject({ stale: true, foreign: true });
  }, 60_000);

  it('G2. nor when the terminal hands it its own CLAUDE_PID', async () => {
    const a = agent(OTHER_TERMINAL, { currentSessionId: OWN, resumableSessionId: OWN });
    const answer = await hookThenRoute(routes(), runner, 'session-start', hookEnv({ CLAUDE_PID: String(OTHER_TERMINAL) }));
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(OWN);
  }, 60_000);

  it('G3. for an agent nobody owns, a nested gemini\'s BeforeAgent and AfterAgent are not adopted and leave its status', async () => {
    const a = agent(OTHER_TERMINAL, { status: 'waiting' });
    const r = routes();
    const turn = await hookThenRoute(r, runner, 'user-prompt-submit', hookEnv());
    expect(a.currentSessionId, JSON.stringify(turn)).toBeUndefined();
    expect(a.status).toBe('waiting');
    const stop = await hookThenRoute(r, runner, 'on-stop', hookEnv());
    expect(stop).toMatchObject({ stale: true });
    expect(a.status).toBe('waiting');
  }, 60_000);

  it('G4. the terminal\'s own gemini, which relaunched itself, registers its session and drives the status', async () => {
    // The stand-in is this process's child, as gemini is the terminal shell's: the terminal is this process.
    const a = agent(process.pid, { status: 'idle' });
    const r = routes();
    await hookThenRoute(r, runner, 'session-start', hookEnv());
    expect(a.currentSessionId).toBe(SESSION);
    await hookThenRoute(r, runner, 'user-prompt-submit', hookEnv());
    expect(a.status).toBe('running');
  }, 60_000);

  it('G5. the same when gemini was told not to relaunch', async () => {
    const a = agent(process.pid, { status: 'idle' });
    await hookThenRoute(routes(), runner, 'session-start', hookEnv({ GEMINI_CLI_NO_RELAUNCH: 'true' }));
    expect(a.currentSessionId).toBe(SESSION);
  }, 60_000);

  it('G6. the same when the hook runs through a shell that stays', async () => {
    const a = agent(process.pid, { status: 'idle' });
    await hookThenRoute(routes(), runner, 'session-start', hookEnv({ STAY_SHELL: '1' }));
    expect(a.currentSessionId).toBe(SESSION);
  }, 60_000);

  it('G7. a gemini the terminal\'s own gemini execs (its shell tool, under bash 5) does not take the session', async () => {
    const a = agent(process.pid, { currentSessionId: OWN, resumableSessionId: OWN });
    const answer = await hookThenRoute(routes(), runner, 'session-start', hookEnv({ NESTED: '1' }));
    expect(a.currentSessionId, JSON.stringify(answer)).toBe(OWN);
    expect(answer).toMatchObject({ stale: true });
  }, 60_000);
});
