import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { LATEST_RELEASE, WHATS_NEW_STORAGE_KEY } from '@/data/changelog';
import { launchSandboxed, listenForErrors, markWhatsNewSeen, recordValues, removeHome, stepShot } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Brain > Agents draws agents, not Tars's own plumbing (the owner's test of 01/12). Frames: `Shell · Brain card ·
 * Agents` (and its light copy, and its notes). Every agent Tars starts has Tars's own MCP servers, registered
 * user-wide by electron/services/mcp-orchestrator.ts, so a node for each says nothing and reads as one more agent; a
 * skill or the user's own server drawn as a box with a status square reads as an agent too.
 *
 * In the real app, in a sandbox: one agent in one project; ~/.claude/mcp.json with Tars's six servers, the two it no
 * longer ships (claude-mgr-telegram, dorothy-world) and the user's own "github"; the project's .mcp.json with one of
 * Tars's servers and the user's own "linear"; one user skill the agent has.
 *
 * How it fails, written before this spec was run against the fix (QA, 01/12):
 * 1. A node of one of Tars's servers is drawn, from ~/.claude/mcp.json or from a project's .mcp.json.
 * 2. The filter takes more: the user's own servers (user-wide or the project's) or the skill are not drawn.
 * 3. A node that is not an agent reads as one: it carries a status square, or the agent's box (its fill), or the
 *    agent lost its own square or box.
 * 4. A node does not say its kind (data-node-kind): agent, mcp, skill.
 * 5. A page error.
 * 6. The window's own copy of Tars's server names (src/ cannot import electron/) drifts from the main process's: a
 *    server Tars starts bundling shows as one of the owner's. So the names seeded here are the main process's own,
 *    read from its build (electron/dist, which every E2E run compiles first), not a list typed in this file.
 */

let app: ElectronApplication;
let page: Page;
let home: string;
const errors: string[] = [];
// 6. Every server Tars registers for its agents (mcp-shared.ts), the one it no longer ships but still names
// (claude-mgr-telegram, in ORCHESTRATOR_ONLY_MCP), and dorothy-world, retired before 2.0 and named nowhere in main.
const shared = createRequire(path.resolve('package.json'))(path.resolve('electron', 'dist', 'services', 'mcp-shared.js')) as {
  SHARED_MCP_SERVERS: readonly string[]; ORCHESTRATOR_ONLY_MCP: readonly string[];
};
const TARS = [...new Set([...shared.SHARED_MCP_SERVERS, ...shared.ORCHESTRATOR_ONLY_MCP, 'dorothy-world'])];
const AGENT = 'Orchestrator';

test.beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-brain-kinds-'));
  const dir = path.join(home, '.tars');
  const project = path.join(fs.realpathSync(home), 'projects', 'atlas-api');
  for (const d of [dir, project, path.join(home, '.claude', 'skills', 'review-helper')]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'review-helper', 'SKILL.md'), '---\nname: review-helper\ndescription: reviews a diff\n---\nReview the diff.\n');
  const bundle = (n: string) => ({ command: 'node', args: [`/Applications/Tars.app/Contents/Resources/mcp-${n.replace(/^claude-mgr-|^tars-|^dorothy-/, '')}/dist/bundle.js`] });
  const userWide = Object.fromEntries(TARS.map((n) => [n, bundle(n)]));
  userWide.github = { command: 'npx', args: ['-y', '@example/github-mcp'] };
  fs.writeFileSync(path.join(home, '.claude', 'mcp.json'), JSON.stringify({ mcpServers: userWide }, null, 2));
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'claude-mgr-kanban': bundle('claude-mgr-kanban'), linear: { command: 'npx', args: ['-y', '@example/linear-mcp'] } } }, null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'eeee6666-0000-4000-8000-0000000000a1', name: AGENT, character: 'robot', status: 'idle', permissionMode: 'normal', projectPath: project,
    skills: ['review-helper'], provider: 'claude', model: 'claude-opus-5', role: 'orchestrator', createdAt: '2026-12-01T08:00:00.000Z', lastActivity: '2026-12-01T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }, null, 2));
  app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31586), DOROTHY_E2E: '1' },
  });
  page = await app.firstWindow();
  listenForErrors(page, errors);
  await markWhatsNewSeen(page, WHATS_NEW_STORAGE_KEY, String(LATEST_RELEASE.id));
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await app?.close();
  await removeHome(home);
});

test('brain: the agents graph leaves out Tars\'s own servers, and only an agent is a box with a status', async () => {
  test.setTimeout(180_000);
  await page.goto(`${DEV_URL}/memory`, { waitUntil: 'domcontentloaded' });
  const agentsTab = page.getByRole('radio', { name: 'Agents', exact: true });
  await agentsTab.click({ timeout: 60_000 });
  await expect(agentsTab).toHaveAttribute('aria-checked', 'true');
  // Every node is drawn once the project's own servers have been read: the last thing the graph loads.
  await expect(page.locator('button.absolute', { hasText: 'linear' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Switching agent', { exact: true })).toHaveCount(0, { timeout: 10_000 });
  await stepShot(page, '01-agents-graph');

  const nodes = await page.locator('button.absolute').evaluateAll((buttons) => buttons.map((b) => ({
    text: (b.textContent ?? '').replace(/\s+/g, ' ').trim(),
    kind: b.getAttribute('data-node-kind'),
    square: !!b.querySelector('[data-status-square], span.w-1\\.5.h-1\\.5'),
    icon: !!b.querySelector('svg'),
    fill: getComputedStyle(b).backgroundColor,
    border: getComputedStyle(b).borderTopColor,
  })));
  const find = (label: string) => nodes.find((n) => n.text.startsWith(label));
  const agent = find(AGENT);
  const github = find('github');
  const linear = find('linear');
  const skill = find('review-helper');
  recordValues({ tarsServersSeeded: TARS, nodes, pageErrors: errors });

  // 1.
  expect(nodes.filter((n) => TARS.some((t) => n.text.startsWith(t))).map((n) => n.text), 'no node of Tars\'s own servers').toEqual([]);
  // 2.
  expect([!!agent, !!github, !!linear, !!skill], 'the agent, the user\'s two servers and the skill are drawn').toEqual([true, true, true, true]);
  // 4.
  expect([agent!.kind, github!.kind, linear!.kind, skill!.kind]).toEqual(['agent', 'mcp', 'mcp', 'skill']);
  // 3.
  expect([agent!.square, agent!.icon], 'the agent: its status square, no kind icon').toEqual([true, false]);
  for (const other of [github!, linear!, skill!]) {
    expect([other.square, other.icon], `${other.text}: its kind's icon, no status square`).toEqual([false, true]);
    expect(other.fill, `${other.text}: not the agent's box`).not.toBe(agent!.fill);
  }
  // 5.
  expect(errors, errors.join('\n')).toEqual([]);
});
