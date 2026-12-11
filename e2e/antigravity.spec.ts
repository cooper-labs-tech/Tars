import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Google's Antigravity CLI (agy) as a CLI of Tars's: an agent on it is started, Tars holds a task while agy shows its
 * sign-in, then the task runs, its turn is heard, and delegate_task returns the answer read from agy's transcript.
 *
 * The real app on a sandbox HOME, and the real orchestrator MCP server with the identity Tars hands agent `lead`.
 * Agent `ag` is an antigravity agent whose CLI, through its cliPath, is a stand-in named `agy` doing what agy 1.5.27
 * does, as measured on 2026-12-10 (the project's reports/antigravity/MEASURE.md): it reads Tars's servers from
 * ~/.gemini/config/mcp_config.json; it draws its sign-in picker first, footer `↑/↓ Navigate · enter Select`, for
 * SIGN_IN_MS, as a user signing in would leave it (anything typed then is logged: the real one would take an Enter
 * there for "Google OAuth"); then its field; at a conversation's first prompt it runs the named hooks of
 * ~/.gemini/config/hooks.json on SessionStart, then PreInvocation (invocationNum 0, then 1 after a tool step), then
 * Stop, with agy's camelCase stdin and its own environment; and it writes its transcript at
 * ~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl as agy writes it.
 *
 * Asserted:
 * 1. Tars wrote its hooks (one named hook, three events, the .sh) and its MCP servers where agy reads them;
 * 2. ag's agy was started in agy's default mode, asked for (`--settings '{"agentMode":""}'`), with ~/.tars added;
 * 3. nothing was typed while the sign-in picker was drawn;
 * 4. the task, sent while it was, ran once signed in, and delegate_task answered with the agent's report, read from
 *    the transcript (a hook carries none), not "delivered";
 * 5. the conversation is ag's session, the ledger has the task from lead, completed, and ag is at rest.
 * Red on main (58f2863b44): antigravity is no provider there, ag runs as claude and the stand-in is never agy.
 * The artefact: values.json (the answer, the stand-in's log, the hooks and MCP files Tars wrote, the ledger), the
 * app's trace with E2E_TRACE=on.
 */

const SIGN_IN_MS = 9000;
const ANSWER = 'Review done: parser.ts has two issues, both fixed, and its tests pass.';

const STAND_IN = String.raw`
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawnSync } = require('child_process');
const HOME = process.env.HOME;
const args = process.argv.slice(2);
// agy models, which Tars asks before a launch (providers/agy-models.ts): with no account signed in, as here, agy says
// so and exits (measured on 1.5.27), and Tars knows no list.
if (args[0] === 'models') {
  process.stdout.write('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n');
  process.exit(1);
}
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const config = path.join(HOME, '.gemini', 'config');
const log = (entry) => fs.appendFileSync(path.join(HOME, 'agy.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
let conv = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : null;
let steps = 0;
const logs = () => path.join(HOME, '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', 'logs');
// agy writes created_at to the second.
const step = (o) => {
  fs.mkdirSync(logs(), { recursive: true });
  fs.appendFileSync(path.join(logs(), 'transcript.jsonl'), JSON.stringify({ step_index: steps++, status: 'DONE', created_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), ...o }) + '\n');
};
const hook = (event, payload) => {
  for (const [name, table] of Object.entries(read(path.join(config, 'hooks.json')))) {
    for (const h of (table && table[event]) || []) {
      if (!h || h.type !== 'command' || !h.command) continue;
      const out = spawnSync('/bin/sh', ['-c', h.command], {
        input: JSON.stringify({
          conversationId: conv, rootConversationId: conv, cwd: process.cwd(), workspacePaths: [process.cwd()],
          transcriptPath: path.join(logs(), 'transcript.jsonl'), artifactDirectoryPath: path.dirname(path.dirname(logs())),
          hookEventName: event, modelName: 'gemini-4-neon', ...payload,
        }),
        cwd: config, env: process.env, timeout: 20000, encoding: 'utf8',
      });
      log({ hook: event, name, exit: out.status });
    }
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function turn(prompt) {
  log({ turn: prompt });
  if (!conv) { conv = crypto.randomUUID(); log({ conversation: conv }); hook('SessionStart', { lastUserInput: prompt }); }
  step({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n' + prompt + '\n</USER_REQUEST>' });
  hook('PreInvocation', { invocationNum: 0, initialNumSteps: steps, lastUserInput: prompt });
  step({ source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', input_tokens: 1034, cache_read_tokens: 200, output_tokens: 20, content: 'Reading parser.ts.' });
  await sleep(1500);
  hook('PreInvocation', { invocationNum: 1, initialNumSteps: steps, lastUserInput: prompt });
  const answer = prompt.includes('FIRST') ? ${JSON.stringify(ANSWER)} : 'Done.';
  step({ source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', input_tokens: 1300, cache_read_tokens: 200, output_tokens: 63, content: answer });
  hook('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', error: '', fullyIdle: true, continuationActive: false, lastUserInput: prompt });
}
log({ launched: args, mcp: Object.keys(read(path.join(config, 'mcp_config.json')).mcpServers || {}) });
let signedIn = false;
process.stdout.write('\x1b[?2004h\x1b[2J\x1b[H Welcome to the Antigravity CLI. You are currently not signed in.\r\n\r\n Select login method:\r\n > 1. Google OAuth\r\n   2. Use a Google Cloud project\r\n\r\n ↑/↓ Navigate · enter Select\r\n');
setTimeout(() => {
  signedIn = true;
  log({ signedIn: true });
  process.stdout.write('\x1b[2J\x1b[H\r\n > \r\n\r\n  Gemini 4 Neon (High)\r\n');
}, ${SIGN_IN_MS});
process.stdin.setRawMode(true);
// As agy's field: a bracketed paste is text, newlines and all; only an Enter typed outside one submits.
let field = '';
let pasting = false;
let queue = Promise.resolve();
process.stdin.on('data', (data) => {
  if (!signedIn) { log({ typedDuringSignIn: data.toString() }); return; }
  let rest = data.toString();
  while (rest) {
    if (rest.startsWith('\x1b[200~')) { pasting = true; rest = rest.slice(6); continue; }
    if (rest.startsWith('\x1b[201~')) { pasting = false; rest = rest.slice(6); continue; }
    const ch = rest[0];
    rest = rest.slice(1);
    if (!pasting && (ch === '\r' || ch === '\n')) {
      const prompt = field;
      field = '';
      if (prompt.trim()) queue = queue.then(() => turn(prompt));
    } else field += ch;
  }
});
process.stdin.resume();
`;

type Agent = { id: string; status: string; cliRunning?: boolean; currentSessionId?: string; resumableSessionId?: string };
type Api = { electronAPI: {
  agent: { start(p: { id: string; prompt: string }): Promise<unknown>; get(id: string): Promise<Agent | null> };
  usage: { tasks(q?: { sinceDays?: number }): Promise<{ tasks: Array<{ id: string; agentId: string; requesterAgentId: string | null; outcome: string; from: string | null; tokens: { input: number; output: number; cacheRead: number; cacheWrite: number } | null }> }> };
} };

const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const readJson = (file: string) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

test('an Antigravity CLI agent: held through its sign-in, its turn heard, its answer read from its transcript', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-antigravity-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  const bin = path.join(home, 'bin');
  for (const d of [project, dir, bin]) fs.mkdirSync(d, { recursive: true });
  const agy = path.join(bin, 'agy');
  fs.writeFileSync(agy, `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  const agent = (id: string, name: string, role: string, provider: string) => ({
    id, name, character: 'robot', provider, status: 'idle', role, projectPath: project, skills: [], permissionMode: 'normal',
    ...(provider === 'antigravity' ? { cliPath: agy } : {}), createdAt: '2026-12-10T08:00:00.000Z', lastActivity: '2026-12-10T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('lead', 'Project Lead', 'orchestrator', 'claude'), agent('ag', 'Antigravity Agent', 'worker', 'antigravity')], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { additionalPaths: [bin], antigravity: agy },
  }));
  const port = apiPort(31515);
  const dist = path.resolve('electron', 'dist');
  const log = path.join(home, 'agy.jsonl');
  const hooksFile = path.join(home, '.gemini', 'config', 'hooks.json');
  const mcpFile = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app: ElectronApplication = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  let mcp: ChildProcessWithoutNullStreams | undefined;
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const get = async (id: string) => (await page.evaluate((i) => (window as unknown as Api).electronAPI.agent.get(i), id))!;

    // 1. Tars's hooks and servers, where agy reads them. The hooks are written at every start (configureStatusHooks).
    await expect.poll(() => !!readJson(hooksFile)?.tars?.Stop, { timeout: 60_000, message: 'Tars wrote agy\'s hooks' }).toBe(true);
    // The servers too, as a packaged Tars registers them at every start (setupMcpOrchestrator). A development run finds
    // no bundle under process.resourcesPath, Electron's own, and registers none for any CLI (seen on pc-run at
    // 70db3488b2): the bundle goes where a packaged Tars has it, as opencode-pi-mcp.spec.ts does.
    const resources = path.join(home, 'resources');
    fs.mkdirSync(path.join(resources, 'mcp-orchestrator', 'dist'), { recursive: true });
    fs.copyFileSync(path.resolve('mcp-orchestrator', 'dist', 'bundle.js'), path.join(resources, 'mcp-orchestrator', 'dist', 'bundle.js'));
    fs.copyFileSync(path.resolve('mcp-orchestrator', 'package.json'), path.join(resources, 'mcp-orchestrator', 'package.json'));
    await app.evaluate(async (_e, { resources, dist }) => {
      const was = process.resourcesPath;
      Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true, writable: true });
      try {
        await process.mainModule!.require(`${dist}/services/mcp-orchestrator.js`).setupMcpOrchestrator({});
      } finally {
        Object.defineProperty(process, 'resourcesPath', { value: was, configurable: true, writable: true });
      }
    }, { resources, dist });
    await expect.poll(() => Object.keys(readJson(mcpFile)?.mcpServers ?? {}).includes('claude-mgr-orchestrator'),
      { timeout: 30_000, message: 'Tars wrote its orchestrator server into agy\'s MCP config' }).toBe(true);
    const hooks = readJson(hooksFile);
    keep({ hooks, mcpServers: Object.keys(readJson(mcpFile)?.mcpServers ?? {}) });
    expect.soft(Object.keys(hooks.tars).sort()).toEqual(['PreInvocation', 'SessionStart', 'Stop']);
    expect.soft(hooks.tars.Stop[0].command).toMatch(/hooks\/antigravity\/on-stop\.sh$/);

    // ag's permanent session, started from the window with no task: agy on its sign-in.
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'ag', prompt: '' }));
    await expect.poll(() => lines(log).some((e) => Array.isArray(e.launched)), { timeout: 60_000, message: 'ag\'s agy started' }).toBe(true);

    const identity = await app.evaluate((_e, { dist }) => {
      const tokens = process.mainModule!.require(`${dist}/core/agent-tokens.js`);
      return { token: tokens.mintRunToken('lead').token as string, instance: tokens.tarsInstanceId() as string };
    }, { dist });
    mcp = spawn(process.execPath, [path.resolve('mcp-orchestrator', 'dist', 'bundle.js')], {
      env: {
        PATH: process.env.PATH ?? '', HOME: home, CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: identity.token,
        CLAUDE_AGENT_ID: 'lead', CLAUDE_PROJECT_PATH: project, TARS_INSTANCE_ID: identity.instance,
      },
    });
    const replies = new Map<number, (msg: { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: unknown }) => void>();
    let buffered = '';
    mcp.stdout.on('data', (chunk) => {
      buffered += chunk;
      for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (typeof msg.id === 'number') replies.get(msg.id)?.(msg);
      }
    });
    let nextId = 1;
    const rpc = (method: string, params: unknown) => new Promise<Parameters<NonNullable<ReturnType<typeof replies.get>>>[0]>((resolve) => {
      const id = nextId++;
      replies.set(id, resolve);
      mcp!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    // The task, sent while agy shows its sign-in.
    const signInDrawn = !lines(log).some((e) => e.signedIn);
    const reply = await rpc('tools/call', { name: 'delegate_task', arguments: { id: 'ag', prompt: 'FIRST review parser.ts', timeoutSeconds: 90, clientRequestId: 'e2e-antigravity-1' } });
    const answer = { text: reply.result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(reply.error), isError: !!reply.result?.isError || !!reply.error };

    const standIn = lines(log);
    const report = await page.evaluate(() => (window as unknown as Api).electronAPI.usage.tasks({ sinceDays: 1 }));
    const after = await get('ag');
    const conversation = standIn.find((e) => typeof e.conversation === 'string')?.conversation;
    keep({ signInDrawn, answer, standIn, tasks: report.tasks, after: { status: after.status, currentSessionId: after.currentSessionId, resumableSessionId: after.resumableSessionId }, conversation });

    // 2. agy's default mode, asked for, and ~/.tars handed.
    const launched: string[] = standIn.find((e) => Array.isArray(e.launched)).launched;
    expect.soft(launched.slice(launched.indexOf('--settings'), launched.indexOf('--settings') + 2)).toEqual(['--settings', '{"agentMode":""}']);
    expect.soft(launched).toContain(dir);
    expect.soft(launched).not.toContain('--effort');
    expect.soft(standIn.find((e) => Array.isArray(e.mcp))?.mcp).toContain('claude-mgr-orchestrator');
    // 3. Nothing typed into the sign-in.
    expect.soft(signInDrawn, 'the task was sent while the sign-in was drawn').toBe(true);
    expect.soft(standIn.filter((e) => 'typedDuringSignIn' in e)).toEqual([]);
    // 4. The report, read from the transcript.
    expect.soft(answer.isError, answer.text.slice(0, 400)).toBe(false);
    expect.soft(answer.text).toContain(ANSWER);
    expect.soft(answer.text).not.toMatch(/cannot see when its turn ends/);
    expect.soft(standIn.filter((e) => typeof e.turn === 'string')).toHaveLength(1);
    expect.soft(standIn.filter((e) => e.hook && e.exit !== 0)).toEqual([]);
    // 5. The conversation is ag's session; the ledger; ag at rest.
    expect.soft(conversation).toMatch(/^[0-9a-f-]{36}$/);
    expect.soft(after.currentSessionId).toBe(conversation);
    expect.soft(after.resumableSessionId).toBe(conversation);
    expect.soft(report.tasks.filter((t) => t.agentId === 'ag' && t.requesterAgentId === 'lead').map((t) => t.outcome)).toEqual(['completed']);
    expect.soft(after.status).toBe('idle');
    // 6. What the task used, read from agy's transcript: the turn's two replies, the first written in the second the
    // task began (agy writes seconds), each reply's input less its cached part, its output with its thoughts.
    const agTask = report.tasks.find((t) => t.agentId === 'ag' && t.requesterAgentId === 'lead');
    expect.soft(agTask?.from).toBe('transcript');
    expect.soft(agTask?.tokens).toEqual({ input: 1034 + 1300, output: 20 + 63, cacheRead: 200 + 200, cacheWrite: 0 });
  } finally {
    mcp?.kill();
    await app.close();
    if (fs.existsSync(log)) fs.copyFileSync(log, test.info().outputPath('agy.jsonl'));
    await removeHome(home);
  }
});
