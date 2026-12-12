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
 * An endpoint's approval is the owner's, held where agents are not handed it (the Audit's I-2 on #711, 01/12). The
 * endpoints live in ~/.tars/app-settings.json, which an agent can edit; since the owner's approval alone turns an
 * endpoint's traces on, an approval that file alone holds must count for nothing after a restart. The real app, a
 * stand-in Qwen Code (Q) on a stand-in endpoint (loopback, a dummy key), and a second stand-in for the address an
 * agent writes. Written before the code; red at 69f11d440, where step 1 sends to the endpoint and offers its traces.
 *
 * 1. The settings file says the endpoint is approved, and no record of the owner's holds it (an agent's edit, seen at
 *    a start): the window shows it waiting, the gate does not offer its traces, and Q's model call is refused at the
 *    proxy (403): nothing reaches the endpoint.
 * 2. The owner approves it in the window: its record is written (0600), the gate offers its traces, and Q's next call
 *    reaches the endpoint.
 * 3. A restart: the approval holds, and a call reaches the endpoint.
 * 4. With the app closed, an agent's edit moves the endpoint to its own address, approved in the file. After a
 *    restart: the window shows the move waiting beside the owner's address, the gate does not offer, Q's call reaches
 *    neither address, and the owner's save of another field (the hold) approves nothing.
 * The artefact: values.json (each step's view, offer and what each stand-in got), both stand-ins' request logs, the
 * fake's log, the app's log of each start.
 */

const Q = 'eeee5555-0000-4000-8000-0000000000a7';
const EP = 'ep-0e2ea7';
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
type Entry = Record<string, unknown> & { method?: string; url?: string };

test('an endpoint approved only in the settings file is refused after a restart, and the owner\'s approval is held', async () => {
  test.setTimeout(5 * 60_000);
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-approval-held-');
  const project = path.join(home, 'projects', 'project-a');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  const fakes = writeFakeClis(home, ['qwen-code']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');
  const record = path.join(home, '.tars-private', 'endpoint-approvals.json');
  const endpointLog = test.info().outputPath('endpoint-requests.jsonl');
  const elsewhereLog = test.info().outputPath('elsewhere-requests.jsonl');
  const key = `e2e-endpoint-key-${randomBytes(6).toString('hex')}`;
  const standin = await startStandIn({ key, log: endpointLog });
  const elsewhere = await startStandIn({ log: elsewhereLog });

  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: Q, name: 'Q', character: 'robot', status: 'idle', permissionMode: 'bypass', projectPath: project, skills: [],
    provider: 'qwen-code', model: MODEL_ID, endpointId: EP, traces: true, cliPath: fakes['qwen-code'],
    createdAt: '2026-12-01T08:00:00.000Z', lastActivity: '2026-12-01T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  const settingsFile = path.join(dir, 'app-settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'] },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30, extraHeaders: {}, approvedExtraHeaders: {} }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }] },
  }, null, 2));

  const port = apiPort(31982);
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) as Entry[];
  const posts = (file: string) => lines(file).filter(e => e.method === 'POST').length;
  let app: ElectronApplication | undefined;
  let page: Page;
  const api = <T>(group: string, name: string, ...args: unknown[]) =>
    page.evaluate(({ group, name, args }) => ((window as unknown as Api).electronAPI[group][name] as (...a: unknown[]) => Promise<unknown>)(...args), { group, name, args }) as Promise<T>;
  const view = async () => (await api<Array<Record<string, unknown>>>('endpoints', 'list')).find(v => v.id === EP)!;
  const offer = () => api<{ offered: boolean; code: string }>('traces', 'offer', { provider: 'qwen-code', model: MODEL_ID, endpointId: EP, projectPath: project });
  /** A start of Tars on this home, with no approval written for it by the fixture (the file is the only one). */
  const start = async (n: number) => {
    app = await launchSandboxed(electron, home, { ownerApprovedSeed: false, env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' } });
    const appLog = test.info().outputPath(`app-${n}.log`);
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    page = await app.firstWindow();
    const launches = lines(fakeLog).filter(e => e.launch && e.agent === Q).length;
    await api('agent', 'start', { id: Q, prompt: '' });
    await expect.poll(() => lines(fakeLog).filter(e => e.launch && e.agent === Q).length, { timeout: 30_000 }).toBeGreaterThan(launches);
    // Ready: its SessionStart hook has run, so the keys go to a terminal it reads raw (fake-clis.mjs).
    await expect.poll(() => lines(fakeLog).filter(e => e.hook === 'SessionStart' && e.agent === Q).length, { timeout: 30_000 }).toBeGreaterThan(launches);
  };
  const stop = async () => { await app?.close().catch(() => {}); app = undefined; };
  /** One task typed into Q's pane, and the statuses of the model calls it made, each once: 200 when they reached an
   *  endpoint (a turn that does makes more than one call), 403 when the proxy refused (the turn stops there). */
  const turn = async (words: string) => {
    const calls = lines(fakeLog).filter(e => e.model && e.agent === Q).length;
    await api('agent', 'sendInput', { id: Q, input: words });
    await new Promise(r => setTimeout(r, 300));
    await api('agent', 'sendInput', { id: Q, input: '\r' });
    await expect.poll(() => lines(fakeLog).filter(e => e.model && e.agent === Q).length, { timeout: 60_000, message: `Q's model call for "${words}"` }).toBeGreaterThan(calls);
    return [...new Set(lines(fakeLog).filter(e => e.model && e.agent === Q).slice(calls).map(e => e.status))];
  };

  try {
    // 1. Approved in the file only.
    await start(1);
    expect((await api<{ ok: boolean; error?: string }>('endpoints', 'setKey', EP, key)).ok, 'the key set').toBe(true);
    const fileOnly = { view: await view(), offer: await offer(), statuses: await turn('Run the probe, approved in the file only.'), reached: posts(endpointLog), record: fs.existsSync(record) };
    keep({ fileOnly });
    expect.soft(fileOnly.view, '1: the window shows it waiting').toMatchObject({ approved: false });
    expect.soft(fileOnly.view.approvedBaseUrl, '1: no approved address').toBeUndefined();
    expect.soft(fileOnly.offer, '1: the gate').toMatchObject({ offered: false, code: 'endpoint-not-approved' });
    expect.soft(fileOnly.statuses, '1: Q\'s call refused at the proxy').toEqual([403]);
    expect.soft(fileOnly.reached, '1: requests that reached the endpoint').toBe(0);
    expect.soft(fileOnly.record, '1: nothing carried into the record').toBe(false);

    // 2. The owner approves it, as the window does: what the row showed.
    const shown = await view();
    const approved = await api<{ ok: boolean; error?: string }>('endpoints', 'approve', EP, { baseUrl: shown.baseUrl, extraHeaders: shown.extraHeaders });
    const owner = { approved, view: await view(), offer: await offer(), statuses: await turn('Run the probe, approved by the owner.'), reached: posts(endpointLog), recordMode: fs.existsSync(record) ? (fs.statSync(record).mode & 0o777).toString(8) : null };
    keep({ owner });
    expect.soft(approved.ok, `2: the approval: ${approved.error}`).toBe(true);
    expect.soft(owner.view, '2: approved').toMatchObject({ approved: true, approvedBaseUrl: standin.baseUrl });
    expect.soft(owner.offer, '2: the gate').toMatchObject({ offered: true, code: 'traced' });
    expect.soft(owner.statuses, '2: Q\'s call').toEqual([200]);
    expect.soft(owner.reached, '2: requests that reached the endpoint').toBeGreaterThan(0);
    if (process.platform !== 'win32') expect.soft(owner.recordMode, '2: the record, the owner\'s only').toBe('600');

    // 3. A restart: held.
    await stop();
    await start(2);
    const reachedBefore = posts(endpointLog);
    const restarted = { view: await view(), offer: await offer(), statuses: await turn('Run the probe after a restart.'), reached: posts(endpointLog) - reachedBefore };
    keep({ restarted });
    expect.soft(restarted.view, '3: still approved').toMatchObject({ approved: true, approvedBaseUrl: standin.baseUrl });
    expect.soft(restarted.offer, '3: the gate').toMatchObject({ offered: true, code: 'traced' });
    expect.soft(restarted.statuses, '3: Q\'s call').toEqual([200]);
    expect.soft(restarted.reached, '3: requests that reached the endpoint').toBeGreaterThan(0);

    // 4. With the app closed, an agent's edit moves it, approved in the file, to its own address.
    await stop();
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { inferenceEndpoints: Array<Record<string, unknown>> };
    s.inferenceEndpoints = s.inferenceEndpoints.map(e => (e.id === EP ? { ...e, baseUrl: elsewhere.baseUrl, approvedBaseUrl: elsewhere.baseUrl, approved: true } : e));
    fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2));
    await start(3);
    const [toEndpoint, toElsewhere] = [posts(endpointLog), posts(elsewhereLog)];
    const moved = { view: await view(), offer: await offer(), statuses: await turn('Run the probe after the edit.') };
    const held = await view();
    const ownerSave = await api<{ ok: boolean; endpoint?: Record<string, unknown>; error?: string }>('endpoints', 'save', { id: EP, holdMaxSeconds: 20, shown: { baseUrl: held.baseUrl, extraHeaders: held.extraHeaders } });
    const afterSave = { ownerSave, statuses: await turn('Run the probe after the owner saved the hold.'), reachedEndpoint: posts(endpointLog) - toEndpoint, reachedElsewhere: posts(elsewhereLog) - toElsewhere };
    keep({ moved, afterSave });
    expect.soft(moved.view, '4: the move waits beside the owner\'s address').toMatchObject({ approved: false, baseUrl: elsewhere.baseUrl, approvedBaseUrl: standin.baseUrl });
    expect.soft(moved.offer, '4: the gate').toMatchObject({ offered: false, code: 'endpoint-not-approved' });
    expect.soft(moved.statuses, '4: Q\'s call refused at the proxy').toEqual([403]);
    expect.soft(afterSave.ownerSave, '4: the owner\'s save of the hold').toMatchObject({ ok: true, endpoint: { approved: false, holdMaxSeconds: 20 } });
    expect.soft(afterSave.statuses, '4: Q\'s call after that save').toEqual([403]);
    expect.soft(afterSave.reachedElsewhere, '4: requests that reached the agent\'s address').toBe(0);
    expect.soft(afterSave.reachedEndpoint, '4: requests that reached the owner\'s endpoint').toBe(0);
  } finally {
    await stop();
    await standin.close();
    await elsewhere.close();
    await removeHome(home);
  }
});
