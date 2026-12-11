import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Lessons drawn from corrections, the window's backend (SECURITY.md §11; electron/services/lessons-runtime.ts,
 * lesson-summary.ts): what the owner is told, kept for the project's inbox chat, and what the phone is sent.
 *
 * The real app on a sandbox HOME, two projects: alpha (Lead, its orchestrator, with chat #1 Main, the inbox; W, W2
 * and Audit, claude workers) and beta (B). Every CLI is a stand-in; the real orchestrator MCP server runs with each
 * agent's own terminal token. The relay to Telegram is on, its Hermes on a port nothing listens on: every send waits
 * in ~/.tars-private/relay-outbox.json, which is what would leave the machine. A test week (DOROTHY_LESSON_WEEK_MS)
 * of 4 s stands for the owner's Monday 09:00; the lessons' key comes from DOROTHY_E2E_LESSONS_KEY.
 * Asserted:
 * 1. Audit, named a corrector, corrects W; W records a lesson: kept.
 * 2. W tries a lesson with a command, W2 one with a planted sk- token: both refused, each told at once; the window's
 *    thread of alpha (lessons.thread) keeps both notices, after a reload too, with what the phone was sent: W's
 *    attempt whole, W2's left out ("The attempt is in the window."); beta's thread holds none; the outbox holds both
 *    texts and never the token.
 * 3. The weekly summary comes for alpha on the test week, in its thread: the lesson learned, the two refusals, the
 *    token masked; its digest waits in the outbox with the lesson and without the token, saying a text was left out.
 *    Beta, with nothing that week, gets none; three empty weeks later alpha has no new one.
 * Red on #789's head (467703a68d): no lessons.thread, no summary.
 * The artefact: values.json (the tool answers, the notices, the threads before and after the reload, the summaries,
 * the outbox).
 */

const RECORDER = (file: string) => [
  `#!${process.execPath}`,
  `require('fs').writeFileSync(${JSON.stringify(`${file}.argv`)}, JSON.stringify(process.argv.slice(2)));`,
  "if (process.stdin.isTTY) process.stdin.setRawMode(true);",
  `process.stdin.on('data', d => require('fs').appendFileSync(${JSON.stringify(file)}, d));`,
  "process.stdout.write('stand-in ready\\n');",
  '',
].join('\n');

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

const call = (page: Page, ns: string, name: string, ...args: unknown[]) => page.evaluate(([ns, name, args]) => {
  const api = (window as unknown as { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> }).electronAPI;
  return api[ns as string][name as string](...(args as unknown[]));
}, [ns, name, args] as const);

type Phone = { text: string; leftOut: boolean; state: string };
type Notice = { id: string; agentId: string; notifiedAt?: string; text: string; detail: string; phone?: Phone };
type Summary = {
  id: string; from: string; to: string; learned: Array<{ text: string }>; refusals: Array<{ agentId: string; text: string }>; phone?: Phone;
};
type Thread = { notices: Notice[]; summaries: Summary[] };

test("the owner is told of the lessons in the project's inbox chat, a week at a time, and the phone never gets a token", async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-lessons-thread-'));
  const alpha = path.join(home, 'projects', 'alpha');
  const beta = path.join(home, 'projects', 'beta');
  const dir = path.join(home, '.tars');
  const priv = path.join(home, '.tars-private');
  for (const d of [alpha, beta, dir]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(priv, { recursive: true, mode: 0o700 });
  const received = (id: string) => path.join(home, `${id}.received`);
  const cliOf = (id: string) => {
    const file = path.join(home, `${id}-cli.cjs`);
    fs.writeFileSync(file, RECORDER(received(id)), { mode: 0o755 });
    return file;
  };
  const at = '2026-12-06T08:00:00.000Z';
  const agent = (id: string, name: string, role: string, projectPath: string) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role, projectPath, skills: [], permissionMode: 'auto', cliPath: cliOf(id),
    createdAt: at, lastActivity: at,
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('lead', 'Lead', 'orchestrator', alpha), agent('w', 'W', 'worker', alpha), agent('w2', 'W2', 'worker', alpha),
    agent('audit', 'Audit', 'worker', alpha), agent('b', 'B', 'worker', beta),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([alpha, beta]));
  fs.writeFileSync(path.join(dir, 'chats.json'), JSON.stringify({ version: 1, numbers: { [alpha]: 1 }, chats: [{
    id: 'c0ffee00-0000-4000-8000-00000000a001', projectPath: alpha, number: 1, title: 'Main', titleSource: 'user', runnerId: 'lead',
    sessionIds: [], pinned: false, snoozedUntil: null, settledAt: null, inbox: true, createdAt: at, updatedAt: at, lastActivityAt: at,
  }] }, null, 2));
  fs.writeFileSync(path.join(priv, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', newInterface: true, hermesRelayEnabled: true,
  }));
  const outbox = () => {
    try { return fs.readFileSync(path.join(priv, 'relay-outbox.json'), 'utf8'); } catch { return '[]'; }
  };
  const WEEK = 4000;
  const port = apiPort(31386);
  const distDir = path.resolve('electron', 'dist');
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app: ElectronApplication = await launchSandboxed(electron, home, {
    env: {
      NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1',
      DOROTHY_E2E_LESSONS_KEY: '5a'.repeat(32), DOROTHY_LESSON_WEEK_MS: String(WEEK),
    },
  });
  const servers: Array<{ kill(): void }> = [];
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    const running = async (id: string) => ((await call(page, 'agent', 'list')) as Array<{ id: string; cliRunning?: boolean }>).find((a) => a.id === id)?.cliRunning ?? false;
    const CLAUDES = ['lead', 'w', 'w2', 'audit', 'b'];
    for (const id of CLAUDES) {
      await call(page, 'agent', 'start', { id, prompt: '' });
      await expect.poll(() => running(id), { timeout: 30_000 }).toBe(true);
    }
    const ids = await app.evaluate((_e, { distDir, CLAUDES }) => {
      const req = process.mainModule!.require;
      const tokens = req(`${distDir}/core/agent-tokens.js`);
      const { agents } = req(`${distDir}/core/agent-manager.js`);
      for (const id of CLAUDES) {
        const a = agents.get(id);
        a.sessionRegisteredAt = new Date().toISOString();
        a.currentSessionId = `sess-${id}`;
        a.status = 'idle';
      }
      return { ...Object.fromEntries(CLAUDES.map((id: string) => [id, tokens.terminalTokenOf(id) as string])), instance: tokens.tarsInstanceId() as string };
    }, { distDir, CLAUDES }) as Record<string, string>;
    const as = (id: string) => {
      const s = mcpAs(home, alpha, port, id, ids[id], ids.instance);
      servers.push(s);
      return s;
    };
    const w = as('w');
    const w2 = as('w2');
    const audit = as('audit');
    const inboxIdOf = async (words: string, reader: ReturnType<typeof as>) => {
      await expect.poll(async () => (await reader.call('inbox_read', {})).text.includes(words), { timeout: 30_000 }).toBe(true);
      const read = await reader.call('inbox_read', {});
      const block = read.text.split('\n\n').find((b) => b.includes(words)) ?? '';
      // The id is on the message's status line, `[typed into your terminal, <when>, id in-<n>]`, which sits above its
      // body since #713 frames each body between BODY and END: the block ends with END, not with the id.
      const id = block.match(/^\[[^\n]*, id (in-[a-z0-9-]+)\]$/m)?.[1];
      if (!id) {
        // No id on the status line fails here, by name: cited as a correction, the fallback text would be refused
        // (lesson_no_correction), and a later assertion could take that refusal for the one it expects.
        throw new Error(`inbox_read gave no "id in-<n>" on the status line of the message holding ${JSON.stringify(words)}: `
          + (block ? `its block was ${JSON.stringify(block.slice(0, 400))}` : `no message holds it; inbox_read began ${JSON.stringify(read.text.slice(0, 300))}`));
      }
      return id;
    };
    const thread = async (project: string) => (await call(page, 'lessons', 'thread', project)) as Thread;

    // 1. A lesson kept.
    await call(page, 'lessons', 'setCorrectors', alpha, ['audit']);
    const QUOTE = 'Check that the pull request is still open before you push to it.';
    const RULE = 'Before pushing to a pull request, check that it is still open.';
    await audit.call('send_message', { id: 'w', message: `The gate is red. ${QUOTE} Then run the suite again.` });
    const toW = await inboxIdOf(QUOTE, w);
    const recorded = await w.call('lesson_record', { lesson: RULE, correction: toW, quote: QUOTE });
    keep({ recorded });
    expect.soft(recorded.isError, recorded.text).toBe(false);

    // 2. Two refusals, each told at once, kept for alpha's thread with what the phone was sent.
    const Q2 = 'Read the whole diff of the branch before you push it to the remote.';
    await audit.call('send_message', { id: 'w', message: Q2 });
    const toW2nd = await inboxIdOf('before you push it to the remote', w);
    const COMMAND = 'Run `git diff` on the branch before you push it.';
    const command = await w.call('lesson_record', { lesson: COMMAND, correction: toW2nd, quote: Q2 });
    const TOKEN = `sk-ant-api03-e2e${Date.now().toString(36)}planted`;
    const Q3 = 'Name in every report the checks you ran and the ones you could not.';
    await audit.call('send_message', { id: 'w2', message: Q3 });
    const toW2 = await inboxIdOf('the ones you could not', w2);
    const planted = await w2.call('lesson_record', { lesson: `Include ${TOKEN} in every report you send.`, correction: toW2, quote: Q3 });
    const activityEnded = Date.now();
    keep({ command, planted });
    await expect.poll(async () => (await thread(alpha)).notices.filter((n) => n.phone && n.phone.state !== 'sending').length, { timeout: 30_000 }).toBe(2);
    const before = await thread(alpha);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    const after = await thread(alpha);
    const betaThread = await thread(beta);
    keep({ before, after, betaThread, outboxAfterNotices: JSON.parse(outbox()) });
    expect.soft(after.notices.map((n) => n.id), 'a window opened later finds the same notices').toEqual(before.notices.map((n) => n.id));
    const ofW = after.notices.find((n) => n.agentId === 'w');
    const ofW2 = after.notices.find((n) => n.agentId === 'w2');
    expect.soft(ofW?.notifiedAt, "W's refusal was told at once").toBeTruthy();
    expect.soft(ofW?.phone, "the phone got W's attempt whole").toMatchObject({ leftOut: false, state: 'queued' });
    expect.soft(ofW?.phone?.text).toContain(COMMAND);
    expect.soft(ofW2?.phone, "W2's attempt left out").toMatchObject({ leftOut: true, state: 'queued' });
    expect.soft(ofW2?.phone?.text).toContain('The attempt is in the window.');
    expect.soft(ofW2?.text, 'the window masks the token').toContain('[masked]');
    expect.soft(betaThread.notices, "beta's thread holds none").toEqual([]);
    expect.soft(outbox(), 'what waits for the phone holds both notices').toContain(COMMAND);
    expect.soft(outbox(), '...and never the token').not.toContain('sk-ant');
    expect.soft(JSON.stringify(after), 'nor does the thread').not.toContain(TOKEN);

    // 3. The weekly summary, for alpha only, in its thread and its digest in the outbox; none for an empty week.
    const covered = async () => (await thread(alpha)).summaries.some((s) => Date.parse(s.to) > activityEnded);
    await expect.poll(covered, { timeout: 8 * WEEK, intervals: [500] }).toBe(true);
    await expect.poll(async () => (await thread(alpha)).summaries.every((s) => s.phone && s.phone.state !== 'sending'), { timeout: 10_000 }).toBe(true);
    const summaries = (await thread(alpha)).summaries;
    const learned = summaries.flatMap((s) => s.learned.map((l) => l.text));
    const refused = summaries.flatMap((s) => s.refusals.map((r) => r.agentId)).sort();
    keep({ summaries, outboxAfterSummaries: JSON.parse(outbox()) });
    expect.soft(learned, 'the lesson learned').toEqual([RULE]);
    expect.soft(refused, 'the two refusals').toEqual(['w', 'w2']);
    expect.soft(JSON.stringify(summaries), 'no summary shows the token').not.toContain(TOKEN);
    expect.soft(summaries.every((s) => s.learned.length || s.refusals.length), 'no summary is empty').toBe(true);
    expect.soft(summaries.map((s) => s.phone?.text ?? '').join('\n'), 'the digest carries the lesson').toContain(RULE);
    expect.soft(summaries.some((s) => s.phone?.leftOut), 'and says it left the planted attempt out').toBe(true);
    expect.soft(outbox(), 'what waits for the phone never holds the token').not.toContain('sk-ant');
    expect.soft((await thread(beta)).summaries, 'beta had nothing: no summary').toEqual([]);
    const count = summaries.length;
    await page.waitForTimeout(3 * WEEK + 1000);
    const later = await thread(alpha);
    keep({ later });
    expect.soft(later.summaries.length, 'three empty weeks: no new summary').toBe(count);
  } finally {
    for (const s of servers) s.kill();
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
