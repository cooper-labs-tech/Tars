import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * The artifacts routes (A1 of the artifacts plan, §2.4 and §3, U3): what mcp-artifacts calls, over the store
 * (services/artifacts/store.ts). Every route is authenticated at the door (api-server.ts); who the caller is comes
 * from the token, never a header or the body.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. (U3.2) A call with no agent behind it (the shared token) reaches a route: anything is read or written.
 * 2. (U3.10, S7) A delegated run's token (callerTerminal false) reaches a route: an artifact belongs to a permanent
 *    agent, which comments can reach later.
 * 3. (U3.3) A Hermes gateway's secret reaches a route (the door names no caller with it here; the route must refuse
 *    a call flagged hermes with no agent).
 * 4. (U3.1) Another agent's token opens an update, sends a part or commits on an artifact it did not publish, or on
 *    an upload it did not open: the refusal must name the publisher, and the history must stay as it was.
 * 5. (U3.4) An agent of another project reads an artifact (its metadata, its history, a file), or finds it in a list.
 * 6. (U3.5) A token whose agent was removed from the fleet still publishes.
 * 7. (U3.7) A route sets `sharing`: a create carrying it must be refused, and every read says only-you.
 * 8. Tars's own pass (the super chat) writes; it reads only.
 * 9. A kind other than page is created in A1.
 * 10. A part whose data is not base64, or the store's refusals, come back with a status that hides what happened
 *     (each store code has its own: refused 400, forbidden 403, not-found 404, conflict 409, expired 410,
 *     too-large 413, corrupt 500).
 * 11. The publisher is taken from the body (publisherId, projectPath, name), not from the token's agent and the
 *     fleet: its name, its project, the chat it runs (chatRunBy), its session.
 * 12. A list leaks another project's artifact, in any scope; `chat` lists another chat's; `mine` lists a teammate's.
 * 13. A file's bytes are sent when its blob was altered on disk; a binary file is sent as text.
 * 14. The store not open answers anything but 503 with the reason.
 * 16. (step 4, 2026-12-08) A commit does not tell the window (artifacts:changed: the id, the version, `published` for
 *     version 1, `version` after), or a refused one does.
 * 15. Over-correction: the publisher's whole flow (create, parts, commit, update, read, history, a file) is refused,
 *     or a teammate of the same project cannot read.
 * (U3.6, an X-Tars-Caller-Id that differs from the token, is refused at the door: api-server.ts resolveCaller,
 * tested in its own file.)
 */

const fleet = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const chats = vi.hoisted(() => new Map<string, { id: string }>());
const storeRef = vi.hoisted(() => ({ current: null as unknown }));
const changes = vi.hoisted(() => [] as unknown[]);

vi.mock('../../../../electron/core/agent-manager', () => ({ agents: fleet }));
vi.mock('../../../../electron/services/chat-runners', () => ({ chatRunBy: (agent: { id: string }) => chats.get(agent.id) }));
vi.mock('../../../../electron/services/artifacts', () => ({ artifactStore: () => storeRef.current, artifactChanged: (change: unknown) => { changes.push(change); } }));

import { registerArtifactsRoutes } from '../../../../electron/services/api-routes/artifacts-routes';
import { openArtifactStore, type ArtifactStore } from '../../../../electron/services/artifacts/store';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

type Route = { method: string; pattern: string | RegExp; handler: (...a: unknown[]) => unknown };
function routes(): Route[] {
  const list: Route[] = [];
  const app = {
    routes: list,
    add(method: string, pattern: string | RegExp, handler: Route['handler']) { list.push({ method, pattern, handler }); },
    get(p: string | RegExp, h: Route['handler']) { this.add('GET', p, h); },
    post(p: string | RegExp, h: Route['handler']) { this.add('POST', p, h); },
    put(p: string | RegExp, h: Route['handler']) { this.add('PUT', p, h); },
    delete(p: string | RegExp, h: Route['handler']) { this.add('DELETE', p, h); },
  };
  registerArtifactsRoutes(app as never);
  return list;
}

type Who = { agent?: string; terminal?: boolean; internal?: boolean; hermes?: boolean };
type Answer = { status: number; body: Record<string, any> };

/** Calls the route the server would match, as the server calls it. */
async function call(method: string, pathAndQuery: string, who: Who, body: Record<string, unknown> = {}): Promise<Answer> {
  const url = new URL(`http://127.0.0.1${pathAndQuery}`);
  for (const route of routes()) {
    if (route.method !== method) continue;
    let params: Record<string, string> | null = null;
    if (typeof route.pattern === 'string') params = route.pattern === url.pathname ? {} : null;
    else { const m = url.pathname.match(route.pattern); params = m ? (m[1] ? { id: m[1] } : {}) : null; }
    if (!params) continue;
    let answer: Answer = { status: 0, body: {} };
    await route.handler({
      method, pathname: url.pathname, url, body, params,
      callerAgentId: who.agent, callerTerminal: who.terminal ?? !!who.agent, internal: who.internal ?? false, hermes: who.hermes ?? false,
    }, (data: Record<string, any>, status = 200) => { answer = { status, body: data }; }, {});
    return answer;
  }
  return { status: 404, body: { error: 'no route' } };
}

const A: Who = { agent: 'agent-a' };
const B: Who = { agent: 'agent-b' };
const C: Who = { agent: 'agent-c' };

let root: string;
let store: ArtifactStore;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifacts-routes-'));
  store = openArtifactStore(path.join(root, 'artifacts'));
  storeRef.current = store;
  fleet.clear();
  fleet.set('agent-a', { id: 'agent-a', name: 'Agent A', projectPath: '/projects/one', currentSessionId: 'sess-a' });
  fleet.set('agent-b', { id: 'agent-b', name: 'Agent B', projectPath: '/projects/one' });
  fleet.set('agent-c', { id: 'agent-c', name: 'Agent C', projectPath: '/projects/two' });
  chats.clear();
  chats.set('agent-a', { id: 'chat-1' });
  changes.length = 0;
});

afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A whole publish over the routes, as mcp-artifacts makes it. */
async function publish(who: Who, files: Record<string, string>, extra: Record<string, unknown> = {}) {
  const created = await call('POST', '/api/artifacts', who, { kind: 'page', title: 'A page', ...extra });
  if (created.status !== 200) return { created };
  const { artifactId, uploadId } = created.body;
  for (const [p, d] of Object.entries(files)) {
    const part = await call('POST', `/api/artifacts/uploads/${uploadId}/files`, who, { path: p, offset: 0, data: b64(d) });
    expect(part.status, JSON.stringify(part.body)).toBe(200);
  }
  const commit = await call('POST', `/api/artifacts/uploads/${uploadId}/commit`, who, {
    baseVersion: 0, files: Object.entries(files).map(([p, d]) => ({ path: p, size: Buffer.byteLength(d), sha256: sha(d) })),
  });
  return { created, artifactId: artifactId as string, uploadId: uploadId as string, commit };
}

const EVERY_ROUTE = (id: string, upload: string): Array<[string, string, Record<string, unknown>]> => [
  ['POST', '/api/artifacts', { kind: 'page', title: 'x' }],
  ['POST', `/api/artifacts/${id}/uploads`, {}],
  ['POST', `/api/artifacts/uploads/${upload}/files`, { path: 'a.html', offset: 0, data: b64('x') }],
  ['POST', `/api/artifacts/uploads/${upload}/commit`, { baseVersion: 0, files: [] }],
  ['GET', '/api/artifacts?scope=project', {}],
  ['GET', `/api/artifacts/${id}`, {}],
  ['GET', `/api/artifacts/${id}/history`, {}],
  ['GET', `/api/artifacts/${id}/file?version=1&path=index.html`, {}],
];

describe('who may call', () => {
  it('1, 2, 3, 6. refuses no agent, a delegated run, Hermes and a removed agent on every route', async () => {
    const { artifactId, uploadId } = await publish(A, { 'index.html': 'hi' });
    fleet.delete('agent-b');
    for (const who of [{}, { agent: 'agent-a', terminal: false }, { hermes: true }, B] as Who[]) {
      for (const [method, url, body] of EVERY_ROUTE(artifactId, uploadId)) {
        const answer = await call(method, url, who, body);
        expect(answer.status, `${JSON.stringify(who)} ${method} ${url}`).toBe(403);
      }
    }
    expect(store.list({})).toHaveLength(1);
    expect(store.history(artifactId)).toHaveLength(1);
  });

  it('8. lets Tars\'s own pass read, never write', async () => {
    const { artifactId, uploadId } = await publish(A, { 'index.html': 'hi' });
    const internal: Who = { internal: true };
    expect((await call('GET', `/api/artifacts/${artifactId}`, internal)).status).toBe(200);
    expect((await call('GET', `/api/artifacts/${artifactId}/history`, internal)).status).toBe(200);
    for (const [method, url, body] of EVERY_ROUTE(artifactId, uploadId).filter(([m]) => m === 'POST')) {
      expect((await call(method, url, internal, body)).status, url).toBe(403);
    }
  });

  it('4. refuses another agent\'s token on every write, naming the publisher', async () => {
    const { artifactId } = await publish(A, { 'index.html': 'v1' });
    const opened = await call('POST', `/api/artifacts/${artifactId}/uploads`, B);
    expect(opened.status).toBe(403);
    expect(opened.body.error).toMatch(/Agent A/);
    const own = await call('POST', `/api/artifacts/${artifactId}/uploads`, A);
    expect(own.status).toBe(200);
    expect((await call('POST', `/api/artifacts/uploads/${own.body.uploadId}/files`, B, { path: 'index.html', offset: 0, data: b64('v2') })).status).toBe(403);
    await call('POST', `/api/artifacts/uploads/${own.body.uploadId}/files`, A, { path: 'index.html', offset: 0, data: b64('v2') });
    expect((await call('POST', `/api/artifacts/uploads/${own.body.uploadId}/commit`, B, { baseVersion: 1, files: [{ path: 'index.html', size: 2, sha256: sha('v2') }] })).status).toBe(403);
    expect(store.history(artifactId)).toHaveLength(1);
  });

  it('5, 12. refuses another project\'s reads, and lists nothing of it in any scope', async () => {
    const { artifactId } = await publish(A, { 'index.html': 'one' });
    const theirs = await publish(C, { 'index.html': 'two' });
    for (const url of [`/api/artifacts/${artifactId}`, `/api/artifacts/${artifactId}/history`, `/api/artifacts/${artifactId}/file?version=1&path=index.html`]) {
      expect((await call('GET', url, C)).status, url).toBe(403);
    }
    for (const scope of ['mine', 'project', 'chat']) {
      const ids = (await call('GET', `/api/artifacts?scope=${scope}`, C)).body.artifacts.map((a: { id: string }) => a.id);
      expect(ids, scope).not.toContain(artifactId);
    }
    expect((await call('GET', '/api/artifacts?scope=project', C)).body.artifacts.map((a: { id: string }) => a.id)).toEqual([theirs.artifactId]);
  });
});

describe('what the routes take and give', () => {
  it('7. refuses a create that sets sharing, and says only-you on every read', async () => {
    const refused = await call('POST', '/api/artifacts', A, { kind: 'page', title: 'x', sharing: 'public' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/sharing/);
    const { artifactId } = await publish(A, { 'index.html': 'hi' });
    expect((await call('GET', `/api/artifacts/${artifactId}`, A)).body.artifact.sharing).toBe('only-you');
    expect((await call('GET', '/api/artifacts?scope=mine', A)).body.artifacts[0].sharing).toBe('only-you');
  });

  it('9. refuses a kind other than page', async () => {
    for (const kind of ['doc', 'sheet', 'movie', undefined]) {
      expect((await call('POST', '/api/artifacts', A, { kind, title: 'x' })).status, String(kind)).toBe(400);
    }
  });

  it('10. refuses data that is not base64, and gives each store refusal its own status', async () => {
    const created = await call('POST', '/api/artifacts', A, { kind: 'page', title: 'x' });
    const upload = created.body.uploadId;
    for (const data of ['not base64!', 42, null]) {
      expect((await call('POST', `/api/artifacts/uploads/${upload}/files`, A, { path: 'a.html', offset: 0, data })).status, String(data)).toBe(400);
    }
    expect((await call('POST', `/api/artifacts/uploads/${upload}/files`, A, { path: '../a.html', offset: 0, data: b64('x') })).status).toBe(400);
    expect((await call('POST', `/api/artifacts/uploads/${upload}/files`, A, { path: 'a.bin', offset: 0, data: b64(Buffer.alloc(Math.round(2.5 * 1024 * 1024) + 1)) })).status).toBe(413);
    expect((await call('POST', '/api/artifacts/uploads/up-0000000000000000/files', A, { path: 'a.html', offset: 0, data: b64('x') })).status).toBe(404);
    const { artifactId } = await publish(A, { 'index.html': 'v1' });
    const first = (await call('POST', `/api/artifacts/${artifactId}/uploads`, A)).body.uploadId;
    const second = (await call('POST', `/api/artifacts/${artifactId}/uploads`, A)).body.uploadId;
    for (const u of [first, second]) await call('POST', `/api/artifacts/uploads/${u}/files`, A, { path: 'index.html', offset: 0, data: b64('v2') });
    const manifest = { baseVersion: 1, files: [{ path: 'index.html', size: 2, sha256: sha('v2') }] };
    expect((await call('POST', `/api/artifacts/uploads/${first}/commit`, A, manifest)).status).toBe(200);
    const conflict = await call('POST', `/api/artifacts/uploads/${second}/commit`, A, manifest);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toMatch(/version 2/);
  });

  it('11. records the token\'s agent as publisher, with its project, chat and session, whatever the body says', async () => {
    const { artifactId } = await publish(A, { 'index.html': 'hi' }, { publisherId: 'agent-c', projectPath: '/projects/two', name: 'Someone' });
    expect((await call('GET', `/api/artifacts/${artifactId}`, A)).body.artifact).toMatchObject({
      publisherId: 'agent-a', publisherName: 'Agent A', projectPath: '/projects/one', chatId: 'chat-1', sessionId: 'sess-a', head: 1,
    });
  });

  it('12. lists mine, the project\'s and the chat\'s', async () => {
    const mine = await publish(A, { 'index.html': 'a' });
    const teammate = await publish(B, { 'index.html': 'b' });
    const ids = async (who: Who, scope: string) => (await call('GET', `/api/artifacts?scope=${scope}`, who)).body.artifacts.map((a: { id: string }) => a.id).sort();
    expect(await ids(A, 'mine')).toEqual([mine.artifactId]);
    expect(await ids(A, 'project')).toEqual([mine.artifactId, teammate.artifactId].sort());
    expect(await ids(A, 'chat')).toEqual([mine.artifactId]);
    expect(await ids(B, 'chat')).toEqual([]);
    expect((await call('GET', '/api/artifacts?scope=everything', A)).status).toBe(400);
  });

  it('13. reads a text file as text, a binary one as binary, and refuses a blob altered on disk', async () => {
    const created = await call('POST', '/api/artifacts', A, { kind: 'page', title: 'x' });
    const upload = created.body.uploadId;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x00]);
    await call('POST', `/api/artifacts/uploads/${upload}/files`, A, { path: 'index.html', offset: 0, data: b64('<p>été</p>') });
    await call('POST', `/api/artifacts/uploads/${upload}/files`, A, { path: 'img.png', offset: 0, data: b64(png) });
    await call('POST', `/api/artifacts/uploads/${upload}/commit`, A, { baseVersion: 0, files: [
      { path: 'index.html', size: Buffer.byteLength('<p>été</p>'), sha256: sha('<p>été</p>') },
      { path: 'img.png', size: png.length, sha256: sha(png) },
    ] });
    const id = created.body.artifactId;
    const text = await call('GET', `/api/artifacts/${id}/file?version=1&path=index.html`, B);
    expect(text.body).toMatchObject({ path: 'index.html', mime: 'text/html', text: '<p>été</p>' });
    const binary = await call('GET', `/api/artifacts/${id}/file?version=1&path=img.png`, A);
    expect(binary.body).toMatchObject({ path: 'img.png', mime: 'image/png', binary: true, size: png.length });
    expect(binary.body.text).toBeUndefined();
    fs.writeFileSync(path.join(root, 'artifacts', 'blobs', sha('<p>été</p>').slice(0, 2), sha('<p>été</p>')), '<p>forged</p>');
    const altered = await call('GET', `/api/artifacts/${id}/file?version=1&path=index.html`, A);
    expect(altered.status).toBe(500);
    expect(JSON.stringify(altered.body)).not.toContain('forged');
  });

  it('14. answers 503 with the reason while the store is not open', async () => {
    storeRef.current = null;
    const answer = await call('POST', '/api/artifacts', A, { kind: 'page', title: 'x' });
    expect(answer.status).toBe(503);
    expect(answer.body.error).toMatch(/store/);
  });

  it('15. lets the publisher do the whole flow, and a teammate read it', async () => {
    const { artifactId, commit } = await publish(A, { 'index.html': 'v1', 'app.js': 'js' });
    expect(commit.body).toMatchObject({ success: true, artifactId, version: 1 });
    const opened = await call('POST', `/api/artifacts/${artifactId}/uploads`, A);
    expect(opened.body).toMatchObject({ head: 1 });
    await call('POST', `/api/artifacts/uploads/${opened.body.uploadId}/files`, A, { path: 'index.html', offset: 0, data: b64('v2') });
    const second = await call('POST', `/api/artifacts/uploads/${opened.body.uploadId}/commit`, A, { baseVersion: 1, files: [{ path: 'index.html', size: 2, sha256: sha('v2') }], message: 'smaller' });
    expect(second.body).toMatchObject({ version: 2 });
    const read = await call('GET', `/api/artifacts/${artifactId}?version=1`, B);
    expect(read.status).toBe(200);
    expect(read.body.files.map((f: { path: string }) => f.path)).toEqual(['app.js', 'index.html']);
    expect(read.body.version).toMatchObject({ version: 1, entry: 'index.html' });
    expect(read.body.artifact.head).toBe(2);
    const history = await call('GET', `/api/artifacts/${artifactId}/history`, B);
    expect(history.body.versions.map((v: { version: number; message: string | null }) => [v.version, v.message])).toEqual([[1, null], [2, 'smaller']]);
    expect((await call('GET', `/api/artifacts/${artifactId}/file?version=2&path=index.html`, B)).body.text).toBe('v2');
  });
});

describe('the window is told', () => {
  it('16. of each commit, and of no refused one', async () => {
    const { artifactId } = await publish(A, { 'index.html': 'v1' });
    expect(changes).toEqual([{ id: artifactId, version: 1, what: 'published' }]);
    const opened = (await call('POST', `/api/artifacts/${artifactId}/uploads`, A)).body.uploadId;
    await call('POST', `/api/artifacts/uploads/${opened}/files`, A, { path: 'index.html', offset: 0, data: b64('v2') });
    await call('POST', `/api/artifacts/uploads/${opened}/commit`, A, { baseVersion: 1, files: [{ path: 'index.html', size: 2, sha256: sha('zz') }] });
    expect(changes).toHaveLength(1);
    await call('POST', `/api/artifacts/uploads/${opened}/commit`, A, { baseVersion: 1, files: [{ path: 'index.html', size: 2, sha256: sha('v2') }] });
    expect(changes).toEqual([{ id: artifactId, version: 1, what: 'published' }, { id: artifactId, version: 2, what: 'version' }]);
  });
});
