import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * The window's artifacts channels (A1 of the artifacts plan, §9.2): artifacts:list, get, show, setBounds, hide and
 * zoom, through the guarded ipcMain (core/ipc.ts answers the main window and the tray panel only; tested there).
 * The window reads every artifact, across projects: that is the gallery. It shows a page in the view (§5.2), whose
 * rectangle it reports.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A channel throws instead of answering { success: false, error } with a sentence the window can show.
 * 2. list: a filter (project, publisher, kind, a title query in any case) is ignored; deleted artifacts are listed;
 *    the order is not newest first by update, or, with sort 'opened', by the user's last opening (never opened
 *    last); a page holds more than its limit (at most 100), or two pages overlap or leave a gap; a bad limit or
 *    sort is taken.
 * 3. get: an unknown id, or a version that does not exist, is answered as something; the head is not the default;
 *    `open: true` does not set lastOpened, or a get without it does.
 * 4. show: an unknown artifact, a version that does not exist, or bounds that are not whole non-negative numbers
 *    reach the view; the view is not given the version's entry under the artifact's own origin.
 * 5. setBounds takes bounds that are not whole non-negative numbers.
 * 6. zoom takes a factor that is not a number between 0.25 and 5.
 * 7. hide does not answer the view's last capture (a data URL), or null when there is none.
 * 8. With the store not open, a channel answers anything but the reason.
 */

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const storeRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => { handlers.set(channel, fn); } } }));
vi.mock('../../../electron/services/artifacts', () => ({ artifactStore: () => storeRef.current }));

import { registerArtifactsHandlers } from '../../../electron/handlers/artifacts-handlers';
import { openArtifactStore, type ArtifactStore } from '../../../electron/services/artifacts/store';

const sha = (b: string) => createHash('sha256').update(b).digest('hex');
let root: string;
let store: ArtifactStore;
let clock: number;
const view = { show: vi.fn(async () => undefined), setBounds: vi.fn(), hide: vi.fn(async () => 'data:image/png;base64,AAAA' as string | null), zoom: vi.fn() };

const call = (channel: string, arg?: unknown) => Promise.resolve(handlers.get(channel)!({}, arg)) as Promise<Record<string, any>>;

function publish(agentId: string, projectPath: string, title: string, files: Record<string, string> = { 'index.html': title }) {
  const { artifactId, uploadId } = store.beginCreate({ agentId, name: agentId.toUpperCase(), projectPath }, { kind: 'page', title });
  for (const [p, d] of Object.entries(files)) store.putPart(agentId, uploadId, { path: p, offset: 0, data: Buffer.from(d) });
  store.commit(agentId, uploadId, { baseVersion: 0, files: Object.entries(files).map(([p, d]) => ({ path: p, size: Buffer.byteLength(d), sha256: sha(d) })) });
  clock += 1000;
  return artifactId;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifacts-ipc-'));
  clock = Date.parse('2026-12-08T12:00:00Z');
  store = openArtifactStore(path.join(root, 'artifacts'), { now: () => clock });
  storeRef.current = store;
  handlers.clear();
  for (const fn of Object.values(view)) fn.mockClear();
  registerArtifactsHandlers({ view });
});

afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('artifacts:list', () => {
  it('2. filters, orders newest first, pages without overlap or gap, and refuses a bad limit or sort', async () => {
    const one = publish('a', '/p/one', 'Harbor report');
    const two = publish('b', '/p/one', 'Budget');
    const three = publish('c', '/p/two', 'harbor map');
    expect((await call('artifacts:list', {})).items.map((i: { id: string }) => i.id)).toEqual([three, two, one]);
    expect((await call('artifacts:list', { projectPath: '/p/one' })).items.map((i: { id: string }) => i.id)).toEqual([two, one]);
    expect((await call('artifacts:list', { agentId: 'c' })).items.map((i: { id: string }) => i.id)).toEqual([three]);
    expect((await call('artifacts:list', { query: 'HARBOR' })).items.map((i: { id: string }) => i.id)).toEqual([three, one]);
    expect((await call('artifacts:list', { kind: 'doc' })).items).toEqual([]);
    const first = await call('artifacts:list', { limit: 2 });
    const rest = await call('artifacts:list', { limit: 2, cursor: first.next });
    expect([...first.items, ...rest.items].map((i: { id: string }) => i.id)).toEqual([three, two, one]);
    expect(rest.next).toBeNull();
    for (const bad of [{ limit: 0 }, { limit: 101 }, { limit: 2.5 }, { sort: 'title' }, { cursor: 'nonsense' }]) {
      expect((await call('artifacts:list', bad)).success, JSON.stringify(bad)).toBe(false);
    }
    expect((await call('artifacts:list', {})).items[0]).toMatchObject({ id: three, kind: 'page', title: 'harbor map', publisherId: 'c', publisherName: 'C', projectPath: '/p/two', sharing: 'only-you', head: 1 });
  });

  it('2, 3. orders by the user\'s last opening with sort opened, never opened last, and only get with open sets it', async () => {
    const one = publish('a', '/p', 'one');
    const two = publish('a', '/p', 'two');
    const three = publish('a', '/p', 'three');
    await call('artifacts:get', { id: one });
    expect(store.get(one)?.lastOpened).toBeNull();
    await call('artifacts:get', { id: one, open: true });
    clock += 1000;
    await call('artifacts:get', { id: two, open: true });
    expect((await call('artifacts:list', { sort: 'opened' })).items.map((i: { id: string }) => i.id)).toEqual([two, one, three]);
  });
});

describe('artifacts:get', () => {
  it('3. answers the head by default, a version asked, and refuses what does not exist', async () => {
    const id = publish('a', '/p', 'x', { 'index.html': 'i', 'app.js': 'j' });
    const got = await call('artifacts:get', { id });
    expect(got).toMatchObject({ success: true, artifact: { id, head: 1 }, version: { version: 1, entry: 'index.html' } });
    expect(got.versions.map((v: { version: number }) => v.version)).toEqual([1]);
    expect(got.files.map((f: { path: string }) => f.path)).toEqual(['app.js', 'index.html']);
    for (const bad of [{ id: 'art-000000000000' }, { id, version: 2 }, { id: 42 }, null]) {
      const r = await call('artifacts:get', bad);
      expect(r.success, JSON.stringify(bad)).toBe(false);
      expect(r.error).toEqual(expect.any(String));
    }
  });
});

describe('the view', () => {
  const bounds = { x: 10, y: 20, width: 800, height: 600 };

  it('4. shows a version\'s entry under the artifact\'s own origin, and nothing for what does not exist or bad bounds', async () => {
    const id = publish('a', '/p', 'x', { 'report.html': 'r', 'app.js': 'j' });
    expect(await call('artifacts:show', { id, version: 1, bounds })).toMatchObject({ success: true });
    expect(view.show).toHaveBeenCalledWith(`tars-artifact://${id}/v1/report.html`, id, bounds);
    view.show.mockClear();
    for (const bad of [
      { id: 'art-000000000000', version: 1, bounds }, { id, version: 2, bounds }, { id, version: 1 },
      { id, version: 1, bounds: { ...bounds, width: -1 } }, { id, version: 1, bounds: { ...bounds, x: 1.5 } }, { id, version: 1, bounds: { ...bounds, height: Number.NaN } },
    ]) {
      const r = await call('artifacts:show', bad);
      expect(r.success, JSON.stringify(bad)).toBe(false);
    }
    expect(view.show).not.toHaveBeenCalled();
  });

  it('5, 6. moves and zooms only with sound values', async () => {
    expect(await call('artifacts:setBounds', bounds)).toMatchObject({ success: true });
    expect(view.setBounds).toHaveBeenCalledWith(bounds);
    for (const bad of [null, { x: 0, y: 0, width: '800', height: 600 }, { ...bounds, y: -5 }, { ...bounds, width: Infinity }]) {
      expect((await call('artifacts:setBounds', bad)).success, JSON.stringify(bad)).toBe(false);
    }
    expect(await call('artifacts:zoom', { factor: 1.5 })).toMatchObject({ success: true });
    expect(view.zoom).toHaveBeenCalledWith(1.5);
    for (const bad of [{ factor: 0.1 }, { factor: 6 }, { factor: Number.NaN }, { factor: '2' }, null]) {
      expect((await call('artifacts:zoom', bad)).success, JSON.stringify(bad)).toBe(false);
    }
    expect(view.setBounds).toHaveBeenCalledTimes(1);
    expect(view.zoom).toHaveBeenCalledTimes(1);
  });

  it('7. hide answers the last capture, or null', async () => {
    expect(await call('artifacts:hide')).toEqual({ success: true, capture: 'data:image/png;base64,AAAA' });
    view.hide.mockResolvedValueOnce(null);
    expect(await call('artifacts:hide')).toEqual({ success: true, capture: null });
  });
});

describe('without a store', () => {
  it('1, 8. answers the reason, never throws', async () => {
    storeRef.current = null;
    for (const [channel, arg] of [['artifacts:list', {}], ['artifacts:get', { id: 'art-000000000000' }], ['artifacts:show', { id: 'art-000000000000', version: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }]] as const) {
      const r = await call(channel, arg);
      expect(r, channel).toMatchObject({ success: false, error: expect.stringMatching(/store/) });
    }
  });
});
