import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The install header (trace feature A4, 27/11): an inference endpoint may keep its own copy of every request it serves,
 * uploaded or not. Tars's endpoint proxy tells it the install's back-office id on every request (X-Install-Id), with
 * the session headers, so that a deletion of the whole install at the back-office can reach that copy too. Since the
 * one switch (the owner's decision of 01/12) the endpoint has no header switch: the headers follow sharing, for an
 * endpoint whose traces the owner allowed.
 *
 * Two harnesses run on one endpoint through the proxy: Q, a qwen-code agent, and O, an opencode agent (the stand-ins
 * of e2e/fake-clis.mjs, which call the endpoint where Tars points each: OPENAI_BASE_URL for qwen-code, the provider in
 * OPENCODE_CONFIG_CONTENT for opencode). The endpoint is e2e/stand-in-openai-endpoint.mjs, which logs every request's
 * headers; the back-office is a stand-in here that numbers the installs it registers with canonical uuids written in
 * capitals (INSTALL(1), INSTALL(2) upper-cased: the endpoint is told them in lower case, the value's contract) and takes
 * a deletion. Each step is one turn of each agent, and what the endpoint saw of that turn:
 * 1. Sharing off, though the endpoint's settings still say the old `sendSessionHeaders: true`: no header at all.
 * 2. Sharing on, no registration: the session headers on every request of both harnesses, no X-Install-Id.
 * 3. Registered with the back-office: INSTALL(1), on every request of both harnesses.
 * 4. After "delete everything" at the back-office (a DELETE answered 200, sharing taken back): no header, INSTALL(1)
 *    never again.
 * 5. Sharing on again, a new registration: INSTALL(2), and INSTALL(1) nowhere after step 4.
 * 5b. (Added after the code of af510050a, and shown red on the code before it.) Deleted and shared again with a
 *     back-office that issues an id the upload takes but that is no canonical uuid (install.3): the session headers,
 *     no X-Install-Id, and the app's log says why once, in a line that names no id.
 * 6. (The owner's ruling of 01/12: his approval turns an endpoint's traces on.) A save that still says traces off, as
 *    a form of an older Tars sends it, sharing on: the headers stop, or the setting is kept.
 * 7. Sharing turned off (`traces:stopSharing`): a header goes.
 * The artefact: values.json (each step's headers as the endpoint saw them, per agent), the endpoint's request log,
 * the back-office's request log, the fakes' log, the app's log.
 */

const Q = 'eeee5555-0000-4000-8000-0000000000f1';
const O = 'eeee5555-0000-4000-8000-0000000000f2';
const EP = 'ep-0e2e04';
/** The id the back-office stand-in gives its n-th registration, as the endpoint must be told it: a lower-case uuid. */
const INSTALL = (n: number) => `0e2e0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
type Entry = Record<string, unknown> & { method?: string; url?: string; headers?: Record<string, string> };

test('an endpoint is told the install\'s back-office id only with the owner\'s switch, only while registered, never an id deleted', async () => {
  test.setTimeout(4 * 60_000);
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-install-header-');
  const project = path.join(home, 'projects', 'project-a');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  const fakes = writeFakeClis(home, ['qwen-code', 'opencode']);
  const fakeLog = path.join(home, 'fake-cli.jsonl');
  const standinLog = test.info().outputPath('endpoint-requests.jsonl');
  const backOfficeLog = test.info().outputPath('back-office-requests.jsonl');
  const key = `e2e-endpoint-key-${randomBytes(6).toString('hex')}`;
  const standin = await startStandIn({ key, log: standinLog });

  // The back-office: numbers the installs it registers, takes what is sent, and deletes an install it knows.
  let installs = 0;
  // Step 5b: the back-office issues an id the upload takes but that is no canonical uuid.
  let notUuid = false;
  const tokens = new Map<string, string>();
  const backOffice = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      let status = 200;
      let body: unknown = {};
      if (req.method === 'POST' && req.url === '/v1/installs') {
        const t = `e2e-install-token-${randomBytes(6).toString('hex')}`;
        // A canonical uuid with capitals, as a back-office may store one: the endpoint is told it in lower case.
        tokens.set(t, notUuid ? `install.${++installs}` : INSTALL(++installs).toUpperCase());
        [status, body] = [201, { installId: tokens.get(t), token: t, limits: {}, retentionDays: 90 }];
      } else if (!tokens.has(token)) {
        [status, body] = [401, { error: 'unauthorized' }];
      } else if (req.method === 'DELETE' && req.url === '/v1/installs/me') {
        tokens.delete(token);
        body = { deleted: { sessions: 0 }, deletedAt: Date.now(), receipt: 'del_e2e' };
      } else if (req.method === 'POST' && req.url === '/v1/blobs/missing') {
        body = { missing: [] };
      } else if (req.method === 'PUT' && req.url?.startsWith('/v1/batches/')) {
        body = { replayed: false, missingBlobs: [] };
      }
      fs.appendFileSync(backOfficeLog, `${JSON.stringify({ method: req.method, url: req.url, auth: token ? 'present' : 'none', status, installId: (body as { installId?: string }).installId })}\n`);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>(resolve => backOffice.listen(0, '127.0.0.1', () => resolve()));
  const backOfficeUrl = `http://127.0.0.1:${(backOffice.address() as AddressInfo).port}`;

  const agent = (id: string, name: string, provider: string, cliPath: string) => ({
    id, name, character: 'robot', status: 'idle', permissionMode: 'bypass', projectPath: project, skills: [], provider,
    model: MODEL_ID, endpointId: EP, traces: true, cliPath, createdAt: '2026-11-27T08:00:00.000Z', lastActivity: '2026-11-27T08:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    agent(Q, 'Q', 'qwen-code', fakes['qwen-code']),
    agent(O, 'O', 'opencode', fakes.opencode),
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { qwencode: fakes['qwen-code'], opencode: fakes.opencode },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30, sendSessionHeaders: true }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'qwen-code', models: '*' }, { harness: 'opencode', models: '*' }], uploadUrl: backOfficeUrl },
  }, null, 2));

  const port = apiPort(31950);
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
    const pass = () => app!.evaluate((_e, d) => process.mainModule!.require(`${d}/services/traces-runtime.js`).traceUploader().runOnce(), dist);
    const shown = { baseUrl: standin.baseUrl, extraHeaders: {} };
    const owned = { id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, holdMaxSeconds: 30, shown };
    const view = async () => (await api<Array<Record<string, unknown>>>('endpoints', 'list')).find(v => v.id === EP);

    expect((await api<{ ok: boolean; error?: string }>('endpoints', 'setKey', EP, key)).ok, 'the key set').toBe(true);
    for (const id of [Q, O]) {
      await page.evaluate((id) => ((window as unknown as Api).electronAPI.agent.start as (p: unknown) => Promise<unknown>)({ id, prompt: '' }), id);
    }
    const launched = (id: string) => lines(fakeLog).some(e => e.launch && e.agent === id);
    await expect.poll(() => launched(Q) && launched(O), { timeout: 30_000 }).toBe(true);
    // Ready, not merely launched: the stand-in Qwen Code runs its SessionStart hook before it reads its terminal raw
    // (fake-clis.mjs), and keys typed before that meet a cooked terminal, which turns the Enter into a newline: the
    // task is never sent (seen under load, qa/traces-stack refresh 3). The stand-in opencode runs no hook: launched,
    // it reads raw already.
    await expect.poll(() => lines(fakeLog).some(e => e.hook === 'SessionStart' && e.agent === Q), { timeout: 30_000, message: 'Q ready' }).toBe(true);

    // One turn of each agent, and what the endpoint got for it: each request's session and install headers. While the
    // session headers go, X-Agent-Id says whose each request is; while they do not, nothing does.
    type Seen = { agent: string | null; session: string | null; install: string | null };
    const steps: Record<string, Seen[]> = {};
    const turn = async (step: string) => {
      const before = lines(standinLog).length;
      const answersBefore = { [Q]: lines(fakeLog).filter(e => e.answer && e.agent === Q).length, [O]: lines(fakeLog).filter(e => e.answer && e.agent === O).length };
      // Typed as a person types into a pane: the words, then Enter on its own.
      for (const id of [Q, O]) {
        await api('agent', 'sendInput', { id, input: `Run the probe for ${step}.` });
        await api('agent', 'sendInput', { id, input: '\r' });
      }
      await expect.poll(() => [Q, O].every(id => lines(fakeLog).filter(e => e.answer && e.agent === id).length > answersBefore[id]), { timeout: 60_000, message: `both turns of ${step}` }).toBe(true);
      const reached = lines(standinLog).slice(before).filter(e => e.method === 'POST' && e.headers);
      const seen = reached.map(r => ({ agent: r.headers!['x-agent-id'] ?? null, session: r.headers!['x-session-id'] ?? null, install: r.headers!['x-install-id'] ?? null }));
      steps[step] = seen;
      keep({ steps });
      expect.soft(seen.length, `both harnesses reached the endpoint in ${step}`).toBeGreaterThanOrEqual(2);
      return seen;
    };
    /** Every request carried the session headers, both agents among them, and this install header (null: none). */
    const withHeaders = (seen: Seen[], install: string | null) => {
      expect.soft(seen.every(s => s.session !== null && s.agent !== null), 'the session headers on every request').toBe(true);
      expect.soft(new Set(seen.map(s => s.agent)), 'both agents told apart').toEqual(new Set([Q, O]));
      expect.soft(seen.map(s => s.install), 'the install header').toEqual(seen.map(() => install));
    };
    const noHeader = (seen: Seen[], what: string) => expect.soft(seen.every(s => s.agent === null && s.session === null && s.install === null), what).toBe(true);

    // 1. Sharing off: no header at all, though the endpoint's settings still carry the old `sendSessionHeaders: true`.
    expect.soft(await view(), 'no header switch on the endpoint').not.toHaveProperty('sendSessionHeaders');
    noHeader(await turn('1-sharing-off'), 'step 1: sharing off, no header');

    // 2. Sharing on, not registered yet: the session headers, no install header.
    const consent = await api<{ ok: boolean; error?: string }>('traces', 'giveUploadConsent');
    keep({ consent });
    expect.soft(consent.ok, `consent: ${consent.error}`).toBe(true);
    withHeaders(await turn('2-on-unregistered'), null);

    // 3. Registered.
    const firstPass = await pass();
    keep({ firstPass, registered: await api('traces', 'uploadState') });
    withHeaders(await turn('3-registered'), INSTALL(1));

    // 4. Deleted everywhere: sharing taken back with it, so no header.
    const deleted = await api<{ ok: boolean; error?: string }>('traces', 'deleteEverywhere');
    keep({ deleted });
    expect.soft(deleted.ok, `step 4: the deletion: ${deleted.error}`).toBe(true);
    noHeader(await turn('4-deleted'), 'step 4: no header after the deletion');

    // 5. Shared again: a new registration.
    const again = await api<{ ok: boolean; error?: string }>('traces', 'giveUploadConsent');
    const secondPass = await pass();
    keep({ again, secondPass });
    expect.soft(again.ok, `consent again: ${again.error}`).toBe(true);
    withHeaders(await turn('5-registered-again'), INSTALL(2));

    // 5b. A back-office that issues an id that is no canonical uuid (install.3): no install header, and one neutral log
    // line.
    const deletedAgain = await api<{ ok: boolean; error?: string }>('traces', 'deleteEverywhere');
    notUuid = true;
    const thirdConsent = await api<{ ok: boolean; error?: string }>('traces', 'giveUploadConsent');
    const thirdPass = await pass();
    keep({ deletedAgain, thirdConsent, thirdPass });
    expect.soft(deletedAgain.ok && thirdConsent.ok, `step 5b: deleted and shared again: ${deletedAgain.error ?? thirdConsent.error ?? ''}`).toBe(true);
    withHeaders(await turn('5b-not-a-uuid'), null);
    const said = fs.readFileSync(appLog, 'utf8').split('\n').filter(l => /not a canonical uuid/i.test(l));
    keep({ notUuidLog: said });
    expect.soft(said, 'step 5b: the log says why, once').toHaveLength(1);
    expect.soft(said.join('\n'), 'step 5b: the line names no id').not.toContain('install.3');

    // 6. A save that still says traces off (a form of an older Tars), sharing on: it decides nothing, the headers go
    // (the owner's ruling of 01/12: his approval turns an endpoint's traces on).
    const tracesOff = await api<{ ok: boolean; error?: string }>('endpoints', 'save', { ...owned, allowTraces: false });
    keep({ tracesOff, afterTracesOff: await view() });
    expect.soft(tracesOff.ok, `step 6: the save: ${tracesOff.error}`).toBe(true);
    expect.soft(await view(), 'step 6: no trace setting kept').not.toHaveProperty('allowTraces');
    withHeaders(await turn('6-old-traces-off'), null);

    // 7. Sharing turned off (the one switch): no header.
    const off = await api<{ ok: boolean }>('traces', 'stopSharing');
    expect.soft(off.ok, 'step 7: sharing off').toBe(true);
    noHeader(await turn('7-sharing-off'), 'step 7: sharing off, no header');

    const deletedAt = Object.keys(steps).indexOf('4-deleted');
    const afterDelete = Object.entries(steps).slice(deletedAt).flatMap(([, s]) => s.map(x => x.install));
    keep({ backOffice: lines(backOfficeLog) });
    expect.soft(afterDelete.some(v => v?.toLowerCase() === INSTALL(1)), 'the deleted id sent again, in any case').toBe(false);
  } finally {
    await app?.close().catch(() => {});
    await standin.close();
    await new Promise(r => backOffice.close(() => r(undefined)));
    await removeHome(home);
  }
});
