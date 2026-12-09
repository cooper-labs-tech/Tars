import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

/**
 * The Antigravity CLI's (agy's) hooks for Tars: hooks/antigravity/*.sh on macOS and Linux, the Node runner's
 * `antigravity/*` events on Windows (the commands saveAgyHooks writes). Fed what agy 1.5.27 sends, measured on
 * 2026-12-10 (the project's reports/antigravity/measure/hooks/): camelCase JSON on stdin, the conversation as
 * `conversationId`, the prompt as `lastUserInput`, `invocationNum` 0 for a turn's first model call; and agy's own
 * environment, the agent's identity and token in it. Posted to a stand-in of Tars's API that proves the instance as
 * Tars does, and records every post.
 *
 * How it fails, written before the code:
 *  H1. SessionStart does not register the conversation as the agent's session (read as Claude's `session_id`, it is
 *      empty, and the API refuses the post).
 *  H2. A turn's first call does not open the turn with its prompt, or every later call of the same turn (a tool's
 *      result going back to the model) opens it again.
 *  H3. Stop does not say the turn ended: the agent reads as working for ever.
 *  H4. An agy the user runs by hand, outside Tars (no agent id), posts anything, or writes Tars's logs.
 *  H5. The Node runner, what Windows runs, does not post what the .sh posts.
 *  H6. A post goes without the agent's token, or the token goes to a port that did not prove it is this Tars.
 */

const HOOKS = path.join(__dirname, '../../hooks');
const posix = process.platform !== 'win32';
const CONV = '70f8c145-acab-4120-8d41-7e4fde654f4f';
const INSTANCE = 'tars-instance-for-agy-hooks';
const TOKEN = 'agent-token-agy-1';

type Post = { url: string; auth: string | undefined; body: Record<string, unknown> };
let server: http.Server;
let port = 0;
let posts: Post[] = [];
let proves = true;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hooks-'));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = req.url ?? '';
      if (url.startsWith('/api/health')) {
        const challenge = new URL(url, 'http://x').searchParams.get('challenge') ?? '';
        const proof = crypto.createHash('sha256').update(`${INSTANCE}:${challenge}`).digest('hex');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(proves ? { proof } : { proof: 'not-it' }));
        return;
      }
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(raw); } catch { body = { raw }; }
      posts.push({ url, auth: req.headers.authorization, body });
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
beforeEach(() => { posts = []; proves = true; });

function home(): string {
  const h = fs.mkdtempSync(path.join(tmp, 'home-'));
  fs.mkdirSync(path.join(h, '.tars'), { recursive: true });
  return h;
}

function agyEnv(h: string, agent: boolean): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, HOME: h, USERPROFILE: h };
  if (!agent) return base;
  return {
    ...base,
    DOROTHY_AGENT_ID: 'agy-agent', CLAUDE_AGENT_ID: 'agy-agent', DOROTHY_PROJECT_PATH: tmp, CLAUDE_PROVIDER: 'antigravity',
    CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: TOKEN, TARS_INSTANCE_ID: INSTANCE,
  };
}

function run(exe: string, args: string[], env: NodeJS.ProcessEnv, stdin: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    // A hook that exits before it reads (an agy outside Tars) closes its stdin: not an error.
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

const common = { conversationId: CONV, rootConversationId: CONV, cwd: tmp, workspacePaths: [tmp], transcriptPath: `/x/brain/${CONV}/.system_generated/logs/transcript.jsonl`, lastUserInput: 'review parser.ts', modelName: 'gemini-4-neon' };
const PAYLOADS = {
  'session-start': { ...common, hookEventName: 'SessionStart' },
  'turn-start': { ...common, hookEventName: 'PreInvocation', invocationNum: 0, initialNumSteps: 1 },
  'turn-start-again': { ...common, hookEventName: 'PreInvocation', invocationNum: 1, initialNumSteps: 1 },
  'on-stop': { ...common, hookEventName: 'Stop', executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false },
};

type Runner = { name: string; run: (script: 'session-start' | 'turn-start' | 'on-stop', env: NodeJS.ProcessEnv, stdin: string) => ReturnType<typeof run> };
const runners: Runner[] = [
  ...(posix ? [{ name: 'the .sh (macOS, Linux)', run: (s: string, e: NodeJS.ProcessEnv, i: string) => run('/bin/bash', [path.join(HOOKS, 'antigravity', `${s}.sh`)], e, i) }] : []),
  { name: 'the Node runner (Windows)', run: (s: string, e: NodeJS.ProcessEnv, i: string) => run(process.execPath, [path.join(HOOKS, 'tars-hook.mjs'), `antigravity/${s}`], e, i) },
];

describe.each(runners.map((r) => [r.name, r] as const))("agy's hooks through %s", (_name, runner) => {
  it('H1-H3, H6. a conversation registers, its turn opens once with its prompt, and ends, each with the agent\'s token', async () => {
    const env = agyEnv(home(), true);
    for (const [script, payload] of [['session-start', PAYLOADS['session-start']], ['turn-start', PAYLOADS['turn-start']], ['turn-start', PAYLOADS['turn-start-again']], ['on-stop', PAYLOADS['on-stop']]] as const) {
      const out = await runner.run(script, env, JSON.stringify(payload));
      expect(out.status, `${script}: ${out.stderr}`).toBe(0);
    }
    expect(posts.map((p) => p.url)).toEqual(['/api/hooks/status', '/api/hooks/status', '/api/hooks/status']);
    for (const p of posts) expect(p.auth).toBe(`Bearer ${TOKEN}`);
    const [start, turn, stop] = posts.map((p) => p.body);
    expect(start).toMatchObject({ agent_id: 'agy-agent', session_id: CONV, status: 'running', source: 'startup' });
    expect(turn).toMatchObject({ agent_id: 'agy-agent', session_id: CONV, status: 'running', event: 'UserPromptSubmit', current_task: 'review parser.ts' });
    expect(stop).toMatchObject({ agent_id: 'agy-agent', session_id: CONV, status: 'idle', hook: 'Stop' });
    expect(start).not.toHaveProperty('event');
  }, 60_000);

  it('H4. an agy outside Tars posts nothing and writes nothing of Tars\'s', async () => {
    const h = home();
    fs.rmSync(path.join(h, '.tars'), { recursive: true });
    for (const script of ['session-start', 'turn-start', 'on-stop'] as const) {
      const out = await runner.run(script, agyEnv(h, false), JSON.stringify(PAYLOADS[script]));
      expect(out.status, out.stderr).toBe(0);
    }
    expect(posts).toEqual([]);
    expect(fs.existsSync(path.join(h, '.tars'))).toBe(false);
  }, 60_000);

  it('H6. a port that does not prove it is this Tars gets no token', async () => {
    proves = false;
    const out = await runner.run('on-stop', agyEnv(home(), true), JSON.stringify(PAYLOADS['on-stop']));
    expect(out.status, out.stderr).toBe(0);
    expect(posts).toHaveLength(1);
    expect(posts[0].auth).toBeUndefined();
  }, 60_000);
});
