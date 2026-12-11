import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The artifacts store in the real app (A1 of the artifacts plan, step 2, §4): `<userData>/artifacts`, outside every
 * folder an agent is handed. The fixture moves userData into the sandbox (`--user-data-dir`), so the store is
 * `<home>/electron-profile/artifacts`.
 *
 * Asserted:
 * 1. At its start the app opens the store there: artifacts.db (SQLite in WAL mode, read from the file's own header),
 *    blobs/ and uploads/.
 * 2. What a crash leaves is swept at that start: an upload folder from before, and a blob no version names.
 * 3. The window cannot hand the store to an agent (agent:update, secondaryProjectPath): the store, a folder inside it,
 *    and userData, which holds it, are each refused with the reason, and the agent keeps no secondary folder. A
 *    folder of the project's is still taken.
 * 4. No page error.
 * Red on main (58f2863b44): no store, and each of the three folders is saved.
 * The artefact: values.json (the store's listing before and after the start, the db header byte, each answer of
 * agent:update and the agent's secondary folder after them).
 * Reproduce: npx playwright test e2e/artifacts-store.spec.ts
 */

type Api = { electronAPI: { agent: {
  update(p: { id: string; secondaryProjectPath?: string | null }): Promise<{ success: boolean; error?: string }>;
  get(id: string): Promise<{ secondaryProjectPath?: string | null } | null>;
} } };

const listing = (dir: string): string[] => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [`${e.name}/`, ...listing(path.join(dir, e.name)).map((c) => `${e.name}/${c}`)] : [e.name]));
};

test('the app opens its artifacts store in userData, sweeps what a crash left, and never hands it to an agent', async () => {
  test.setTimeout(120_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-artifacts-store-'));
  const project = path.join(home, 'projects', 'demo');
  const docs = path.join(project, 'docs');
  const dir = path.join(home, '.tars');
  const userData = path.join(home, 'electron-profile');
  const store = path.join(userData, 'artifacts');
  for (const d of [docs, dir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{ id: 'x-claude', name: 'Claude Agent', character: 'robot', provider: 'claude', status: 'idle', role: 'worker', projectPath: project, skills: [], permissionMode: 'normal', createdAt: '2026-12-08T08:00:00.000Z', lastActivity: '2026-12-08T08:00:00.000Z' }]));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));

  // 2. What a crash leaves: an upload in progress, and a blob whose version was never committed.
  const orphanSha = createHash('sha256').update('orphan').digest('hex');
  fs.mkdirSync(path.join(store, 'uploads', 'up-0123456789abcdef'), { recursive: true });
  fs.writeFileSync(path.join(store, 'uploads', 'up-0123456789abcdef', 'f0'), 'half');
  fs.mkdirSync(path.join(store, 'blobs', orphanSha.slice(0, 2)), { recursive: true });
  fs.writeFileSync(path.join(store, 'blobs', orphanSha.slice(0, 2), orphanSha), 'orphan');
  const values: Record<string, unknown> = { home, store, before: listing(store) };

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31528), DOROTHY_E2E: '1' },
  });
  const errors: string[] = [];
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI, undefined, { timeout: 60_000 });

    // 1. The store, where userData is.
    expect(fs.realpathSync(await app.evaluate(({ app: running }) => running.getPath('userData')))).toBe(fs.realpathSync(userData));
    await expect.poll(() => fs.existsSync(path.join(store, 'artifacts.db')), { timeout: 15_000 }).toBe(true);
    const header = fs.readFileSync(path.join(store, 'artifacts.db')).subarray(0, 20);
    values.dbHeader = { magic: header.subarray(0, 15).toString(), writeVersion: header[18], readVersion: header[19] };
    expect(header.subarray(0, 15).toString()).toBe('SQLite format 3');
    expect([header[18], header[19]]).toEqual([2, 2]);
    // 2. Swept at the start.
    values.after = listing(store);
    expect(values.after).toEqual(expect.arrayContaining(['artifacts.db', 'blobs/', 'uploads/']));
    expect(values.after).not.toContain('uploads/up-0123456789abcdef/');
    expect((values.after as string[]).some((e) => e.endsWith(orphanSha))).toBe(false);

    // 3. Never handed to an agent.
    const answers: Record<string, unknown> = {};
    for (const [name, folder] of [['store', store], ['inside', path.join(store, 'blobs')], ['userData', userData]] as const) {
      const answer = await page.evaluate(({ folder }) => (window as unknown as Api).electronAPI.agent.update({ id: 'x-claude', secondaryProjectPath: folder }), { folder });
      answers[name] = answer;
      expect(answer.success, name).toBe(false);
      expect(answer.error, name).toMatch(/artifacts/);
    }
    answers.afterRefusals = (await page.evaluate(() => (window as unknown as Api).electronAPI.agent.get('x-claude')))?.secondaryProjectPath ?? null;
    expect(answers.afterRefusals).toBeNull();
    answers.docs = await page.evaluate(({ docs }) => (window as unknown as Api).electronAPI.agent.update({ id: 'x-claude', secondaryProjectPath: docs }), { docs });
    expect(answers.docs).toMatchObject({ success: true });
    values.answers = answers;

    // 4.
    values.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(values);
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
