import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * An agent's inbox (the agent inbox, PR 1; electron/services/agent-inbox.ts): a message one agent sends another is
 * typed into the receiver's terminal as before, kept in the receiver's inbox, read again by the receiver with
 * inbox_read under the line Tars typed, and read by nothing else.
 *
 * The real app on a sandbox HOME; three claude agents of one project (Lead, the orchestrator; W and X, workers), each
 * CLI a stand-in that records every byte typed into it; the real orchestrator MCP server (mcp-orchestrator/dist) run
 * with each agent's own terminal token, as Tars hands it to that agent's CLI.
 * Asserted:
 * a. Lead's send_message to W is typed into W's terminal (delivery unchanged);
 * b. W's inbox_read returns it under the exact line typed before it, as typed; and again on a second read (the Audit's
 *    C6: reading never erases);
 * c. X's terminal token, the shared token, and a delegated run's token of W read nothing of W's inbox (C9);
 * d. the window lists it for W over IPC (agent.inbox), typed into W's session, read twice by that session; X's inbox
 *    holds nothing of it.
 * Red on #656's head (58731d745): no inbox, no inbox_read, no agent.inbox.
 * The artefact: values.json (the bytes W received, the tool's answers, the HTTP refusals, the window's listing).
 */

const RECORDER = (file: string) => [
  `#!${process.execPath}`,
  "if (process.stdin.isTTY) process.stdin.setRawMode(true);",
  `process.stdin.on('data', d => require('fs').appendFileSync(${JSON.stringify(file)}, d));`,
  "process.stdout.write('stand-in ready\\n');",
  '',
].join('\n');

type Entry = { state: string; header: string; text: string; typedIntoSession?: string; reads: Array<{ session: string }> };
type Api = { electronAPI: { agent: {
  start(p: { id: string; prompt: string }): Promise<unknown>;
  list(): Promise<Array<{ id: string; cliRunning?: boolean }>>;
  inbox(id: string): Promise<Entry[]>;
} } };
type ToolAnswer = { text: string; isError: boolean };

/** The orchestrator MCP server with one agent's identity, as Tars hands it to that agent's CLI. */
function mcpAs(home: string, project: string, port: string, agentId: string, token: string, instance: string) {
  const mcp: ChildProcessWithoutNullStreams = spawn(process.execPath, [path.resolve('mcp-orchestrator', 'dist', 'bundle.js')], {
    env: {
      PATH: process.env.PATH ?? '', HOME: home, CLAUDE_MGR_API_URL: `http://127.0.0.1:${port}`, CLAUDE_MGR_API_TOKEN: token,
      CLAUDE_AGENT_ID: agentId, CLAUDE_PROJECT_PATH: project, TARS_INSTANCE_ID: instance,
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
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const ready = (async () => {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  })();
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolAnswer> => {
    await ready;
    const reply = await rpc('tools/call', { name, arguments: args });
    return { text: reply.result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(reply.error), isError: !!reply.result?.isError || !!reply.error };
  };
  return { call, kill: () => mcp.kill() };
}

test('a message one agent sends another is kept in the receiver\'s inbox, read again by it alone', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-inbox-'));
  const project = path.join(home, 'projects', 'alpha');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  const received = (id: string) => path.join(home, `${id}.received`);
  const bytes = (id: string) => (fs.existsSync(received(id)) ? fs.readFileSync(received(id), 'utf8') : '');
  const cliOf = (id: string) => {
    const file = path.join(home, `${id}-cli.cjs`);
    fs.writeFileSync(file, RECORDER(received(id)), { mode: 0o755 });
    return file;
  };
  const agent = (id: string, name: string, role: string) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role, projectPath: project, skills: [], permissionMode: 'auto', cliPath: cliOf(id),
    createdAt: '2026-12-01T08:00:00.000Z', lastActivity: '2026-12-01T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('lead', 'Lead', 'orchestrator'), agent('w', 'W', 'worker'), agent('x', 'X', 'worker')], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const port = apiPort(31389);
  const dist = path.resolve('electron', 'dist');
  const MESSAGE = `INBOX-E2E run the suite ${Date.now().toString(36)}`;
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app: ElectronApplication = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  const servers: Array<{ kill(): void }> = [];
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const running = async (id: string) => (await page.evaluate(() => (window as unknown as Api).electronAPI.agent.list())).find((a) => a.id === id)?.cliRunning ?? false;
    for (const id of ['lead', 'w', 'x']) {
      await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.start({ id, prompt: '' }), id);
      await expect.poll(() => running(id), { timeout: 30_000 }).toBe(true);
    }
    const ids = await app.evaluate((_e, { dist }) => {
      const req = process.mainModule!.require;
      const tokens = req(`${dist}/core/agent-tokens.js`);
      const { agents } = req(`${dist}/core/agent-manager.js`);
      // The stand-ins tell Tars nothing: each session registered and at rest, as a Claude Code's at its prompt.
      for (const id of ['lead', 'w', 'x']) {
        const a = agents.get(id);
        a.sessionRegisteredAt = new Date().toISOString();
        a.currentSessionId = `sess-${id}`;
        a.status = 'idle';
      }
      return {
        lead: tokens.terminalTokenOf('lead') as string, w: tokens.terminalTokenOf('w') as string, x: tokens.terminalTokenOf('x') as string,
        wRun: tokens.mintRunToken('w').token as string, instance: tokens.tarsInstanceId() as string,
      };
    }, { dist });
    const shared = fs.readFileSync(path.join(home, '.tars-private', 'api-token'), 'utf8').trim();
    const lead = mcpAs(home, project, port, 'lead', ids.lead, ids.instance);
    const w = mcpAs(home, project, port, 'w', ids.w, ids.instance);
    const wRun = mcpAs(home, project, port, 'w', ids.wRun, ids.instance);
    servers.push(lead, w, wRun);

    // a. Lead's message to W, typed into W's terminal as before.
    const sent = await lead.call('send_message', { id: 'w', message: MESSAGE });
    await expect.poll(() => bytes('w').includes(MESSAGE), { timeout: 30_000 }).toBe(true);
    const typedLines = bytes('w').split(/\r|\n|\x1b\[20[01]~/).filter(Boolean);
    const typedHeader = typedLines[typedLines.findIndex((l) => l === MESSAGE) - 1] ?? '';

    // b. W reads it, twice.
    const first = await w.call('inbox_read', {});
    const second = await w.call('inbox_read', {});
    // c. Nobody else reads it.
    const get = async (token: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/agents/w/inbox`, { headers: { Authorization: `Bearer ${token}` } });
      return { status: r.status, body: await r.text() };
    };
    const byX = await get(ids.x);
    const byShared = await get(shared);
    const byRun = await wRun.call('inbox_read', {});
    // d. The window's listing.
    const listed = await page.evaluate(() => (window as unknown as Api).electronAPI.agent.inbox('w'));
    const listedX = await page.evaluate(() => (window as unknown as Api).electronAPI.agent.inbox('x'));
    keep({ sent, typedHeader, wBytes: bytes('w'), first, second, byX, byShared, byRun, listed, listedX });

    expect.soft(sent.isError, sent.text).toBe(false);
    expect.soft(typedHeader, 'the line typed before the message').toMatch(/^Message from agent "Lead" \("lead"\)/);
    expect.soft(first.isError, first.text).toBe(false);
    expect.soft(first.text.split('\n').slice(0, 2), 'the line typed, then the message').toEqual([typedHeader, MESSAGE]);
    expect.soft(first.text).toContain('typed into your terminal');
    expect.soft(second.text, 'read again in the same session (C6)').toContain(MESSAGE);
    expect.soft(byX.status, 'X\'s terminal token').toBe(403);
    expect.soft(byX.body).not.toContain(MESSAGE);
    expect.soft(byShared.status, 'the shared token').toBe(403);
    expect.soft(byShared.body).not.toContain(MESSAGE);
    expect.soft(byRun.isError, 'a delegated run\'s token of W').toBe(true);
    expect.soft(byRun.text).not.toContain(MESSAGE);
    const entry = listed.find((e) => e.text === MESSAGE);
    expect.soft(entry?.state, 'listed in the window').toBe('typed');
    expect.soft(entry?.typedIntoSession).toBe('sess-w');
    expect.soft(entry?.header).toBe(typedHeader);
    expect.soft(entry?.reads.map((r) => r.session), 'read twice by W\'s session').toEqual(['sess-w', 'sess-w']);
    expect.soft(listedX.some((e) => e.text === MESSAGE), 'nothing of it in X\'s inbox').toBe(false);
  } finally {
    for (const s of servers) s.kill();
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
