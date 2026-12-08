import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';
import { writeFakeClis } from './fake-clis.mjs';

/**
 * A message reaches every CLI Tars runs, while its CLI boots and when it has none (the owner, 2026-12-08: "n'oublie pas
 * que l'on doit gérer n'importe quel harness, pas que claude cli", after six tasks given to asleep claude agents never
 * ran). Each CLI's prompt takes keys at its own moment, and some draw a screen before it.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A message arrives while a CLI with no Claude Code hooks boots (codex, gemini, opencode, pi, grok, amp): Tars
 *    types it the moment the process runs, before its screen reads keys, and it is lost.
 * 2. Qwen Code reads no keys until its SessionStart hooks have ended and its field is drawn (measured on 0.25.2):
 *    Tars types once that hook's first post registers the session, while the hook still runs, and it is lost.
 * 3. Gemini CLI, Qwen Code's base, registers its session too, and Tars does not wait for it at all.
 * 4. codex 0.163 draws its update menu before the session (measured: "1. Update now (runs `npm install -g
 *    @openai/codex`)" selected): the task on its command line waits, and a message's Enter starts a global npm install.
 * 5. amp's task is typed 2 s after it starts: a message sent meanwhile goes in first, or into a screen not ready.
 * 6. An agent woken from sleep, or started cold, on a message (its launch task) never runs it, whichever CLI it is.
 *
 * Nine agents, one per CLI: claude, codex, Qwen Code, gemini, opencode, pi, amp, grok, and OpenRouter (a key provider
 * on the claude binary). Their CLIs are the stand-ins of e2e/fake-clis.mjs and e2e/fake-codex.mjs with `readiness` on:
 * each drops what is typed before its screen takes keys, as measured on claude 2.1.339, codex 0.163 and qwen 0.25.2,
 * and as assumed for the five not installed here (fake-clis.mjs READY says which); codex's home names a newer version,
 * so its update menu is drawn unless the check is off. Phase 1: each started bare from the window, and messaged at
 * once (send_message, from the project's orchestrator), while its CLI boots. Phase 2: each put to sleep where Tars can
 * (claude, OpenRouter, Qwen Code, codex), else stopped, then messaged: the message is its launch task.
 * The artefact: values.json (every cell, what each CLI logged: drops, update menus, turns), a screenshot.
 */

type Target = { id: string; provider: string; fake: string; sleeps: boolean };
const TARGETS: Target[] = [
  { id: 'd-claude', provider: 'claude', fake: 'claude', sleeps: true },
  { id: 'd-codex', provider: 'codex', fake: 'codex', sleeps: true },
  { id: 'd-qwen', provider: 'qwen-code', fake: 'qwen-code', sleeps: true },
  { id: 'd-gemini', provider: 'gemini', fake: 'gemini', sleeps: false },
  { id: 'd-opencode', provider: 'opencode', fake: 'opencode', sleeps: false },
  { id: 'd-pi', provider: 'pi', fake: 'pi', sleeps: false },
  { id: 'd-amp', provider: 'amp', fake: 'amp', sleeps: false },
  { id: 'd-grok', provider: 'grok', fake: 'grok', sleeps: false },
  { id: 'd-openrouter', provider: 'openrouter', fake: 'claude', sleeps: true },
];
const tag = (t: Target) => t.provider.replace(/[^a-z]/g, '');

type Rec = Record<string, unknown> & { agent?: string | null; turn?: boolean; text?: string; head?: string; launch?: boolean; argv?: string[]; dropped?: string; updateRun?: boolean; updateMenu?: string };
type Api = { electronAPI: { agent: {
  start(p: { id: string; prompt: string }): Promise<unknown>;
  stop(id: string, reason?: string): Promise<unknown>;
  get(id: string): Promise<{ id: string; status: string; cliRunning?: boolean; resumableSessionId?: string } | null>;
} } };

test.skip(process.platform === 'win32', 'the stand-ins run the hooks with /bin/sh and the sleep pass reads ps, as cli-matrix.spec.ts and agent-sleep.spec.ts');

test('a message reaches every CLI, while it boots and when it has none, whatever its prompt\'s readiness', async () => {
  test.setTimeout(8 * 60_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-delivery-every-cli-'));
  const project = path.join(home, 'projects', 'demo');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
  const fakes = writeFakeClis(home, undefined, { readiness: true }) as Record<string, string>;
  const bin = path.join(home, 'bin');
  // codex's last update check found a newer version, none dismissed: its menu is drawn unless the check is off.
  fs.writeFileSync(path.join(home, '.codex', 'version.json'), JSON.stringify({ latest_version: '0.174.0', last_checked_at: new Date().toISOString(), dismissed_version: null }));
  const lead = { id: 'd-lead', name: 'Project Lead', provider: 'claude', role: 'orchestrator', cliPath: fakes.claude };
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([lead, ...TARGETS.map((t) => ({ id: t.id, name: `${t.provider} agent`, provider: t.provider, role: 'worker', cliPath: fakes[t.fake] }))].map((a) => ({
    character: 'robot', status: 'idle', projectPath: project, skills: [], permissionMode: 'bypass', createdAt: '2026-12-08T08:00:00.000Z', lastActivity: '2026-12-08T08:00:00.000Z', ...a,
  })), null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9',
    cliPaths: { claude: fakes.claude, codex: fakes.codex, gemini: fakes.gemini, opencode: fakes.opencode, pi: fakes.pi, amp: fakes.amp, grok: fakes.grok, qwencode: fakes['qwen-code'], additionalPaths: [bin] },
    codexEnabled: true, geminiEnabled: true, opencodeEnabled: true, piEnabled: true, ampEnabled: true, grokEnabled: true, qwenEnabled: true, openRouterEnabled: true,
    openRouterApiKey: 'sk-or-e2e-delivery-0000',
  }));
  const port = apiPort(31305);
  const dist = path.resolve('electron', 'dist');
  const lines = (file: string): Rec[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) as Rec; } catch { return {}; } }) : []);
  /** Every record of one agent's CLI: its own lines in fake-cli.jsonl, or codex's file (one codex agent). */
  const recs = (t: Target): Rec[] => (t.fake === 'codex' ? lines(path.join(home, 'fake-codex.jsonl')) : lines(path.join(home, 'fake-cli.jsonl')).filter((r) => r.agent === t.id));
  // A turn's head and its end: a message typed into a running CLI is followed by what Tars owes it (its guide), so its
  // words are at the head of a long first turn, and a launch task's at its end.
  const ran = (t: Target, words: string) => recs(t).find((r) => r.turn && (String(r.text ?? '').includes(words) || String(r.head ?? '').includes(words)));

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  const appLog = test.info().outputPath('app.log');
  app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
  app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
  const cells: Array<{ cli: string; phase: string; ok: boolean; detail: string }> = [];
  const values: Record<string, unknown> = {};
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    const get = (id: string) => page.evaluate((i) => (window as unknown as Api).electronAPI.agent.get(i), id);

    // The project's orchestrator sends the messages, as its send_message does: its own token, never the shared one.
    const token = await app.evaluate((_e, { dist }) => process.mainModule!.require(`${dist}/core/agent-tokens.js`).mintRunToken('d-lead').token as string, { dist });
    const send = async (id: string, message: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/agents/${id}/message`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Tars-Caller-Id': 'd-lead' }, body: JSON.stringify({ message }),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    /** Until every CLI ran its words, or the time is up: a run where some never do says so for all. */
    const waitAll = async (words: (t: Target) => string, ms: number) => {
      const until = Date.now() + ms;
      while (Date.now() < until && !TARGETS.every((t) => ran(t, words(t)))) await new Promise((r) => setTimeout(r, 500));
    };
    const what = (t: Target, since: number) => recs(t).slice(since).filter((r) => r.dropped !== undefined || r.updateRun || r.updateMenu || r.launch || r.turn || r.ignoredOnUpdateMenu)
      .map((r) => (r.dropped !== undefined ? `dropped ${JSON.stringify(String(r.dropped).slice(0, 40))} at ${r.afterMs} ms` : r.updateRun ? 'update run' : r.updateMenu ? 'update menu drawn' : r.launch ? `launch ${JSON.stringify((r.argv ?? []).filter((a) => /^(resume|fork|--resume)$/.test(a)))}` : r.turn ? `turn ${JSON.stringify(String(r.text).slice(-40))}` : 'ignored on the update menu'));

    // ── Phase 1: started bare, and messaged while it boots ──
    const before1 = Object.fromEntries(TARGETS.map((t) => [t.id, recs(t).length]));
    const sent1 = await Promise.all(TARGETS.map(async (t) => {
      await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.start({ id, prompt: '' }), t.id);
      return { id: t.id, ...(await send(t.id, `BOOT>> ECHO boot${tag(t)}`)) };
    }));
    await waitAll((t) => `BOOT>> ECHO boot${tag(t)}`, 60_000);
    for (const t of TARGETS) {
      const turn = ran(t, `BOOT>> ECHO boot${tag(t)}`);
      cells.push({ cli: t.provider, phase: 'boot', ok: !!turn, detail: `${JSON.stringify(sent1.find((s) => s.id === t.id)?.status)}; ${what(t, before1[t.id]).join(', ')}` });
    }
    values.sent1 = sent1;

    // ── Phase 2: asleep where it can be, else stopped, then messaged: the message is its launch task ──
    await new Promise((r) => setTimeout(r, 3_000));
    const sleepers = TARGETS.filter((t) => t.sleeps);
    const slept: Record<string, unknown> = {};
    const until = Date.now() + 60_000;
    while (Date.now() < until && sleepers.some((t) => slept[t.id] !== true)) {
      const outcome = await app.evaluate(async (_e, { dist, ids }) => {
        const req = process.mainModule!.require;
        const { agents } = req(`${dist}/core/agent-manager.js`);
        const back = new Date(Date.now() - 40 * 60_000).toISOString();
        for (const id of ids) { const a = agents.get(id); if (a && a.status !== 'asleep') { a.statusSince = back; a.lastTurnStartedAt = undefined; a.workHandedAt = undefined; } }
        return req(`${dist}/services/agent-sleep.js`).checkSleep() as Promise<Array<{ agentId: string; slept: boolean; why?: string }>>;
      }, { dist, ids: sleepers.map((t) => t.id) });
      for (const t of sleepers) {
        const o = outcome.find((x) => x.agentId === t.id);
        if ((await get(t.id))?.status === 'asleep') slept[t.id] = true;
        else if (o) slept[t.id] = o.why ?? o.slept;
      }
      if (sleepers.some((t) => slept[t.id] !== true)) await new Promise((r) => setTimeout(r, 1_000));
    }
    for (const t of TARGETS.filter((x) => !x.sleeps)) await page.evaluate((id) => (window as unknown as Api).electronAPI.agent.stop(id, 'e2e: a cold start on a message'), t.id);
    values.slept = slept;
    const before2 = Object.fromEntries(TARGETS.map((t) => [t.id, recs(t).length]));
    const sessions = Object.fromEntries(await Promise.all(TARGETS.map(async (t) => [t.id, (await get(t.id))?.resumableSessionId ?? null])));
    const sent2 = await Promise.all(TARGETS.map(async (t) => ({ id: t.id, ...(await send(t.id, `WAKE>> ECHO wake${tag(t)}`)) })));
    await waitAll((t) => `WAKE>> ECHO wake${tag(t)}`, 60_000);
    for (const t of TARGETS) {
      const turn = ran(t, `WAKE>> ECHO wake${tag(t)}`);
      const launch = recs(t).slice(before2[t.id]).find((r) => r.launch);
      const resumed = !!launch && (launch.argv ?? []).some((a) => a === '--resume' || a === 'resume') && (launch.argv ?? []).includes(String(sessions[t.id]));
      const ok = !!turn && (!t.sleeps || (slept[t.id] === true && resumed));
      cells.push({ cli: t.provider, phase: t.sleeps ? 'asleep' : 'stopped', ok, detail: `slept ${JSON.stringify(slept[t.id] ?? 'n/a')}, resumed ${resumed}; ${JSON.stringify(sent2.find((s) => s.id === t.id)?.status)}; ${what(t, before2[t.id]).join(', ')}` });
    }
    values.sent2 = sent2;
    values.cells = cells;
    recordValues(values);
    await stepShot(page, 'delivery-every-cli-agents');

    const red = cells.filter((c) => !c.ok);
    expect(red, `cells that did not run their message:\n${red.map((c) => `${c.cli} ${c.phase}: ${c.detail}`).join('\n')}`).toEqual([]);
    // And no codex ever ran its update from an agent's terminal.
    expect(lines(path.join(home, 'fake-codex.jsonl')).filter((r) => r.updateRun)).toEqual([]);
  } finally {
    values.cells = cells;
    recordValues(values);
    await app.close().catch(() => { /* gone */ });
    await removeHome(home).catch(() => { /* kept for a look */ });
  }
});
