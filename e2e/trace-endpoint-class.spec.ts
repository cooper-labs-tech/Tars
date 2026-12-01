import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Who serves a traced session's model, on what leaves (01/12, the back-office's contract: backoffice/API.md § 5,
 * `endpointProvider` and `endpointHost`): the class of the address the owner approved, comparable across installs, and
 * the host only for a public API on Tars's list. The real app, four stand-in Qwen Code agents, each on an endpoint of
 * its own, all approved:
 * - Q on a stand-in endpoint on loopback, one task typed and answered: `local`, no host;
 * - D on https://api.deepseek.com/v1: `deepseek`, its host;
 * - L on a private network address: `local`, no host;
 * - X on another public host: `other`, no host.
 * D, L and X never call their endpoints: a traced session opens when its terminal does, and the upload is read in the
 * main process (previewUpload, the upload's own dry run), so nothing here leaves the machine. Written before the code;
 * red at a862ee7c9, where no session carries either field.
 * How it fails: a session without its class, a class that is not its approved address's, a host given off the list,
 * or the private address, the other host or the stand-in's address anywhere in what would leave.
 * The artefact: values.json (each session's class and the addresses looked for), the stand-in's request log, the
 * fakes' log, the app's log.
 */

const AGENTS = [
  { id: 'eeee5555-0000-4000-8000-0000000000c1', name: 'Q', ep: 'ep-0e2ec1' },
  { id: 'eeee5555-0000-4000-8000-0000000000c2', name: 'D', ep: 'ep-0e2ec2', url: 'https://api.deepseek.com/v1' },
  { id: 'eeee5555-0000-4000-8000-0000000000c3', name: 'L', ep: 'ep-0e2ec3', url: 'http://10.20.30.40:8000/v1' },
  { id: 'eeee5555-0000-4000-8000-0000000000c4', name: 'X', ep: 'ep-0e2ec4', url: 'https://inference.example.com/v1' },
] as const;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
type Entry = Record<string, unknown>;

test('each traced session carries who serves its model, and only a public API\'s host', async () => {
  test.setTimeout(4 * 60_000);
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-endpoint-class-');
  const project = path.join(home, 'projects', 'project-a');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  const fakes = writeFakeClis(home, ['qwen-code']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');
  const endpointLog = test.info().outputPath('endpoint-requests.jsonl');
  const key = `e2e-endpoint-key-${randomBytes(6).toString('hex')}`;
  const standin = await startStandIn({ key, log: endpointLog });
  const urlOf = (a: typeof AGENTS[number]) => ('url' in a ? a.url : standin.baseUrl);

  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify(AGENTS.map(a => ({
    id: a.id, name: a.name, character: 'robot', status: 'idle', permissionMode: 'bypass', projectPath: project, skills: [],
    provider: 'qwen-code', model: MODEL_ID, endpointId: a.ep, traces: true, cliPath: fakes['qwen-code'],
    createdAt: '2026-12-01T08:00:00.000Z', lastActivity: '2026-12-01T08:00:00.000Z',
  })), null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  // Seeded as approved: the fixture writes each approval where Tars keeps the owner's (ownerApprovedSeed).
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'] },
    inferenceEndpoints: AGENTS.map(a => ({ id: a.ep, name: `Endpoint ${a.name}`, baseUrl: urlOf(a), models: [MODEL_ID], approved: true, approvedBaseUrl: urlOf(a), holdMaxSeconds: 30, extraHeaders: {}, approvedExtraHeaders: {} })),
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }] },
  }, null, 2));

  const port = apiPort(31986);
  const dist = path.resolve('electron', 'dist');
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) as Entry[];
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, { env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' } });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    const api = <T>(group: string, name: string, ...args: unknown[]) =>
      page.evaluate(({ group, name, args }) => ((window as unknown as Api).electronAPI[group][name] as (...a: unknown[]) => Promise<unknown>)(...args), { group, name, args }) as Promise<T>;

    expect((await api<{ ok: boolean; error?: string }>('endpoints', 'setKey', AGENTS[0].ep, key)).ok, 'the key set').toBe(true);
    for (const a of AGENTS) await api('agent', 'start', { id: a.id, prompt: '' });
    // Each ready: launched, and its SessionStart hook run, so its keys go to a terminal it reads raw (fake-clis.mjs).
    await expect.poll(() => AGENTS.every(a => lines(fakeLog).some(e => e.hook === 'SessionStart' && e.agent === a.id)), { timeout: 60_000 }).toBe(true);

    // Q's task, answered through the proxy by the stand-in on loopback.
    const Q = AGENTS[0].id;
    await api('agent', 'sendInput', { id: Q, input: 'Run the probe and report what it printed.' });
    await new Promise(r => setTimeout(r, 300));
    await api('agent', 'sendInput', { id: Q, input: '\r' });
    await expect.poll(() => lines(fakeLog).some(e => e.model && e.agent === Q && e.status === 200), { timeout: 60_000, message: 'Q\'s model call' }).toBe(true);

    // What each agent's session would send, read in the main process.
    const classes: Record<string, unknown> = {};
    const documents: Record<string, string> = {};
    for (const a of AGENTS) {
      const sent = await app.evaluate(async (_e, { dist, agentId }) => {
        const runtime = process.mainModule!.require(`${dist}/services/traces-runtime.js`);
        const traceId = runtime.traceStore().list({ agentId }).sessions[0]?.traceId;
        if (!traceId) return null;
        const preview = await runtime.previewUpload(traceId);
        return preview ? { session: preview.document.batches[0].body.sessions[0], document: JSON.stringify(preview.document) } : null;
      }, { dist, agentId: a.id }) as { session: Record<string, unknown>; document: string } | null;
      expect(sent, `${a.name}'s session and its upload`).not.toBeNull();
      classes[a.name] = { endpointProvider: sent!.session.endpointProvider ?? null, endpointHost: sent!.session.endpointHost ?? null };
      documents[a.name] = sent!.document;
    }
    const standinHost = new URL(standin.baseUrl).host;
    const leaked = Object.fromEntries(['10.20.30.40', 'inference.example.com', standinHost].map(s => [s, Object.keys(documents).filter(n => documents[n].includes(s))]));
    keep({ classes, leaked, reachedStandIn: lines(endpointLog).filter(e => e.method === 'POST').length });

    expect.soft(classes.Q, 'Q, on loopback').toEqual({ endpointProvider: 'local', endpointHost: null });
    expect.soft(classes.D, 'D, on a public API on the list').toEqual({ endpointProvider: 'deepseek', endpointHost: 'api.deepseek.com' });
    expect.soft(classes.L, 'L, on a private network').toEqual({ endpointProvider: 'local', endpointHost: null });
    expect.soft(classes.X, 'X, on another public host').toEqual({ endpointProvider: 'other', endpointHost: null });
    expect.soft(leaked, 'addresses in what would leave').toEqual({ '10.20.30.40': [], 'inference.example.com': [], [standinHost]: [] });
  } finally {
    await app?.close().catch(() => {});
    await standin.close();
    await removeHome(home);
  }
});
