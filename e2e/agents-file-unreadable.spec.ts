import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, stepShot, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Tars never writes over an agents.json it could not read.
 *
 * The real app, launched twice on a home whose agents.json was cut short in the middle of a write (two agents, and no
 * backup to fall back on), as a crash or a full disk leaves it:
 * 1. the window says so, once per load, in one dialog: the reason, where the copy is, Retry and Close;
 * 2. agent:list rejects with the reason instead of answering "no agent", and agent:create is refused;
 * 3. agents.json is byte for byte as it was after the launch's save, after a save asked of the live module (the one a
 *    status change and the autosave make), and after the quit's save;
 * 4. the copy beside it holds the same bytes, at 0600 (POSIX), and the second launch on the same file makes no second;
 * 5. Retry, on a dialog shown while the file is still broken and pressed once it is put right, reads the fleet: the
 *    window reloads, agent:list answers both agents, Tars saves them again, and no dialog comes back. (A load with the
 *    file already put right shows no dialog at all: the page's own agent:list reads the file again first.)
 * 6. the agents' kept queues (~/.tars-private/agent-queues.json) are left as they are while the agents are unread,
 *    and the item kept for the first agent is back in its line after Retry.
 *
 * Red on 2.0.6 (58f2863b44): the launch's save writes an empty list over the file, nothing is said, agent:list answers
 * [] and agent:create makes an agent the next launch has lost; the launch cancels the kept item as its agent removed
 * and writes the queues' file without it.
 *
 * The dialog is stood in for from the main process (it would otherwise wait on the screen for a click). Playwright
 * holds the app's ready until the launch returns, and the window's first load takes the dev server's chunks: the
 * stand-in is in place long before. The spec checks it was, and fails if the window had loaded first.
 *
 * Artefact: values.json and the screenshots in the test's output folder.
 * Reproduce: npx playwright test e2e/agents-file-unreadable.spec.ts
 */

const DIST = path.resolve('electron', 'dist');
type Asked = { message: string; detail: string; buttons: string[] };
/** An answer of the stand-in, and the file the owner puts right just before giving it (base64 of its bytes). */
type Answer = { response: number; write?: { file: string; base64: string } };

function agent(id: string, name: string, projectPath: string) {
  return {
    id, name, status: 'idle', projectPath, skills: [], output: [], provider: 'claude', character: 'robot',
    lastActivity: '2026-08-20T12:00:00.000Z', createdAt: '2026-08-19T12:00:00.000Z',
  };
}

function seed() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-agents-unreadable-'));
  const dir = path.join(home, '.tars');
  const project = path.join(home, 'projects', 'acme-capital');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9',
    slackEnabled: false, discordEnabled: false, socialDataEnabled: false, xPostingEnabled: false,
  }));
  const good = Buffer.from(JSON.stringify({
    version: 4, savedAt: '2026-08-20T12:00:00.000Z',
    agents: [agent('e2e-unread-a', 'Builder', project), agent('e2e-unread-b', 'Reviewer', project)],
  }, null, 2));
  // Cut short in the middle of a write: the first agent whole, the second half there.
  const broken = good.subarray(0, Math.floor(good.length * 0.7));
  const agentsFile = path.join(dir, 'agents.json');
  fs.writeFileSync(agentsFile, broken);
  const copies = () => fs.readdirSync(dir).filter((name) => name.startsWith('agents.json.unreadable-')).sort().map((name) => path.join(dir, name));
  // A run-task the first agent had waiting in its queue when Tars last quit (services/agent-queues.ts).
  const queuesFile = path.join(home, '.tars-private', 'agent-queues.json');
  const queues = Buffer.from(`${JSON.stringify({
    version: 1,
    items: [{ ref: 't-e2ekept', agentId: 'e2e-unread-a', title: 'Ship the release notes', queuedAt: Date.parse('2026-08-20T11:00:00.000Z'), how: 'task', replay: { kind: 'run-task', task: 'Ship the release notes' } }],
    paused: {},
  }, null, 2)}\n`);
  fs.mkdirSync(path.dirname(queuesFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(queuesFile, queues, { mode: 0o600 });
  return { home, dir, project, good, broken, agentsFile, copies, queuesFile, queues };
}

const env = (base: number) => ({
  NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(base), DOROTHY_E2E: '1',
});

/**
 * The dialog stood in for: what it was asked, answered from a queue (Close when empty), an answer's file written just
 * before it is given. Whether the window had loaded.
 */
async function standInForTheDialog(app: ElectronApplication) {
  return app.evaluate(({ dialog }, dist) => {
    const g = globalThis as unknown as { __e2eAgentsDialog: { asked: Asked[]; answers: Answer[] } };
    g.__e2eAgentsDialog = { asked: [], answers: [] };
    const fs = process.mainModule!.require('fs') as typeof import('fs');
    const box = (async (...args: unknown[]) => {
      const options = (args.length > 1 ? args[1] : args[0]) as { message?: string; detail?: string; buttons?: string[] };
      g.__e2eAgentsDialog.asked.push({ message: String(options.message ?? ''), detail: String(options.detail ?? ''), buttons: [...(options.buttons ?? [])] });
      const answer = g.__e2eAgentsDialog.answers.shift() ?? { response: 1 };
      if (answer.write) fs.writeFileSync(answer.write.file, Buffer.from(answer.write.base64, 'base64'));
      return { response: answer.response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    dialog.showMessageBox = box;
    if (dialog.showMessageBox !== box) throw new Error('the dialog could not be stood in for');
    const win = process.mainModule!.require(`${dist}/core/window-manager.js`).getMainWindow() as
      { webContents: { getURL(): string; isLoading(): boolean } } | null;
    // Made, given its address and done loading: its first load's dialog would have been the real one.
    return { window: Boolean(win), loadedBefore: Boolean(win && win.webContents.getURL() !== '' && !win.webContents.isLoading()) };
  }, DIST);
}
const asked = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { __e2eAgentsDialog: { asked: Asked[] } }).__e2eAgentsDialog.asked);
const answerNext = (app: ElectronApplication, answer: Answer) =>
  app.evaluate((_e, a) => { (globalThis as unknown as { __e2eAgentsDialog: { answers: Answer[] } }).__e2eAgentsDialog.answers.push(a); }, answer);

/** agent:list from the window: the ids, or the error it rejected with (or the page's, while it reloads). */
const listed = (page: Page) => page.evaluate(() => window.electronAPI!.agent.list().then(
  (list) => list.map((a) => a.id).sort(),
  (error: Error) => error.message,
)).catch((error: Error) => `the page: ${error.message}`);

/** The agents' queues in the live main process: each item's ref and agent. */
const inLine = (app: ElectronApplication) => app.evaluate((_e, dist) => {
  const { oneTaskQueue } = process.mainModule!.require(`${dist}/core/one-task.js`) as
    { oneTaskQueue: { snapshot(): { items: Array<{ ref: string; agentId: string }> } } };
  return oneTaskQueue.snapshot().items.map((item) => [item.ref, item.agentId]);
}, DIST);

async function launch(sandbox: ReturnType<typeof seed>, base: number) {
  const app = await launchSandboxed(electron, sandbox.home, { env: env(base) });
  const stood = await standInForTheDialog(app);
  const page = await app.firstWindow();
  const errors: string[] = [];
  listenForErrors(page, errors);
  await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
  await page.setViewportSize({ width: 1440, height: 900 });
  return { app, page, errors, stood };
}

test('tars writes nothing over an agents.json it could not read, says so with retry, and refuses new agents until it can', async () => {
  test.setTimeout(300_000);
  const s = seed();
  const values: Record<string, unknown> = { brokenBytes: s.broken.length, goodBytes: s.good.length };
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const unchanged = () => fs.readFileSync(s.agentsFile).equals(s.broken);
  const queuesKept = () => fs.readFileSync(s.queuesFile).equals(s.queues);
  let app: ElectronApplication | undefined;
  try {
    // First launch: the launch's save has run by the time the window loads.
    const first = await launch(s, 31593);
    app = first.app;
    keep({ firstLaunch: first.stood });
    expect(first.stood.loadedBefore, 'the window had loaded before the dialog was stood in for: its dialog was the real one').toBe(false);
    await expect.poll(() => asked(first.app), { timeout: 60_000 }).toHaveLength(1);
    const [dialog] = await asked(first.app);
    const copies = s.copies();
    keep({ dialog, copies: copies.map((c) => path.basename(c)) });
    expect(dialog.message).toBe('Tars could not read your agents');
    expect(dialog.buttons).toEqual(['Retry', 'Close']);
    expect(dialog.detail).toContain('agents.json is not a list of agents');
    expect(copies).toHaveLength(1);
    expect(dialog.detail).toContain(copies[0]);
    expect(path.basename(copies[0])).toMatch(/^agents\.json\.unreadable-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d+)?$/);
    expect(fs.readFileSync(copies[0]).equals(s.broken), 'the copy holds the bytes Tars could not read').toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(copies[0]).mode & 0o777).toBe(0o600);
    expect(unchanged(), 'after the launch\'s save').toBe(true);
    // The kept queue: nothing restored on the empty fleet, the file left as it is.
    const firstLine = await inLine(first.app);
    keep({ firstLaunchQueue: { inLine: firstLine, fileKept: queuesKept() } });
    expect(firstLine).toEqual([]);
    expect(queuesKept(), 'the kept queues after the launch').toBe(true);

    // The window is told why there is no agent, and may not make one.
    const list = await listed(first.page);
    const create = await first.page.evaluate((projectPath) => window.electronAPI!.agent.create({ projectPath, skills: [], name: 'Made while unread' })
      .then(() => 'created', (error: Error) => error.message), s.project);
    keep({ list, create });
    expect(list).toEqual(expect.stringMatching(/could not read your agents/));
    expect(create).toEqual(expect.stringMatching(/could not read your agents/));

    // The save a status change and the autosave make, asked of the live module: nothing written.
    await first.app.evaluate((_e, dist) => {
      const manager = process.mainModule!.require(`${dist}/core/agent-manager.js`);
      manager.markAgentsDirty();
      manager.saveAgents();
    }, DIST);
    expect(unchanged(), 'after a save asked of the live module').toBe(true);
    expect(fs.existsSync(path.join(s.dir, 'agents.backup.json')), 'no backup made of the broken file').toBe(false);
    await stepShot(first.page, '01-launched-on-a-broken-file');
    keep({ firstLaunchErrors: first.errors });

    // The quit's save.
    await first.app.close();
    app = undefined;
    expect(unchanged(), 'after the quit\'s save').toBe(true);
    expect(queuesKept(), 'the kept queues after the quit').toBe(true);

    // Second launch on the same file: the same copy, the dialog again.
    const second = await launch(s, 31594);
    app = second.app;
    keep({ secondLaunch: second.stood });
    expect(second.stood.loadedBefore, 'the window had loaded before the dialog was stood in for: its dialog was the real one').toBe(false);
    await expect.poll(() => asked(second.app), { timeout: 60_000 }).toHaveLength(1);
    expect(s.copies(), 'no second copy of the same bytes').toEqual(copies);
    expect(unchanged(), 'after the second launch\'s save').toBe(true);
    expect(queuesKept(), 'the kept queues after the second launch').toBe(true);

    // A load while the file is still broken shows the dialog again; the owner puts the file right, then presses Retry:
    // the fleet read, the window reloaded once, saved again, no dialog after. The file is written by the stand-in just
    // before it answers: written before the load, the page's own agent:list would read it first and leave no dialog.
    await answerNext(second.app, { response: 0, write: { file: s.agentsFile, base64: s.good.toString('base64') } });
    expect(unchanged(), 'still broken when the window loads again').toBe(true);
    await second.page.reload({ waitUntil: 'commit' });
    await expect.poll(() => asked(second.app), { timeout: 60_000 }).toHaveLength(2);
    const retried = (await asked(second.app))[1];
    keep({ retriedOn: retried });
    expect(retried.buttons).toEqual(['Retry', 'Close']);
    expect(retried.detail, 'asked on the file still broken').toContain('agents.json is not a list of agents');
    await expect.poll(() => listed(second.page), { timeout: 60_000 }).toEqual(['e2e-unread-a', 'e2e-unread-b']);
    await expect.poll(() => JSON.parse(fs.readFileSync(s.agentsFile, 'utf8')).savedAt, { timeout: 30_000 })
      .not.toBe('2026-08-20T12:00:00.000Z');
    const saved = JSON.parse(fs.readFileSync(s.agentsFile, 'utf8')) as { agents: { id: string; name: string }[] };
    await second.page.waitForLoadState('load');
    await stepShot(second.page, '02-retry-read-the-fleet');
    const dialogs = await asked(second.app);
    const lineAfterRetry = await inLine(second.app);
    const keptAfterRetry = (JSON.parse(fs.readFileSync(s.queuesFile, 'utf8')) as { items: { ref: string }[] }).items.map((item) => item.ref);
    keep({
      afterRetry: { saved: saved.agents.map((a) => [a.id, a.name]), dialogs: dialogs.length, inLine: lineAfterRetry, kept: keptAfterRetry },
      secondLaunchErrors: second.errors,
    });
    expect(saved.agents.map((a) => a.id).sort()).toEqual(['e2e-unread-a', 'e2e-unread-b']);
    expect(lineAfterRetry, 'the kept item back in its agent\'s line').toEqual([['t-e2ekept', 'e2e-unread-a']]);
    expect(keptAfterRetry, 'and kept from then on').toEqual(['t-e2ekept']);
    expect(dialogs, 'no dialog once the fleet is read').toHaveLength(2);
    expect(fs.readFileSync(copies[0]).equals(s.broken), 'the copy left as it was').toBe(true);
  } finally {
    await app?.close();
    await removeHome(s.home);
  }
});
