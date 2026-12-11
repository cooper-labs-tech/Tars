// E2E: the last 30 days of conversations taken up as agents (3.0.0's first run, "Celles des 30 jours"), through the
// window's channels (electronAPI.conversations), in a sandbox Tars with recording stand-in claude and codex set as its
// CLIs. The plan and the Audit's read of it: reports/resume-30-days/PLAN.md and AUDIT.md in the project folder.
//
// The sandbox home holds, as the CLIs write them (formats measured on claude 2.1.345 and codex 0.163):
// - a Claude Code conversation of the user's in ~/work/shop, recorded in bypass, titled with a key in it;
// - one Tars began (its first message Tars's identity line), and one under a project's .worktrees/;
// - a codex conversation in ~/work/api, whose rollout recorded approval policy never;
// - a transcript planted with cwd set to the home folder.
// How it fails, written before the code:
// 1. The listing shows Tars's own conversations, a planted folder as one to take up, or the title's key.
// 2. Taking up makes an agent named after the title, or on a folder that fails a project's guards.
// 3. The agent does not start on its conversation: claude without `--resume <id>`, codex without `resume <id>`.
// 4. It starts in the transcript's mode (bypass, never): it starts in the window's mode for a new agent, explicitly.
// 5. A second take-up makes it twice.
// Its artefact: values.json, launches.jsonl (each stand-in launch, its argv), and end.png.
// Red on main 2a1e39ae1e: no electronAPI.conversations.
import { test, expect, _electron as electron } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchSandboxed, recordValues, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

const PORT = apiPort(31314);
const DAY = 86_400_000;
const CLAUDE_ID = '5b1d2c3e-1111-4aaa-8bbb-111111111111';
const TARS_ID = '5b1d2c3e-2222-4aaa-8bbb-222222222222';
const TREE_ID = '5b1d2c3e-3333-4aaa-8bbb-333333333333';
const PLANT_ID = '5b1d2c3e-4444-4aaa-8bbb-444444444444';
const CODEX_ID = '019b1d2c-5555-7aaa-8bbb-555555555555';
/** A key-shaped string, made at run time: no key-shaped text in the repository for a scanner to stop on. */
const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'].join('-');

/** A CLI that answers --version and --help, and otherwise records its argv and holds its terminal. */
function recorder(dir: string, name: string, version: string, help: string): string {
  return writeNodeCli(path.join(dir, name), `
const fs = require('fs');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') { console.log(${JSON.stringify(version)}); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'u@example.com', orgId: '11111111-1111-4111-8111-111111111111' })); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using an API key'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(path.join(dir, 'launches.jsonl'))}, JSON.stringify({ cli: ${JSON.stringify(name)}, args, cwd: process.cwd() }) + '\\n');
setInterval(() => {}, 60000);
`);
}

const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');
const iso = (ago: number) => new Date(Date.now() - ago).toISOString();

function claudeTranscript(home: string, folder: string, id: string, first: string, title?: string) {
  const dir = path.join(home, '.claude', 'projects', enc(folder));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), [
    { type: 'permission-mode', permissionMode: 'bypassPermissions', sessionId: id },
    { type: 'user', sessionId: id, cwd: folder, timestamp: iso(DAY + 60_000), uuid: 'u1', message: { role: 'user', content: first } },
    { type: 'session-owner', accountUuid: 'x', organizationUuid: '11111111-1111-4111-8111-111111111111', sessionId: id, via: 'oauth' },
    ...(title ? [{ type: 'ai-title', aiTitle: title, sessionId: id }] : []),
    { type: 'assistant', sessionId: id, cwd: folder, timestamp: iso(DAY), uuid: 'a1', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }] } },
  ].map(o => JSON.stringify(o)).join('\n') + '\n');
}

function seed() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-resume-30-')));
  const shop = path.join(home, 'work', 'shop');
  const api = path.join(home, 'work', 'api');
  const bin = path.join(home, 'stand-in');
  for (const d of [path.join(home, '.tars'), bin, shop, api, path.join(shop, '.worktrees', 'feat', 'x')]) fs.mkdirSync(d, { recursive: true });
  claudeTranscript(home, shop, CLAUDE_ID, 'please help with the shop', `Ship the checkout with ${KEY}`);
  claudeTranscript(home, shop, TARS_ID, '[Tars: you are agent "Lead - shop" (id 1), orchestrator of project /shop.] go');
  claudeTranscript(home, path.join(shop, '.worktrees', 'feat', 'x'), TREE_ID, 'work in the tree');
  claudeTranscript(home, home, PLANT_ID, 'planted');
  const day = path.join(home, '.codex', 'sessions', '2026', '12', '10');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-12-10T10-00-00-${CODEX_ID}.jsonl`), [
    { timestamp: iso(DAY), type: 'session_meta', payload: { id: CODEX_ID, session_id: CODEX_ID, cwd: api, source: 'cli', timestamp: iso(DAY), originator: 'codex_cli_rs', cli_version: '0.163.0' } },
    { timestamp: iso(DAY), type: 'turn_context', payload: { cwd: api, approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' }, model: 'gpt-5.5-codex', turn_id: 't1' } },
    { timestamp: iso(DAY), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'speed up the api' }] } },
  ].map(o => JSON.stringify(o)).join('\n') + '\n');
  fs.writeFileSync(path.join(home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: CODEX_ID, thread_name: 'Speed up the API', updated_at: iso(DAY) }) + '\n');
  const claude = recorder(bin, 'claude', '2.1.345 (Claude Code)', 'Usage: claude [options]\n  --resume\n  --permission-mode <mode>\n  --model <model>');
  const codex = recorder(bin, 'codex', 'codex-cli 0.163.0', 'Usage: codex [OPTIONS]\n  -a, --ask-for-approval <APPROVAL_POLICY>\n  -s, --sandbox <SANDBOX_MODE>\n      --approve-for-me\n      --dangerously-bypass-approvals-and-sandbox\n  -m, --model <MODEL>');
  fs.writeFileSync(path.join(home, '.tars', 'agents.json'), '[]');
  fs.writeFileSync(path.join(home, '.tars', 'projects.json'), JSON.stringify([shop], null, 2));
  fs.writeFileSync(path.join(home, '.tars', 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { claude, codex },
  }, null, 2));
  return { home, shop, api, bin };
}

test('the last 30 days of conversations are listed, taken up as agents, and each starts on its own conversation in Tars\'s mode', async () => {
  test.setTimeout(5 * 60_000);
  const OUT = test.info().outputPath();
  fs.mkdirSync(OUT, { recursive: true });
  const { home, shop, api, bin } = seed();
  const values: Record<string, unknown> = {};
  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: `${DEV_URL}/`, DOROTHY_API_PORT: PORT, DOROTHY_E2E: '1' },
  });
  const launches = path.join(bin, 'launches.jsonl');
  const launched = (): Array<{ cli: string; args: string[]; cwd: string }> => (fs.existsSync(launches) ? fs.readFileSync(launches, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: { agent?: unknown } }).electronAPI?.agent, null, { timeout: 300_000 });
    const call = (fn: string, args: unknown[]) => page.evaluate(([f, a]) => {
      const [ns, name] = (f as string).split('.');
      const api = (window as unknown as { electronAPI: Record<string, Record<string, (...x: unknown[]) => unknown>> }).electronAPI;
      if (!api[ns]?.[name]) throw new Error(`electronAPI.${f} is not there`);
      return api[ns][name](...(a as unknown[]));
    }, [fn, args] as const);

    // 1. Listed: the user's two conversations, the planted folder with why; Tars's own counted; no key.
    const list = await call('conversations.listRecent', [{ days: 30 }]) as { conversations: Array<Record<string, unknown>>; skipped: Record<string, number> };
    values.list = list;
    expect(JSON.stringify(list)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    const byId = Object.fromEntries(list.conversations.map(c => [c.id as string, c]));
    expect(Object.keys(byId).sort()).toEqual([CODEX_ID, CLAUDE_ID, PLANT_ID].sort());
    expect(byId[CLAUDE_ID]).toMatchObject({ provider: 'claude', folder: shop, folderIssue: null, held: null });
    expect(byId[CODEX_ID]).toMatchObject({ provider: 'codex', folder: api, title: 'Speed up the API', folderIssue: null });
    expect(byId[PLANT_ID]).toMatchObject({ folderIssue: expect.any(String) });
    expect(list.skipped.begunByTars).toBe(2);

    // 2. Taken up: two agents, named after their folder and date, the planted one refused.
    const took = await call('conversations.takeUp', [{ keys: [`claude:${CLAUDE_ID}`, `codex:${CODEX_ID}`, `claude:${PLANT_ID}`] }]) as { results: Array<Record<string, unknown>> };
    values.took = took;
    expect(took.results.map(r => (r.success ? 'ok' : r.code))).toEqual(['ok', 'ok', 'folder-unsafe']);
    const agents = await page.evaluate(() => (window as unknown as { electronAPI: { agent: { list(): Promise<Array<Record<string, unknown>>> } } }).electronAPI.agent.list());
    values.agents = agents.map(a => ({ name: a.name, provider: a.provider, projectPath: a.projectPath, permissionMode: a.permissionMode, resumableSessionId: a.resumableSessionId }));
    const claudeAgent = agents.find(a => a.resumableSessionId === CLAUDE_ID);
    const codexAgent = agents.find(a => a.resumableSessionId === CODEX_ID);
    expect(claudeAgent).toMatchObject({ provider: 'claude', projectPath: shop, role: 'worker' });
    expect(codexAgent).toMatchObject({ provider: 'codex', projectPath: api, role: 'worker' });
    expect(String(claudeAgent?.name)).toMatch(/^shop \d{4}-\d{2}-\d{2}$/);
    expect(String(codexAgent?.name)).toMatch(/^api \d{4}-\d{2}-\d{2}$/);
    expect(agents.some(a => a.projectPath === home)).toBe(false);
    expect(launched()).toEqual([]);

    // 5. A second take-up makes nothing.
    const again = await call('conversations.takeUp', [{ keys: [`claude:${CLAUDE_ID}`] }]) as { results: Array<Record<string, unknown>> };
    expect(again.results[0]).toMatchObject({ success: false, code: 'held' });

    // 3, 4. Started: each on its conversation, in the window's mode for a new agent (auto), explicitly.
    for (const a of [claudeAgent, codexAgent]) await page.evaluate(id => (window as unknown as { electronAPI: { agent: { start(p: unknown): Promise<unknown> } } }).electronAPI.agent.start({ id, prompt: '' }), a?.id);
    await expect.poll(() => launched().length, { timeout: 90_000 }).toBe(2);
    const runs = launched();
    fs.copyFileSync(launches, path.join(OUT, 'launches.jsonl'));
    values.launches = runs;
    const c = runs.find(r => r.cli === 'claude')!;
    expect(c.args.join(' ')).toContain(`--resume ${CLAUDE_ID}`);
    expect(c.args.join(' ')).toContain('--permission-mode auto');
    expect(c.args).not.toContain('--dangerously-skip-permissions');
    const x = runs.find(r => r.cli === 'codex')!;
    // `codex resume [OPTIONS] <SESSION_ID>`: Tars puts its options after the subcommand and the session before the prompt (codex-provider.ts).
    expect(x.args[0]).toBe('resume');
    expect(x.args).toContain(CODEX_ID);
    expect(x.args.join(' ')).toMatch(/--approve-for-me|--ask-for-approval never --sandbox workspace-write/);
    expect(x.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');

    await page.screenshot({ path: path.join(OUT, 'end.png') });
  } finally {
    recordValues(values);
    await app.close().catch(() => {});
  }
});
