import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, listenForErrors, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A Tars whose vault cannot open still starts its API and its agents, and its vault says why (QA's D2 on #729,
 * reports/qa-729.md).
 *
 * Until this fix, a Tars whose better-sqlite3 could not load opened its window and its terminals, never started its
 * API, and hung every agent start: main.ts's boot threw at initVaultDb, before initApiServer, the API phase stayed
 * 'starting', and agent:create waited on apiListening() forever, with no error.
 *
 * How it can fail, written before the fix:
 * 1. the API never listens: /api/health does not answer;
 * 2. agent:create does not answer (QA's witness waited 70 minutes), or answers an error;
 * 3. the window's vault calls are rejected with "No handler registered", or answer without the reason;
 * 4. the API's vault routes do not answer with the reason;
 * 5. an uncaught error in the page.
 * That the failure is logged once, as an Error the error reports take, is the unit's
 * (__tests__/electron/services/vault-db-unavailable.test.ts): the line is printed during the boot, before
 * launchSandboxed returns, and Playwright's launcher reads the app's output from its start, so a spec could only race
 * the boot for it.
 * The binding fails for real: DOROTHY_E2E_VAULT_UNLOADABLE=1 (under DOROTHY_E2E only, never in a packaged build,
 * services/vault-db.ts vaultTestBinding) hands better-sqlite3 an empty object as its addon, and its own constructor
 * throws on it as on a binding it cannot use; no file is loaded. Red on the fix's mutant (initVaultDb throwing again,
 * the seam kept): /api/health never answers. The artefact: values.json (the answers as read) and a screenshot.
 */

/** The constructor's TypeError on an empty addon: `addon.initialize` at better-sqlite3 13, `setErrorConstructor` before. */
const UNAVAILABLE = /The vault is unavailable: addon\.\w+ is not a function/;
/** Long enough for a loaded machine; QA's witness of the defect waited 70 minutes. */
const ANSWER_WITHIN_MS = 45_000;

test('a vault that cannot open stops nothing: the API listens, an agent is created, and the vault says why', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-no-vault-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const port = apiPort(31585);
  const seen: Record<string, unknown> = { platform: process.platform };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1', DOROTHY_E2E_VAULT_UNLOADABLE: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => !!window.electronAPI?.agent), { timeout: 90_000 }).toBe(true);

    // 1. The API listens.
    const health = async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).status; } catch { return 0; }
    };
    await expect.poll(health, { timeout: ANSWER_WITHIN_MS }).toBe(200);
    seen.health = 200;

    // 2. An agent is created: agent:create waits on the API before it spawns a terminal.
    const created = await page.evaluate(({ projectPath, within }) => Promise.race([
      window.electronAPI!.agent.create({ projectPath, skills: [], name: 'Harbor Builder' })
        .then(agent => ({ id: (agent as { id?: string }).id ?? null }), (err: unknown) => ({ error: String(err) })),
      new Promise(resolve => setTimeout(() => resolve({ hung: within }), within)),
    ]), { projectPath: project, within: ANSWER_WITHIN_MS });
    seen.created = created;
    expect(created).toMatchObject({ id: expect.any(String) });

    // 3. The window's vault calls answer, with the reason.
    const listed = await page.evaluate(() => window.electronAPI!.vault!.listDocuments().catch((err: unknown) => ({ rejected: String(err) })));
    const made = await page.evaluate(() => window.electronAPI!.vault!.createDocument({ title: 'Notes', content: 'text', author: 'e2e' })
      .catch((err: unknown) => ({ rejected: String(err) })));
    seen.vaultWindow = { listed, made };
    expect(listed).toMatchObject({ documents: [], error: expect.stringMatching(UNAVAILABLE) });
    expect(made).toMatchObject({ error: expect.stringMatching(UNAVAILABLE) });

    // 4. The API's vault routes answer, with the reason, to an authenticated caller.
    const dist = path.resolve('electron', 'dist');
    const routed = await app.evaluate(async (_electron, { dist, port }) => {
      const { internalToken } = process.mainModule!.require(`${dist}/core/agent-tokens.js`);
      const res = await fetch(`http://127.0.0.1:${port}/api/vault/documents`, { headers: { Authorization: `Bearer ${internalToken()}` } });
      return { status: res.status, body: await res.json() as { error?: string } };
    }, { dist, port });
    seen.vaultApi = routed;
    expect(routed.status).toBe(500);
    expect(routed.body.error).toMatch(UNAVAILABLE);

    await stepShot(page, '1-agents');
    // 5.
    seen.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(seen);
    await app.close().catch(() => {});
    removeHome(home);
  }
});
