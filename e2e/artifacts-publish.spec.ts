import { test, expect, _electron as electron } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * Publishing a page through mcp-artifacts, the seventh server, in the real app (A1 of the artifacts plan, step 3:
 * the E2E's steps 1, 2 and 5, before the view exists).
 *
 * Tars registers its servers as a packaged Tars does at its start (setupMcpOrchestrator, on the seven bundles of this
 * tree): tars-artifacts runs once for every agent, and claude's config names it as an HTTP server on Tars's API.
 * Three agents run a stand-in for claude that reads its config as claude does and calls the server's tools through
 * that entry, each with its own terminal token: A and B in one project, C in another.
 *
 * Asserted:
 * 1. A publishes a folder (index.html and assets/app.js, named by an absolute path) with artifact_publish: version 1,
 *    whose publisher, in Tars's store, is A, with A's project; its files read back byte for byte.
 * 2. B, A's teammate, reads it (artifact_read gives the head and the files), and its artifact_update is refused,
 *    naming A; the history still holds one version.
 * 3. C, of the other project, cannot read it, nor find it with artifact_list.
 * 4. A publishing ~/.tars-private is refused by the server, and nothing is stored.
 * 5. One process serves tars-artifacts for the three agents (macOS and Linux, read with ps).
 * Red on main (58f2863b44): there is no tars-artifacts entry in claude's config.
 * The artefact: values.json (each stand-in's calls and answers, the store's record, the servers' processes).
 * Reproduce: npx playwright test e2e/artifacts-publish.spec.ts
 */


function standIn(home: string, site: string): string {
  return writeNodeCli(path.join(home, 'cli-claude.cjs'), [
    "const fs = require('fs'); const path = require('path');",
    "if (process.argv.includes('--version')) { console.log('2.1.312 (Claude Code)'); process.exit(0); }",
    `const home = ${JSON.stringify(home)}; const site = ${JSON.stringify(site)};`,
    "const me = process.env.CLAUDE_AGENT_ID;",
    "const seen = { calls: [] };",
    "const done = () => fs.writeFileSync(path.join(home, `seen-${me}.json`), JSON.stringify(seen, null, 2));",
    "const waitFor = async (file) => { for (let i = 0; i < 600 && !fs.existsSync(file); i++) await new Promise(r => setTimeout(r, 200)); return fs.readFileSync(file, 'utf8'); };",
    "(async () => {",
    "  try {",
    "    const at = process.argv.indexOf('--mcp-config');",
    "    const files = [...(at >= 0 ? [process.argv[at + 1]] : []), path.join(home, '.claude.json')];",
    "    const cfg = Object.assign({}, ...files.reverse().map(f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {}; } catch { return {}; } }));",
    "    const entry = cfg['tars-artifacts'];",
    "    seen.entry = entry ? { type: entry.type, url: entry.url } : null;",
    "    if (!entry || entry.type !== 'http') throw new Error('no HTTP entry for tars-artifacts');",
    "    const headers = Object.fromEntries(Object.entries(entry.headers || {}).map(([k, v]) => [k, String(v).replace(/\\$\\{([A-Za-z0-9_]+)\\}/g, (_, n) => process.env[n] || '')]));",
    "    const post = (body) => fetch(entry.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });",
    "    const messages = text => text.split('\\n').filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5)); } catch { return null; } }).filter(Boolean);",
    "    await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '2.1.312' } } });",
    "    let id = 10;",
    "    const call = async (name, args) => {",
    "      const r = await post({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });",
    "      const m = messages(await r.text()).find(x => x.id === id) || {};",
    "      const result = { name, args, status: r.status, isError: !!(m.result && m.result.isError), text: (m.result && m.result.content || []).map(c => c.text || '').join('\\n').slice(0, 2000), error: m.error ? m.error.message : undefined };",
    "      seen.calls.push(result); done(); return result;",
    "    };",
    "    if (me === 'a') {",
    "      const published = await call('artifact_publish', { kind: 'page', title: 'Harbor report', path: site, message: 'first draft' });",
    "      const art = (/art-[0-9a-f]{12}/.exec(published.text) || [])[0] || '';",
    "      await call('artifact_publish', { kind: 'page', title: 'Secrets', path: path.join(home, '.tars-private') });",
    "      fs.writeFileSync(path.join(home, 'published'), art);",
    "    } else {",
    "      const art = await waitFor(path.join(home, 'published'));",
    "      await call('artifact_read', { id: art, file: 'index.html' });",
    "      await call('artifact_list', { scope: 'project' });",
    "      if (me === 'b') await call('artifact_update', { id: art, base_version: 1, content: '<p>B was here</p>' });",
    "    }",
    "  } catch (e) { seen.error = String(e && e.message || e); }",
    "  seen.finished = true; done();",
    "})();",
    "process.stdout.write('stand-in ready\\r\\n');",
    'process.stdin.resume();',
    '',
  ].join('\n'));
}

function serversOf(resources: string, bundle: string): number[] {
  if (process.platform === 'win32') return [];
  const out = execFileSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    return m && m[2].includes(path.join(resources, bundle, 'dist', 'bundle.js')) ? [Number(m[1])] : [];
  });
}

type Call = { name: string; status: number; isError: boolean; text: string; error?: string };
type Seen = { entry: unknown; calls: Call[]; error?: string; finished?: boolean };

test('an agent publishes a page through mcp-artifacts; its teammate reads it and cannot change it; another project sees nothing', async () => {
  test.setTimeout(240_000);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-artifacts-publish-'));
  const one = path.join(home, 'projects', 'harbor');
  const two = path.join(home, 'projects', 'lighthouse');
  const site = path.join(home, 'site');
  const dir = path.join(home, '.tars');
  for (const d of [one, two, path.join(site, 'assets'), dir, path.join(home, '.tars-private')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><h1>Harbor</h1><script src="assets/app.js"></script>');
  fs.writeFileSync(path.join(site, 'assets', 'app.js'), 'document.title = "Harbor";');
  fs.writeFileSync(path.join(home, '.tars-private', 'settings-secrets.json'), '{"key":"not to publish"}');
  const cli = standIn(home, site);
  const base = { character: 'robot', provider: 'claude', status: 'idle', skills: [], cliPath: cli, role: 'worker', createdAt: '2026-12-08T08:00:00.000Z', lastActivity: '2026-12-08T08:00:00.000Z' };
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([
    { ...base, id: 'a', name: 'Harbor Writer', projectPath: one },
    { ...base, id: 'b', name: 'Harbor Reviewer', projectPath: one },
    { ...base, id: 'c', name: 'Lighthouse Keeper', projectPath: two },
  ], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([one, two]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  // mcp-artifacts's bundle of this tree where a packaged Tars has it: a development run finds none under its
  // resources. The other six are not needed here (their servers give up without a bundle, as they would anywhere).
  const resources = path.join(home, 'resources');
  fs.mkdirSync(path.join(resources, 'mcp-artifacts', 'dist'), { recursive: true });
  fs.copyFileSync(path.resolve('mcp-artifacts', 'dist', 'bundle.js'), path.join(resources, 'mcp-artifacts', 'dist', 'bundle.js'));
  fs.copyFileSync(path.resolve('mcp-artifacts', 'package.json'), path.join(resources, 'mcp-artifacts', 'package.json'));
  const seenBy = (id: string): Seen | undefined => { try { return JSON.parse(fs.readFileSync(path.join(home, `seen-${id}.json`), 'utf8')); } catch { return undefined; } };
  const values: Record<string, unknown> = {};
  const keep = (more: Record<string, unknown>) => { Object.assign(values, more); recordValues(values); };

  const app = await launchSandboxed(electron, home, {
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31530), DOROTHY_E2E: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!(window as unknown as { electronAPI?: unknown }).electronAPI, undefined, { timeout: 60_000 });
    const dist = path.resolve('electron', 'dist');
    await app.evaluate(async (_e, { resources, dist }) => {
      const was = process.resourcesPath;
      Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true, writable: true });
      try {
        await process.mainModule!.require(`${dist}/services/mcp-orchestrator.js`).setupMcpOrchestrator({});
      } finally {
        Object.defineProperty(process, 'resourcesPath', { value: was, configurable: true, writable: true });
      }
    }, { resources, dist });

    type Win = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } };
    for (const id of ['a', 'b', 'c']) await page.evaluate(i => (window as unknown as Win).electronAPI.agent.start({ id: i, prompt: '' }), id);
    try {
      await expect.poll(() => ['a', 'b', 'c'].filter(id => seenBy(id)?.finished).length, { timeout: 150_000 }).toBe(3);
    } finally {
      keep({ seen: { a: seenBy('a') ?? null, b: seenBy('b') ?? null, c: seenBy('c') ?? null } });
    }
    const [a, b, c] = ['a', 'b', 'c'].map(id => seenBy(id)!);
    for (const [id, s] of Object.entries({ a, b, c })) expect(s.error, id).toBeUndefined();

    // 1. Published by A, as A.
    const published = a.calls[0];
    expect(published.isError, published.text).toBe(false);
    const art = /art-[0-9a-f]{12}/.exec(published.text)?.[0];
    expect(art, published.text).toBeTruthy();
    const stored = await app.evaluate((_e, { dist, art }) => {
      const { artifactStore } = process.mainModule!.require(`${dist}/services/artifacts/index.js`);
      const store = artifactStore();
      return {
        artifact: store.get(art), history: store.history(art), files: store.versionFiles(art, 1),
        index: store.readFile(art, 1, 'index.html').toString(), app: store.readFile(art, 1, 'assets/app.js').toString(),
        all: store.list({}).map((x: { id: string; title: string }) => [x.id, x.title]),
      };
    }, { dist, art: art! });
    keep({ stored });
    expect(stored.artifact).toMatchObject({ publisherId: 'a', publisherName: 'Harbor Writer', projectPath: one, kind: 'page', head: 1, sharing: 'only-you' });
    expect(stored.files.map((f: { path: string }) => f.path)).toEqual(['assets/app.js', 'index.html']);
    expect(stored.index).toBe(fs.readFileSync(path.join(site, 'index.html'), 'utf8'));
    expect(stored.app).toBe(fs.readFileSync(path.join(site, 'assets', 'app.js'), 'utf8'));

    // 2. B reads, and cannot update.
    const [bRead, bList, bUpdate] = b.calls;
    expect(bRead.isError, bRead.text).toBe(false);
    expect(bRead.text).toContain('head v1');
    expect(bRead.text).toContain('<h1>Harbor</h1>');
    expect(bList.text).toContain(art!);
    expect(bUpdate.isError).toBe(true);
    expect(bUpdate.text).toMatch(/Harbor Writer/);
    expect(stored.history).toHaveLength(1);

    // 3. C sees nothing of it.
    const [cRead, cList] = c.calls;
    expect(cRead.isError).toBe(true);
    expect(cRead.text).toMatch(/another project/);
    expect(cList.text).not.toContain(art!);

    // 4. ~/.tars-private refused by the server, nothing stored for it.
    expect(a.calls[1].isError).toBe(true);
    expect(a.calls[1].text).toMatch(/tars-private/);
    expect(stored.all).toEqual([[art, 'Harbor report']]);

    // 5. One process for the three agents.
    const processes = serversOf(resources, 'mcp-artifacts');
    keep({ processes });
    if (process.platform !== 'win32') expect(processes).toHaveLength(1);
  } finally {
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
