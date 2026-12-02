import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, listenForErrors, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Three faults a user's home can hold no longer stop the boot: each is read where its store is read, and Tars starts
 * whole (the boot steps of #734's inventory, S1 to S3).
 *
 * How it can fail, written before the fixes:
 * 1. an agent whose taskQueue is not a list stops the boot at the chats: every agent start is refused;
 * 2. a relay outbox holding null stops it at the relay, or is written over;
 * 3. a Discord token that is not a string, Discord on, stops it at the bot;
 * 4. the API does not listen, or agent:create does not answer with an agent;
 * 5. an uncaught error in the page.
 * No seam: the sandbox home holds the three files. The fourth step, the API token's folder, stays a boot failure by
 * design and is the unit's (__tests__/electron/services/api-token-folder.test.ts). Red on #734's head (the three fixes
 * taken back): the boot stops at "loading the chats", so the API never starts and /api/health never answers (4). The
 * artefact: values.json and a screenshot.
 */

const ANSWER_WITHIN_MS = 45_000;

test('a home holding three faulty files: Tars starts whole, its API listens and an agent is created', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-seeded-faults-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({
    version: 4,
    agents: [{
      id: 'sf-queue', name: 'Harbor Reviewer', character: 'robot', provider: 'claude', role: 'worker', projectPath: project,
      skills: [], status: 'idle', createdAt: '2026-12-02T08:00:00.000Z', lastActivity: '2026-12-02T08:00:00.000Z', taskQueue: {},
    }],
  }));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', discordEnabled: true }));
  const privateDir = path.join(home, '.tars-private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(privateDir, 'relay-outbox.json'), 'null', { mode: 0o600 });
  fs.writeFileSync(path.join(privateDir, 'settings-secrets.json'), JSON.stringify({ discordBotToken: { token: 'not-a-string' } }), { mode: 0o600 });
  const port = apiPort(31587);
  const seen: Record<string, unknown> = { platform: process.platform };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => !!window.electronAPI?.agent), { timeout: 90_000 }).toBe(true);

    // 4. The API listens.
    const health = async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).status; } catch { return 0; }
    };
    await expect.poll(health, { timeout: ANSWER_WITHIN_MS }).toBe(200);
    seen.health = 200;

    // 1, 4. An agent is created: the boot went past the chats, the relay and the bot.
    const created = await page.evaluate(({ projectPath, within }) => Promise.race([
      window.electronAPI!.agent.create({ projectPath, skills: [], name: 'Harbor Builder' })
        .then(agent => ({ id: (agent as { id?: string }).id ?? null }), (err: unknown) => ({ error: String(err) })),
      new Promise(resolve => setTimeout(() => resolve({ hung: within }), within)),
    ]), { projectPath: project, within: ANSWER_WITHIN_MS });
    seen.created = created;
    expect(created).toMatchObject({ id: expect.any(String) });

    // 2. The outbox was set aside for its owner, not written over.
    const asides = fs.readdirSync(privateDir).filter(name => name.startsWith('relay-outbox.json.unreadable'));
    seen.asides = asides;
    expect(asides).toHaveLength(1);
    expect(fs.readFileSync(path.join(privateDir, asides[0]), 'utf-8')).toBe('null');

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
