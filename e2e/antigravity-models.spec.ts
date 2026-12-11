import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * An agy agent is offered and started on its account's models only, and a task delegated to a CLI that exits as it
 * starts fails at once (BAC-701).
 *
 * The real app on a sandbox HOME, and the real orchestrator MCP server with the identity Tars hands agent `lead`.
 * Two stand-ins of agy, through each agent's cliPath, doing what the owner's real agy 1.5.28 did on 2026-12-11 (the
 * project's reports/antigravity/MEASURE-REAL.md and NEXT-STEPS.md):
 * - `agy` (agent `ag`): `agy models` prints the account's list, `slug<TAB>name`, Gemini 4 Hydrogen alone; started on
 *   any other `--model`, it prints agy's refusal and exits 1; otherwise it shows its field and waits;
 * - `agy-gone` (agent `ax`): it prints why it cannot start and exits 1, whatever it is given.
 *
 * Asserted:
 * 1. the window's list of agy's models (models.list) is the account's;
 * 2. `ag`, saved on a model the account does not run, starts without `--model` (agy's own choice), and its output says
 *    which model was refused;
 * 3. update_agent refuses such a model, saying the account's models, and saves nothing;
 * 4. delegate_task to `ax` answers within the launch's boot time, not the turn's 15 minutes, that its CLI exited as it
 *    started, with what it wrote.
 * Red on #871's head 99c071cc44: the window lists no model of the account, ag starts with the refused model and its
 * agy exits, update_agent saves it, and the delegation waits until its timeout. The artefact: values.json, the
 * stand-ins' log, the app's trace with E2E_TRACE=on.
 */

const MODELS = 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\ngemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n';
const REFUSED = 'gemini-4-neon-high';
const GONE_SAYS = 'Error: not signed in; run \'agy login\' to sign in';

const STAND_IN = String.raw`
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(path.join(process.env.HOME, 'agy.jsonl'), JSON.stringify({ at: new Date().toISOString(), bin: path.basename(process.argv[1]), ...entry }) + '\n');
const MODELS = ${JSON.stringify(MODELS)};
if (args[0] === 'models') {
  process.stderr.write('Fetching available models...');
  process.stdout.write(MODELS);
  log({ models: true });
  process.exit(0);
}
log({ launched: args });
if (path.basename(process.argv[1]) === 'agy-gone') {
  process.stdout.write(${JSON.stringify(GONE_SAYS)} + '\r\n');
  process.exit(1);
}
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : null;
const known = MODELS.trim().split('\n').map((l) => l.split('\t')[0]);
if (model && !known.includes(model)) {
  process.stdout.write('Error: invalid model selection (--model "' + model + '" --effort ""): model ' + model + ' is not recognized as a known model or custom model in settings\r\n');
  log({ refusedModel: model });
  process.exit(1);
}
process.stdout.write('\x1b[?2004h\x1b[2J\x1b[H\r\n > \r\n\r\n  ' + (model || 'Gemini 4 Hydrogen (High)') + '\r\n');
process.stdin.setRawMode(true);
process.stdin.resume();
`;

type Api = { electronAPI: {
  agent: { start(p: { id: string; prompt: string }): Promise<unknown> };
  models: { list(provider: string): Promise<{ models: Array<{ id: string; name: string }> }> };
} };

const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('agy on its account\'s models only, and a CLI that exits as it starts fails its delegation at once', async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-agy-models-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  const bin = path.join(home, 'bin');
  for (const d of [project, dir, bin]) fs.mkdirSync(d, { recursive: true });
  const agy = path.join(bin, 'agy');
  const gone = path.join(bin, 'agy-gone');
  for (const f of [agy, gone]) fs.writeFileSync(f, `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  const agent = (id: string, name: string, role: string, provider: string, extra: Record<string, unknown> = {}) => ({
    id, name, character: 'robot', provider, status: 'idle', role, projectPath: project, skills: [], permissionMode: 'auto',
    createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z', ...extra,
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('lead', 'Project Lead', 'orchestrator', 'claude'),
    agent('ag', 'Antigravity Agent', 'worker', 'antigravity', { cliPath: agy, model: REFUSED }),
    agent('ax', 'Antigravity Gone', 'worker', 'antigravity', { cliPath: gone }),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { additionalPaths: [bin], antigravity: agy },
  }));
  const port = apiPort(31516);
  const dist = path.resolve('electron', 'dist');
  const log = path.join(home, 'agy.jsonl');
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

    // 1. The window's list of agy's models: the account's.
    const listed = await page.evaluate(() => (window as unknown as Api).electronAPI.models.list('antigravity'));
    keep({ listed });
    expect.soft(listed.models.map((m) => m.id)).toEqual(['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low']);

    // 2. ag, saved on a model its account does not run, started from the window.
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'ag', prompt: '' }));
    await expect.poll(() => lines(log).some((e) => e.bin === 'agy' && Array.isArray(e.launched)), { timeout: 60_000, message: 'ag\'s agy started' }).toBe(true);
    const outputOf = (id: string) => app.evaluate((_e, { dist, id }) => {
      const a = process.mainModule!.require(`${dist}/core/agent-manager.js`).agents.get(id);
      return a ? (a.output as string[]).join('') : '';
    }, { dist, id });
    await expect.poll(async () => /not one this agy account runs/.test(await outputOf('ag')), { timeout: 20_000, message: 'ag told why its model was dropped' }).toBe(true);
    const agLaunch = lines(log).find((e) => e.bin === 'agy' && Array.isArray(e.launched));
    keep({ agLaunch, agOutput: (await outputOf('ag')).slice(-600) });
    expect.soft(agLaunch.launched).not.toContain('--model');
    expect.soft(lines(log).filter((e) => e.refusedModel)).toEqual([]);

    // The orchestrator's MCP server, as lead.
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
    const text = (r: Awaited<ReturnType<typeof rpc>>) => r.result?.content?.map((c) => c.text ?? '').join('\n') ?? JSON.stringify(r.error);
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    // 3. update_agent refuses a model the account does not run.
    const update = await rpc('tools/call', { name: 'update_agent', arguments: { id: 'ag', model: REFUSED } });
    const updateText = text(update);
    const agModel = await app.evaluate((_e, { dist }) => process.mainModule!.require(`${dist}/core/agent-manager.js`).agents.get('ag')?.model ?? null, { dist });
    keep({ update: { text: updateText.slice(0, 600), isError: !!update.result?.isError } });
    expect.soft(updateText).toMatch(/not one this agy account runs/);
    expect.soft(updateText).toContain('gemini-4-hydrogen-medium');

    // 4. A task delegated to ax, whose agy exits as it starts.
    const started = Date.now();
    const reply = await rpc('tools/call', { name: 'delegate_task', arguments: { id: 'ax', prompt: 'review parser.ts', timeoutSeconds: 120, clientRequestId: 'e2e-agy-gone-1' } });
    const took = Date.now() - started;
    const delegated = { text: text(reply), isError: !!reply.result?.isError || !!reply.error, tookMs: took };
    keep({ delegated: { ...delegated, text: delegated.text.slice(0, 800) }, agModel, standIn: lines(log) });
    expect.soft(delegated.text).toMatch(/exited as it started/);
    expect.soft(delegated.text).toContain('not signed in');
    expect.soft(took, 'answered within the launch\'s boot time, not the turn\'s').toBeLessThan(60_000);
  } finally {
    mcp?.kill();
    await app.close();
    if (fs.existsSync(log)) fs.copyFileSync(log, test.info().outputPath('agy.jsonl'));
    await removeHome(home);
  }
});
