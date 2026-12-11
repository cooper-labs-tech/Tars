import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The default correctors (reports/self-learning/PLAN.md §12 Q2, the Audit's binding of 07/12;
 * electron/services/default-correctors.ts): the project's Audit, QA and Design Reviewer teach without the owner's
 * confirmation, bound by id when the window names them, or once, by the version's migration at its first launch, before
 * the API answers. A name an agent gives binds nothing: the owner is offered it.
 *
 * The real app on a sandbox HOME, two projects: alpha (Lead, its orchestrator; W and W2, claude workers; Tars-QA,
 * Tars - Audit Engineer and Tars - Design Reviewer, named before the version; Auditorium) and beta (Beta lead; QA). The
 * CLIs are stand-ins that record what is typed into them; the real orchestrator MCP server runs with each agent's own
 * terminal token, as Tars hands it to that agent's CLI.
 * Asserted:
 * 1. the first launch binds alpha's three reviewers and beta's QA, not Auditorium, and keeps the notice of each
 *    project's for its thread;
 * 2. Lead's create_agent "QA" in alpha, and in beta with allowCrossProject, and its update_agent renaming W "QA",
 *    make no corrector: the owner is offered them;
 * 3. W, named "QA" by Lead, corrects W2 directly: W2's lesson is refused, lesson_not_a_corrector;
 * 4. the window's edit of the agent-named "QA" that keeps its name binds nothing; the window renaming W "QA Reviewer"
 *    binds it, and W's next correction teaches W2;
 * 5. the window creating a "Design Reviewer" binds it at once;
 * 6. the owner removes Tars-QA: the window renaming it "QA Two" does not bind it again;
 * 7. the owner empties beta's list: a "QA" the window creates there is offered, not bound;
 * 8. a second launch, after agents.json was edited by hand to add a "QA" to alpha, binds nothing and keeps the one
 *    notice.
 * Red on #801's head (b415a55cf9): nothing is bound at the first launch, and the correctors view offers nothing.
 * The artefact: values.json (the correctors and suggestions at each step, the tool answers, the notices).
 *
 * The second test: the correctors file cannot be written at the version's first launch (as on a full disk), with a
 * reviewer to bind. Asserted:
 * 1. Tars starts: the migration binds no one, records that it ran, and offers the reviewer;
 * 2. the window creating a "Design Reviewer" makes the agent, binds nothing, and offers it;
 * 3. the owner's Make it a corrector fails aloud: the window is told;
 * 4. the disk has room again: a second launch runs no migration, and the owner's click then takes.
 * Red on d776bb8e9a (the Audit's B1 of 07/12): the failed write throws out of the migration in app.whenReady, and Tars
 * quits before its window opens, at every launch.
 */

const RECORDER = (file: string) => [
  `#!${process.execPath}`,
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

type Correctors = { correctors?: string[]; suggested?: string[] };
type Thread = { defaultsBound?: { at: string; agents: Array<{ id: string; name: string }> } };

test("the window's names and the version's migration make the default correctors; an agent's names only offer them", async () => {
  test.setTimeout(300_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-default-correctors-'));
  const alpha = path.join(home, 'projects', 'alpha');
  const beta = path.join(home, 'projects', 'beta');
  const dir = path.join(home, '.tars');
  for (const d of [alpha, beta, dir]) fs.mkdirSync(d, { recursive: true });
  const received = (id: string) => path.join(home, `${id}.received`);
  const cliOf = (id: string) => {
    const file = path.join(home, `${id}-cli.cjs`);
    fs.writeFileSync(file, RECORDER(received(id)), { mode: 0o755 });
    return file;
  };
  const at = '2026-12-07T08:00:00.000Z';
  const agent = (id: string, name: string, role: string, projectPath: string) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role, projectPath, skills: [], permissionMode: 'auto',
    cliPath: cliOf(id), createdAt: at, lastActivity: at,
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent('lead', 'Lead', 'orchestrator', alpha), agent('w', 'W', 'worker', alpha), agent('w2', 'W2', 'worker', alpha),
    agent('qa', 'Tars-QA', 'worker', alpha), agent('au', 'Tars - Audit Engineer', 'worker', alpha),
    agent('dr', 'Tars - Design Reviewer', 'worker', alpha), agent('room', 'Auditorium', 'worker', alpha),
    agent('blead', 'Beta lead', 'orchestrator', beta), agent('bqa', 'QA', 'worker', beta),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([alpha, beta]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', newInterface: true }));
  const port = apiPort(31381);
  const distDir = path.resolve('electron', 'dist');
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const launch = () => launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: '5a'.repeat(32) },
  });
  const opened = async (app: ElectronApplication) => {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    return page;
  };

  let app: ElectronApplication = await launch();
  const servers: Array<{ kill(): void }> = [];
  try {
    let page = await opened(app);
    const correctors = (p: string) => call(page, 'lessons', 'correctors', p) as Promise<Correctors>;
    const thread = (p: string) => call(page, 'lessons', 'thread', p) as Promise<Thread>;

    // 1. The migration, before anything else could name an agent.
    const first = { alpha: await correctors(alpha), beta: await correctors(beta), alphaThread: (await thread(alpha)).defaultsBound, betaThread: (await thread(beta)).defaultsBound };
    keep({ '1-migration': first });
    expect(first.alpha).toEqual({ correctors: ['qa', 'au', 'dr'], suggested: [] });
    expect(first.beta).toEqual({ correctors: ['bqa'], suggested: [] });
    expect(first.alphaThread?.agents).toEqual([
      { id: 'qa', name: 'Tars-QA' }, { id: 'au', name: 'Tars - Audit Engineer' }, { id: 'dr', name: 'Tars - Design Reviewer' },
    ]);
    expect(first.betaThread?.agents).toEqual([{ id: 'bqa', name: 'QA' }]);

    // The stand-ins of Lead, W and W2, each with its own terminal token.
    const running = async (id: string) => ((await call(page, 'agent', 'list')) as Array<{ id: string; cliRunning?: boolean }>).find((a) => a.id === id)?.cliRunning ?? false;
    const CLAUDES = ['lead', 'w', 'w2'];
    for (const id of CLAUDES) {
      await call(page, 'agent', 'start', { id, prompt: '' });
      await expect.poll(() => running(id), { timeout: 30_000 }).toBe(true);
    }
    const SESSIONS: Record<string, string> = Object.fromEntries(CLAUDES.map((id, n) => [id, `5e55107e-0000-4000-8000-${String(n + 1).padStart(12, '0')}`]));
    const ids = await app.evaluate((_e, { distDir, CLAUDES, SESSIONS }) => {
      const req = process.mainModule!.require;
      const tokens = req(`${distDir}/core/agent-tokens.js`);
      const { agents } = req(`${distDir}/core/agent-manager.js`);
      for (const id of CLAUDES) {
        const a = agents.get(id);
        a.sessionRegisteredAt = new Date().toISOString();
        a.currentSessionId = SESSIONS[id];
        a.status = 'idle';
      }
      return { ...Object.fromEntries(CLAUDES.map((id: string) => [id, tokens.terminalTokenOf(id) as string])), instance: tokens.tarsInstanceId() as string };
    }, { distDir, CLAUDES, SESSIONS }) as Record<string, string>;
    const as = (id: string) => {
      const s = mcpAs(home, alpha, port, id, ids[id], ids.instance);
      servers.push(s);
      return s;
    };
    const lead = as('lead');
    const w = as('w');
    const w2 = as('w2');
    const statusOf = async (id: string) => ((await call(page, 'agent', 'list')) as Array<{ id: string; status?: string }>).find((a) => a.id === id)?.status;
    /** The turn a typed note opened, ended as Claude Code's Stop hook ends it (hooks/on-stop.sh): the stand-ins say nothing. */
    const turnEnds = async (id: string) => {
      await expect.poll(() => statusOf(id), { timeout: 30_000 }).toBe('running');
      const r = await fetch(`http://127.0.0.1:${port}/api/hooks/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ids[id]}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: id, hook: 'Stop', session_id: SESSIONS[id], status: 'idle' }),
      });
      expect(r.status, `${id}'s Stop hook: ${await r.text()}`).toBe(200);
      await expect.poll(() => statusOf(id), { timeout: 10_000 }).not.toBe('running');
    };
    const typedTo = (id: string) => (fs.existsSync(received(id)) ? fs.readFileSync(received(id), 'utf8') : '');
    /** W corrects W2 with `quote`; W2 records a lesson citing it, and the answer is returned. */
    const correctW2 = async (quote: string, rule: string) => {
      const sent = await w.call('send_message', { id: 'w2', message: `The gate is red. ${quote} Then run the suite again.` });
      expect(sent.isError, sent.text).toBe(false);
      await expect.poll(() => typedTo('w2').includes(quote), { timeout: 30_000 }).toBe(true);
      const read = await w2.call('inbox_read', {});
      const block = read.text.split('\n\n').find((b) => b.includes(quote)) ?? '';
      // The id is on the message's status line, `[typed into your terminal, <when>, id in-<n>]`, which sits above its
      // body since #713 frames each body between BODY and END: the block ends with END, not with the id.
      const correction = block.match(/^\[[^\n]*, id (in-[a-z0-9-]+)\]$/m)?.[1];
      if (!correction) {
        // No id on the status line fails here, by name: cited as a correction, the fallback text would be refused
        // (lesson_no_correction), and a later assertion could take that refusal for the one it expects.
        throw new Error(`inbox_read gave no "id in-<n>" on the status line of the message holding ${JSON.stringify(quote)}: `
          + (block ? `its block was ${JSON.stringify(block.slice(0, 400))}` : `no message holds it; inbox_read began ${JSON.stringify(read.text.slice(0, 300))}`));
      }
      return { correction, recorded: await w2.call('lesson_record', { lesson: rule, correction, quote }) };
    };

    // 2. Names an agent gives: here, in another project, and a rename.
    const madeHere = await lead.call('create_agent', { name: 'QA', projectPath: alpha });
    const madeThere = await lead.call('create_agent', { name: 'QA', projectPath: beta, allowCrossProject: true });
    const renamed = await lead.call('update_agent', { id: 'w', name: 'QA' });
    const idIn = (answer: ToolAnswer) => answer.text.match(/ID: ([0-9a-f-]{36})/)?.[1] ?? `no id in: ${answer.text}`;
    const x = idIn(madeHere);
    const y = idIn(madeThere);
    const second = { madeHere, madeThere, renamed, alpha: await correctors(alpha), beta: await correctors(beta) };
    keep({ '2-agent-names': second });
    expect([madeHere.isError, madeThere.isError, renamed.isError], JSON.stringify(second)).toEqual([false, false, false]);
    expect(second.alpha).toEqual({ correctors: ['qa', 'au', 'dr'], suggested: expect.arrayContaining(['w', x]) });
    expect(second.alpha.suggested).toHaveLength(2);
    expect(second.beta).toEqual({ correctors: ['bqa'], suggested: [y] });

    // 3. W, named QA by an agent, corrects W2: no lesson.
    const refused = await correctW2('Check that the pull request is still open before you push to it.', 'Before pushing to a pull request, check that it is still open.');
    keep({ '3-agent-named-correction': refused });
    expect(refused.recorded.isError, refused.recorded.text).toBe(true);
    expect(refused.recorded.text).toMatch(/lesson_not_a_corrector/);
    await turnEnds('w2');

    // 4. The window's edit keeping the agent's name binds nothing; its rename does, and W's correction then teaches.
    const kept = await call(page, 'agent', 'update', { id: x, effort: 'high' }) as { success: boolean };
    const same = await call(page, 'agent', 'update', { id: 'w', name: 'QA' }) as { success: boolean };
    const afterKeep = await correctors(alpha);
    const windowRename = await call(page, 'agent', 'update', { id: 'w', name: 'QA Reviewer' }) as { success: boolean };
    const afterRename = await correctors(alpha);
    const taught = await correctW2('Run the whole suite before you call a fix done, not only the file you changed.', 'Run the whole suite before you call a fix done.');
    keep({ '4-window-names': { kept, same, afterKeep, windowRename, afterRename, taught } });
    expect([kept.success, same.success, windowRename.success]).toEqual([true, true, true]);
    expect(afterKeep.correctors).toEqual(['qa', 'au', 'dr']);
    expect(afterRename.correctors).toEqual(['qa', 'au', 'dr', 'w']);
    expect(afterRename.suggested).toEqual([x]);
    expect(taught.recorded.isError, taught.recorded.text).toBe(false);

    // 5. The window creates a Design Reviewer: bound at once.
    const created = await call(page, 'agent', 'create', { name: 'Design Reviewer', projectPath: alpha, skills: [], provider: 'claude' }) as { id: string };
    const afterCreate = await correctors(alpha);
    keep({ '5-window-create': { created: created.id, afterCreate } });
    expect(afterCreate.correctors).toEqual(['qa', 'au', 'dr', 'w', created.id]);

    // 6. The owner removes Tars-QA; the window's later rename does not bring it back.
    const removed = await call(page, 'lessons', 'setCorrectors', alpha, ['au', 'dr', 'w', created.id]);
    const renameRemoved = await call(page, 'agent', 'update', { id: 'qa', name: 'QA Two' }) as { success: boolean };
    const afterRemoved = await correctors(alpha);
    keep({ '6-removed': { removed, renameRemoved, afterRemoved } });
    expect([removed, renameRemoved.success]).toEqual([true, true]);
    expect(afterRemoved).toEqual({ correctors: ['au', 'dr', 'w', created.id], suggested: [x] });

    // 7. The owner empties beta's list: a QA the window creates there is offered, not bound.
    const emptied = await call(page, 'lessons', 'setCorrectors', beta, []);
    const betaQa = await call(page, 'agent', 'create', { name: 'QA', projectPath: beta, skills: [], provider: 'claude' }) as { id: string };
    const afterEmpty = await correctors(beta);
    keep({ '7-emptied': { emptied, betaQa: betaQa.id, afterEmpty } });
    expect(emptied).toBe(true);
    expect(afterEmpty.correctors).toEqual([]);
    expect([...(afterEmpty.suggested ?? [])].sort()).toEqual([y, betaQa.id].sort());

    // 8. A second launch, after a hand edit of agents.json: nothing new is bound, the one notice stays.
    for (const s of servers.splice(0)) s.kill();
    await app.close();
    // As Tars saved it, `{ version, agents }`, one agent added by hand.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agents.json'), 'utf8')) as { agents: unknown[] };
    expect(Array.isArray(saved.agents), 'agents.json as Tars saves it').toBe(true);
    fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ ...saved, agents: [...saved.agents, agent('late', 'QA', 'worker', alpha)] }, null, 2));
    app = await launch();
    page = await opened(app);
    const relaunched = { alpha: await correctors(alpha), alphaThread: (await thread(alpha)).defaultsBound };
    keep({ '8-second-launch': relaunched });
    expect(relaunched.alpha.correctors).toEqual(['au', 'dr', 'w', created.id]);
    expect([...(relaunched.alpha.suggested ?? [])].sort()).toEqual([x, 'late'].sort());
    expect(relaunched.alphaThread).toEqual(first.alphaThread);
  } finally {
    for (const s of servers) s.kill();
    await app.close().catch(() => {});
    await removeHome(home);
  }
});

test('a correctors file that cannot be written: Tars still starts, binds no one, offers its reviewers, and migrates once', async () => {
  test.setTimeout(180_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-default-correctors-unwritable-'));
  const alpha = path.join(home, 'projects', 'alpha');
  const dir = path.join(home, '.tars');
  const privateDir = path.join(home, '.tars-private');
  for (const d of [alpha, dir]) fs.mkdirSync(d, { recursive: true });
  // A folder where the correctors' write puts its temporary file: every write of the list fails, as on a full disk,
  // on every system and under any account. The list itself reads: there is none yet.
  const blocker = path.join(privateDir, 'lesson-correctors.json.tmp');
  fs.mkdirSync(blocker, { recursive: true, mode: 0o700 });
  const list = path.join(privateDir, 'lesson-correctors.json');
  const record = path.join(privateDir, 'lesson-default-correctors.json');
  const at = '2026-12-07T08:00:00.000Z';
  const agent = (id: string, name: string, role: string) => ({
    id, name, character: 'robot', provider: 'claude', status: 'idle', role, projectPath: alpha, skills: [], permissionMode: 'auto',
    createdAt: at, lastActivity: at,
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([agent('lead', 'Lead', 'orchestrator'), agent('qa', 'Tars-QA', 'worker')], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([alpha]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', newInterface: true }));
  const port = apiPort(31382);
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const launch = () => launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_LESSONS_KEY: '5a'.repeat(32) },
  });
  const opened = async (app: ElectronApplication) => {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI);
    return page;
  };

  let app: ElectronApplication = await launch();
  try {
    let page = await opened(app);
    const correctors = () => call(page, 'lessons', 'correctors', alpha) as Promise<Correctors>;
    /** The owner's Make it a corrector: what the window gets back, or the failure it is told of. */
    const name = (ids: string[]) => call(page, 'lessons', 'setCorrectors', alpha, ids).then((answer) => ({ answer }), (err: unknown) => ({ failed: String(err) }));

    // 1. Tars started: the migration ran, bound no one, and offers the reviewer.
    const first = {
      alpha: await correctors(), thread: (await call(page, 'lessons', 'thread', alpha) as Thread).defaultsBound,
      record: fs.existsSync(record), list: fs.existsSync(list),
    };
    keep({ '1-started': first });
    expect(first).toEqual({ alpha: { correctors: [], suggested: ['qa'] }, thread: undefined, record: true, list: false });
    const ran = fs.readFileSync(record, 'utf8');

    // 2. The window creates a Design Reviewer: made, not bound, offered.
    const created = await call(page, 'agent', 'create', { name: 'Design Reviewer', projectPath: alpha, skills: [], provider: 'claude' }) as { id: string; name: string };
    const afterCreate = await correctors();
    keep({ '2-window-create': { created: { id: created.id, name: created.name }, afterCreate } });
    expect(created.name).toBe('Design Reviewer');
    expect(afterCreate).toEqual({ correctors: [], suggested: ['qa', created.id] });

    // 3. The owner's click fails aloud.
    const click = await name(['qa']);
    keep({ '3-owner-click': click });
    expect(click).toEqual({ failed: expect.stringContaining('lessons:correctors:set') });
    expect((await correctors()).correctors).toEqual([]);

    // 4. The disk has room again: no second migration, and the owner's click takes.
    await app.close();
    fs.rmdirSync(blocker);
    app = await launch();
    page = await opened(app);
    const relaunched = { alpha: await correctors(), recordKept: fs.readFileSync(record, 'utf8') === ran };
    const clickAgain = await name(['qa']);
    const afterClick = await correctors();
    keep({ '4-second-launch': { relaunched, clickAgain, afterClick } });
    expect(relaunched).toEqual({ alpha: { correctors: [], suggested: ['qa', created.id] }, recordKept: true });
    expect(clickAgain).toEqual({ answer: true });
    expect(afterClick).toEqual({ correctors: ['qa'], suggested: [created.id] });
  } finally {
    await app.close().catch(() => {});
    await removeHome(home);
  }
});
