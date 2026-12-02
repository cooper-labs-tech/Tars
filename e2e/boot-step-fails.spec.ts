import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, listenForErrors, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * A boot step that throws after the window opens refuses every agent start with its name, where it left them waiting
 * forever (core/boot-guard.ts; the root cause behind #732, QA's D2 on #729).
 *
 * How it can fail, written before the guard:
 * 1. agent:create does not answer (it waited on an API phase nobody would settle), or answers anything but the step;
 * 2. the answer says "another process holds it" (NOT_LISTENING), which is false here;
 * 3. a second start, after the first refusal, waits again;
 * 4. an uncaught error in the page.
 * No seam: the home holds data a real machine can hold. ~/.tars-private/relay-outbox.json reads `null` (a parse error is
 * caught there, a null is not), and startHermesRelay, which runs even with the relay off, throws on it after the window
 * opened (S2 of __tests__/electron/core/boot-guard.test.ts). Red on the guard's mutant (noteBootFailed never called):
 * agent:create waits. The artefact: values.json (the answers as read) and a screenshot.
 */

const REFUSED = /Tars did not finish starting: starting the Hermes relay failed \((.+)\), so no agent starts until Tars is restarted/;
/** Long enough for a loaded machine; before the guard, a start waited without end. */
const ANSWER_WITHIN_MS = 45_000;

test('a boot step that throws after the window opens: every agent start is refused with the step, none waits', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-boot-step-'));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agents.json'), '[]');
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const privateDir = path.join(home, '.tars-private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(privateDir, 'relay-outbox.json'), 'null', { mode: 0o600 });
  const seen: Record<string, unknown> = { platform: process.platform };
  const errors: string[] = [];

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31586), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    listenForErrors(page, errors);
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => !!window.electronAPI?.agent), { timeout: 90_000 }).toBe(true);

    const create = () => page.evaluate(({ projectPath, within }) => Promise.race([
      window.electronAPI!.agent.create({ projectPath, skills: [], name: 'Harbor Builder' })
        .then(agent => ({ id: (agent as { id?: string }).id ?? null }), (err: unknown) => ({ error: String(err) })),
      new Promise(resolve => setTimeout(() => resolve({ hung: within }), within)),
    ]), { projectPath: project, within: ANSWER_WITHIN_MS });

    // 1, 2. The first start is refused with the step and its error.
    const first = await create() as { error?: string; hung?: number; id?: string };
    seen.first = first;
    expect(first.hung, 'agent:create waited: the boot left the API phase unsettled').toBeUndefined();
    expect(first.error).toMatch(REFUSED);
    expect(first.error).not.toMatch(/another process/);

    // 3. And so is the next one, at once.
    const second = await create() as { error?: string; hung?: number };
    seen.second = second;
    expect(second.error).toMatch(REFUSED);

    await stepShot(page, '1-agents');
    // 4.
    seen.errors = errors;
    expect(errors).toEqual([]);
  } finally {
    recordValues(seen);
    await app.close().catch(() => {});
    removeHome(home);
  }
});
