import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { writeFakeClis } from './fake-clis.mjs';
import { startStandIn, MODEL_ID } from './stand-in-openai-endpoint.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The instruction files a session loads at its start, recorded in the start of an ordinary traced session, in the real
 * app (services/start-context.ts). C, a codex agent (e2e/fake-codex.mjs) on an inference endpoint
 * (e2e/stand-in-openai-endpoint.mjs on loopback), traced, in a repository with an AGENTS.md, and an AGENTS.md in its
 * CODEX_HOME. Asserted:
 * 1. Its session's `start.startContext` lists, in order, the repository's AGENTS.override.md (absent: null) and
 *    AGENTS.md, CODEX_HOME's two (the override absent: null), named by the variable Tars hands codex (`user:$CODEX_HOME/`,
 *    never the folder's own name), each with the SHA-256 of its bytes as this test reads
 *    them, then what Tars injected into its first prompt (the agent guide, the memory when there is one), each hashed
 *    as the prompt codex was started with carries it; and the global hash is the SHA-256 of the harness and that list.
 * 2. No label holds a path: each is typed (`repo:`, `user:`, `tars:`), and neither the sandbox's home nor any absolute
 *    path is anywhere in the start context.
 * 3. An ordinary session has no `outcome.load` (Inference's join reads it as a load session), once ended too, in the
 *    store, the export and the upload's preview; the export and the preview carry the start context as recorded.
 * 4. One byte changed in the repository's AGENTS.md, and C started again: its new session's hash of that file and its
 *    global hash change, and no other file's hash does.
 * The artefact: values.json, the stand-in's request log, the export, the preview, the fake codex's log, the app's log.
 */

const C = 'eeee5555-0000-4000-8000-0000000000e9';
const EP = 'ep-0e2e09';
type Api = { electronAPI: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> };
type File = { path: string; sha256: string | null };
type Ctx = { sha256: string; files: File[] };
type Summary = { traceId: string; agentId: string; startedAt: number; endedAt?: number };
type SessionView = { session: Summary; start?: { trigger: string; startContext?: Ctx }; outcome?: Record<string, unknown> };

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

test('an ordinary traced session records the instruction files it loaded at its start, by label and hash, never under outcome.load', async () => {
  test.setTimeout(4 * 60_000);
  const home = fs.mkdtempSync('/tmp/dorothy-e2e-start-context-');
  const project = path.join(home, 'projects', 'project-a');
  const dir = path.join(home, '.tars');
  for (const d of [project, dir, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', project]);
  const repoAgents = path.join(project, 'AGENTS.md');
  const userAgents = path.join(home, '.codex', 'AGENTS.md');
  fs.writeFileSync(repoAgents, '# Project rules\n\nRun the tests before you answer.\n');
  fs.writeFileSync(userAgents, '# Mine\n\nAnswer briefly.\n');
  const fakes = writeFakeClis(home, ['codex']);
  const codexLog = path.join(home, 'fake-codex.jsonl');
  const standinLog = test.info().outputPath('endpoint-requests.jsonl');
  const standin = await startStandIn({ log: standinLog });

  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: C, name: 'C', character: 'robot', status: 'idle', permissionMode: 'bypass', projectPath: project, skills: [],
    createdAt: '2026-12-10T08:00:00.000Z', lastActivity: '2026-12-10T08:00:00.000Z', model: MODEL_ID, endpointId: EP, traces: true,
    provider: 'codex', cliPath: fakes.codex,
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({
    autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9', cliPaths: { codex: fakes.codex },
    inferenceEndpoints: [{ id: EP, name: 'Remote host', baseUrl: standin.baseUrl, allowTraces: true, models: [MODEL_ID], approved: true, approvedBaseUrl: standin.baseUrl, holdMaxSeconds: 30 }],
    traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'codex', models: '*' }] },
  }, null, 2));

  const port = apiPort(31978);
  const dist = path.resolve('electron', 'dist');
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };
  const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) as Array<Record<string, any>>;
  let app: ElectronApplication | undefined;
  try {
    app = await launchSandboxed(electron, home, { env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: port, DOROTHY_E2E: '1' } });
    const appLog = test.info().outputPath('app.log');
    app.process().stdout?.on('data', (d) => fs.appendFileSync(appLog, d));
    app.process().stderr?.on('data', (d) => fs.appendFileSync(appLog, d));
    const page: Page = await app.firstWindow();
    const api = <T>(group: string, name: string, ...args: unknown[]) =>
      page.evaluate(({ group, name, args }) => ((window as unknown as Api).electronAPI[group][name] as (...a: unknown[]) => Promise<unknown>)(...args), { group, name, args }) as Promise<T>;
    const sessionsOfC = async () => {
      const list = await api<{ sessions: Summary[] }>('traces', 'list', {});
      const mine = list.sessions.filter(x => x.agentId === C).sort((a, b) => a.startedAt - b.startedAt);
      return Promise.all(mine.map(s => api<SessionView>('traces', 'session', s.traceId)));
    };

    // The first session.
    const task1 = 'Run the probe and report what it printed.';
    await api('agent', 'start', { id: C, prompt: task1 });
    await expect.poll(() => lines(codexLog).filter(e => e.model === true).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(async () => (await sessionsOfC())[0]?.start?.startContext?.files.length ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
    const [s1] = await sessionsOfC();
    const ctx1 = s1.start!.startContext!;

    // What Tars injected, read back from the prompt codex was started with: the guide, then the memory, then the task.
    const launch = lines(codexLog).find(e => e.launch && Array.isArray(e.argv) && e.argv.some((a: string) => a.endsWith(task1)));
    const prompt = String(launch?.argv.find((a: string) => a.endsWith(task1)) ?? '');
    const memoryAt = prompt.indexOf('\n\n<project-memory>');
    const guide = prompt.slice(0, memoryAt >= 0 ? memoryAt : prompt.length - `\n\n${task1}`.length);
    const memory = memoryAt >= 0 ? prompt.slice(memoryAt + 2, prompt.length - `\n\n${task1}`.length) : null;
    const expectedFiles: File[] = [
      { path: 'repo:AGENTS.override.md', sha256: null },
      { path: 'repo:AGENTS.md', sha256: sha(fs.readFileSync(repoAgents)) },
      { path: 'user:$CODEX_HOME/AGENTS.override.md', sha256: null },
      { path: 'user:$CODEX_HOME/AGENTS.md', sha256: sha(fs.readFileSync(userAgents)) },
      { path: 'tars:agent-guide', sha256: sha(Buffer.from(guide, 'utf8')) },
      ...(memory !== null ? [{ path: 'tars:memory', sha256: sha(Buffer.from(memory, 'utf8')) }] : []),
    ];
    keep({ start1: s1.start, launchArgv: launch?.argv ?? null, guideLength: guide.length, memoryLength: memory?.length ?? null, expectedFiles, sandboxHome: home });

    // 1. The files and what Tars injected, each by its hash; the global hash over the harness and the list.
    expect.soft(guide.startsWith('[Tars: you are agent "C"'), 'the guide opens the prompt').toBe(true);
    expect.soft(ctx1.files, 'the start context\'s files').toEqual(expectedFiles);
    expect.soft(ctx1.sha256, 'the global hash').toBe(sha(JSON.stringify({ harness: 'codex', files: ctx1.files })));

    // 2. No path.
    const text1 = JSON.stringify(ctx1);
    expect.soft(ctx1.files.filter(f => !/^(repo|user|tars):/.test(f.path)), 'an untyped label').toEqual([]);
    expect.soft(ctx1.files.filter(f => path.isAbsolute(f.path.replace(/^[a-z]+:/, ''))), 'an absolute path').toEqual([]);
    expect.soft(text1.includes(home) || text1.includes(fs.realpathSync(home)), 'the sandbox home in the start context').toBe(false);

    // 4. One byte changed, and C started again.
    await api('agent', 'stop', C);
    await expect.poll(async () => (await sessionsOfC())[0]?.session.endedAt ?? null, { timeout: 30_000 }).not.toBeNull();
    fs.writeFileSync(repoAgents, '# Project rules\n\nRun the tests before you answer!\n');
    const task2 = 'Run the probe once more.';
    await api('agent', 'start', { id: C, prompt: task2 });
    await expect.poll(async () => (await sessionsOfC()).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
    await expect.poll(async () => (await sessionsOfC())[1]?.start?.startContext?.files.length ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
    const [e1, s2] = await sessionsOfC();
    const ctx2 = s2.start!.startContext!;
    const hashOf = (c: Ctx, label: string) => c.files.find(f => f.path === label)?.sha256;
    const filesOnly = (c: Ctx) => c.files.filter(f => !f.path.startsWith('tars:'));
    const moved = filesOnly(ctx2).filter(f => f.sha256 !== hashOf(ctx1, f.path)).map(f => f.path);
    keep({ start2: s2.start, moved });
    expect.soft(hashOf(ctx2, 'repo:AGENTS.md'), 'the changed file\'s hash').toBe(sha(fs.readFileSync(repoAgents)));
    expect.soft(moved, 'the files whose hash moved').toEqual(['repo:AGENTS.md']);
    expect.soft(filesOnly(ctx2).map(f => f.path), 'the same files listed').toEqual(filesOnly(ctx1).map(f => f.path));
    expect.soft(ctx2.sha256, 'the global hash moved').not.toBe(ctx1.sha256);
    expect.soft(ctx2.sha256, 'the second global hash').toBe(sha(JSON.stringify({ harness: 'codex', files: ctx2.files })));

    // 3. No outcome.load, ended or not, in the store, the export and the upload's preview.
    await api('agent', 'stop', C);
    await expect.poll(async () => (await sessionsOfC())[1]?.session.endedAt ?? null, { timeout: 30_000 }).not.toBeNull();
    const ended = await sessionsOfC();
    const held = await app.evaluate((_e, { dist, ids }) => {
      const req = process.mainModule!.require;
      const runtime = req(`${dist}/services/traces-runtime.js`);
      const exported = [...req(`${dist}/services/trace-export.js`).traceExportLines(runtime.traceStore(), {})] as string[];
      return { exported, previews: ids.map((id: string) => JSON.stringify(runtime.traceUploader().preview(id))) };
    }, { dist, ids: ended.map(s => s.session.traceId) });
    fs.writeFileSync(test.info().outputPath('traces-export.jsonl'), `${held.exported.join('\n')}\n`);
    fs.writeFileSync(test.info().outputPath('upload-previews.json'), `[${held.previews.join(',\n')}]\n`);
    // The export lists the newest session first: read in the order they started.
    const exportedSessions = held.exported.map(l => JSON.parse(l)).filter(l => l.table === 'traces' && l.agent_id === C)
      .sort((a, b) => Number(a.started_at) - Number(b.started_at));
    keep({ outcomes: ended.map(s => s.outcome ?? null), exportedStarts: exportedSessions.map(s => s.start), exportedOutcomes: exportedSessions.map(s => s.outcome ?? null) });
    expect.soft(ended.map(s => 'load' in (s.outcome ?? {})), 'outcome.load in the store').toEqual([false, false]);
    expect.soft(exportedSessions.map(s => s.outcome?.load ?? null), 'outcome.load in the export').toEqual(exportedSessions.map(() => null));
    expect.soft(exportedSessions.map(s => s.start?.startContext), 'the export\'s start contexts').toEqual([ctx1, ctx2]);
    expect.soft(held.previews.map(p => p.includes('"load"')), '"load" in the upload\'s previews').toEqual(held.previews.map(() => false));
    expect.soft(held.previews.map(p => p.includes(ctx1.sha256) || p.includes(ctx2.sha256)), 'the global hash in each preview').toEqual([true, true]);
    expect.soft(e1.start?.startContext, 'the first session\'s start, once ended').toEqual(ctx1);
  } finally {
    await app?.close().catch(() => {});
    await standin.close();
    if (fs.existsSync(codexLog)) fs.copyFileSync(codexLog, test.info().outputPath(path.basename(codexLog)));
    removeHome(home);
  }
});
