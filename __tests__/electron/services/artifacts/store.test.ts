import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { openArtifactStore, ArtifactError, type ArtifactStore, type Publisher } from '../../../../electron/services/artifacts/store';

/**
 * The artifacts store (U2 of the artifacts plan, §4): artifacts.db (better-sqlite3), the contents by their hash under
 * blobs/, and the uploads in progress under uploads/, in a folder of userData no agent is handed. An agent publishes
 * by opening an upload, sending each file in parts of at most 2.5 MB, then committing a manifest (each file's path,
 * size and sha256) on a base version. Every change is a new version; versions are never rewritten.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. A commit is taken while a file of its manifest was never received, or only in part; or while a file received
 *    is not in the manifest.
 * 2. A file whose received bytes do not hash to what the manifest announced is taken.
 * 3. A part over 2.5 MB, a file past 10 MB, or a version past 25 MB or past 500 files is taken.
 * 4. Another agent's token works an upload it did not open (a part, a commit), or opens an update of an artifact it
 *    did not publish; the refusal must name the publisher.
 * 5. An expired upload (10 minutes after it was opened) takes a part or a commit, or its folder outlives the sweep.
 * 6. Two commits on the same base are both taken: the second must be refused, saying which version is the head now.
 * 7. A crash between writing a blob and committing its row leaves a version, or leaves the orphan blob for good: the
 *    next opening of the store sweeps every blob no version names, and every upload left on disk, and keeps the
 *    rest.
 * 8. Numbering has a gap, or reuses a number, after a refused commit.
 * 9. A blob altered on disk is served: reading it must be refused, never return the altered bytes.
 * 10. A part that does not start where the file's received bytes end (sent twice, skipped, out of order) is taken.
 * 11. A part or a manifest naming a path the logical path guard refuses (U1), or two paths equal by case, is taken.
 * 12. A version that takes an artifact past its 250 MB over all versions, or the store past 2 GB, is taken; the
 *     refusal must say how to make room.
 * 13. An artifact with an unknown kind, or an empty title, or a title over 200 characters, is created.
 * 14. A version that repeats a file costs a second copy of it (one blob per distinct content).
 * 15. A part whose data is not bytes is taken.
 * 16. What was committed does not survive closing and reopening the store, or an upload does.
 * 17. A version's entry file is not one of its files, or none is chosen when it is ambiguous (no index.html and
 *     several HTML files).
 * 18. Over-correction: a well-formed publish, a part-by-part file, an update by the publisher on the head, or a
 *     read of a version's file, is refused; the artifact does not record its publisher, project, chat and session,
 *     or says it is shared beyond the user.
 */

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const MB = 1024 * 1024;

const A: Publisher = { agentId: 'agent-a', name: 'Agent A', projectPath: '/projects/one', chatId: 'chat-1', sessionId: 'sess-a' };
const B: Publisher = { agentId: 'agent-b', name: 'Agent B', projectPath: '/projects/one' };

let root: string;
let clock: number;
let store: ArtifactStore;

function open(limits?: Parameters<typeof openArtifactStore>[1]['limits']) {
  return openArtifactStore(root, { now: () => clock, limits });
}

beforeEach(() => {
  root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artifacts-store-')), 'artifacts');
  clock = Date.parse('2026-12-08T12:00:00Z');
  store = open();
});

afterEach(() => {
  store.close();
  fs.rmSync(path.dirname(root), { recursive: true, force: true });
});

type Files = Record<string, string | Buffer>;
const manifest = (files: Files) => Object.entries(files).map(([p, d]) => ({ path: p, size: Buffer.byteLength(d), sha256: sha(d) }));

function send(agentId: string, uploadId: string, files: Files) {
  for (const [p, d] of Object.entries(files)) store.putPart(agentId, uploadId, { path: p, offset: 0, data: Buffer.from(d) });
}

function publish(who: Publisher, files: Files, extra: { entry?: string; message?: string } = {}) {
  const { artifactId, uploadId } = store.beginCreate(who, { kind: 'page', title: 'A page' });
  send(who.agentId, uploadId, files);
  return { artifactId, ...store.commit(who.agentId, uploadId, { baseVersion: 0, files: manifest(files), ...extra }) };
}

function update(agentId: string, artifactId: string, base: number, files: Files) {
  const { uploadId } = store.beginUpdate(agentId, artifactId);
  send(agentId, uploadId, files);
  return store.commit(agentId, uploadId, { baseVersion: base, files: manifest(files) });
}

function refusedWith(fn: () => unknown, code: ArtifactError['code'], message?: RegExp) {
  let thrown: unknown;
  try { fn(); } catch (error) { thrown = error; }
  expect(thrown, 'it should have been refused').toBeInstanceOf(ArtifactError);
  expect((thrown as ArtifactError).code).toBe(code);
  if (message) expect((thrown as ArtifactError).message).toMatch(message);
}

const blobFiles = () => fs.existsSync(path.join(root, 'blobs'))
  ? fs.readdirSync(path.join(root, 'blobs')).flatMap((d) => fs.readdirSync(path.join(root, 'blobs', d)).map((f) => path.join(root, 'blobs', d, f)))
  : [];

describe('publishing and reading', () => {
  it('18. publishes, part by part, and reads it back, with its publisher and only-you sharing', () => {
    const big = Buffer.alloc(Math.round(2.5 * MB) + 10, 7);
    const { artifactId, uploadId } = store.beginCreate(A, { kind: 'page', title: 'Report' });
    expect(artifactId).toMatch(/^art-[0-9a-f]{12}$/);
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('<h1>hi</h1>') });
    store.putPart(A.agentId, uploadId, { path: 'data.bin', offset: 0, data: big.subarray(0, Math.round(2.5 * MB)) });
    store.putPart(A.agentId, uploadId, { path: 'data.bin', offset: Math.round(2.5 * MB), data: big.subarray(Math.round(2.5 * MB)) });
    const done = store.commit(A.agentId, uploadId, { baseVersion: 0, files: [...manifest({ 'index.html': '<h1>hi</h1>' }), { path: 'data.bin', size: big.length, sha256: sha(big) }], message: 'first' });
    expect(done).toEqual({ artifactId, version: 1 });

    expect(store.get(artifactId)).toMatchObject({
      id: artifactId, kind: 'page', title: 'Report', publisherId: 'agent-a', publisherName: 'Agent A',
      projectPath: '/projects/one', chatId: 'chat-1', sessionId: 'sess-a', createdBy: 'publisher', sharing: 'only-you', head: 1,
    });
    expect(store.history(artifactId)).toEqual([expect.objectContaining({ version: 1, author: 'publisher', message: 'first', entry: 'index.html', files: 2, bytes: big.length + 11 })]);
    expect(store.versionFiles(artifactId, 1).map((f) => f.path).sort()).toEqual(['data.bin', 'index.html']);
    expect(store.readFile(artifactId, 1, 'index.html').toString()).toBe('<h1>hi</h1>');
    expect(store.readFile(artifactId, 1, 'data.bin').equals(big)).toBe(true);
  });

  it('18. lets the publisher update on the head, and keeps every version', () => {
    const { artifactId } = publish(A, { 'index.html': 'v1' });
    expect(update(A.agentId, artifactId, 1, { 'index.html': 'v2' })).toEqual({ artifactId, version: 2 });
    expect(store.readFile(artifactId, 1, 'index.html').toString()).toBe('v1');
    expect(store.readFile(artifactId, 2, 'index.html').toString()).toBe('v2');
    expect(store.get(artifactId)?.head).toBe(2);
  });
});

describe('what a commit refuses', () => {
  it('1. a file of the manifest never received, or only in part, and a received file not in the manifest', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('abc') });
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: [...manifest({ 'index.html': 'abc' }), ...manifest({ 'app.js': 'x' })] }), 'refused', /app\.js/);
    // Said as short, not only as a hash that differs (the mutation bench of 2026-12-08).
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: manifest({ 'index.html': 'abcdef' }) }), 'refused', /index\.html.*3 of its 6 bytes/);
    store.putPart(A.agentId, uploadId, { path: 'extra.css', offset: 0, data: Buffer.from('x') });
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: manifest({ 'index.html': 'abc' }) }), 'refused', /extra\.css/);
  });

  it('2. bytes that do not hash to what was announced', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('abc') });
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: [{ path: 'index.html', size: 3, sha256: sha('abd') }] }), 'refused', /index\.html/);
  });

  it('3. a part over 2.5 MB, a file past 10 MB, a version past 25 MB or 500 files', () => {
    const part = Math.round(2.5 * MB);
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'big.bin', offset: 0, data: Buffer.alloc(part + 1) }), 'too-large');
    for (let i = 0; i < 4; i++) store.putPart(A.agentId, uploadId, { path: 'big.bin', offset: i * part, data: Buffer.alloc(part) });
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'big.bin', offset: 4 * part, data: Buffer.alloc(1) }), 'too-large', /10 MB/);

    const second = store.beginCreate(A, { kind: 'page', title: 'y' }).uploadId;
    for (const name of ['a.bin', 'b.bin']) for (let i = 0; i < 4; i++) store.putPart(A.agentId, second, { path: name, offset: i * part, data: Buffer.alloc(part) });
    for (let i = 0; i < 2; i++) store.putPart(A.agentId, second, { path: 'c.bin', offset: i * part, data: Buffer.alloc(part) });
    refusedWith(() => store.putPart(A.agentId, second, { path: 'c.bin', offset: 2 * part, data: Buffer.alloc(1) }), 'too-large', /25 MB/);

    const third = store.beginCreate(A, { kind: 'page', title: 'z' }).uploadId;
    for (let i = 0; i < 500; i++) store.putPart(A.agentId, third, { path: `f${i}.txt`, offset: 0, data: Buffer.from('x') });
    refusedWith(() => store.putPart(A.agentId, third, { path: 'f500.txt', offset: 0, data: Buffer.from('x') }), 'too-large', /500/);
  });

  it('4. another agent on an upload it did not open, or updating an artifact it did not publish, naming the publisher', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    refusedWith(() => store.putPart(B.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('x') }), 'forbidden');
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('x') });
    refusedWith(() => store.commit(B.agentId, uploadId, { baseVersion: 0, files: manifest({ 'index.html': 'x' }) }), 'forbidden');
    const { artifactId } = store.commit(A.agentId, uploadId, { baseVersion: 0, files: manifest({ 'index.html': 'x' }) });
    refusedWith(() => store.beginUpdate(B.agentId, artifactId), 'forbidden', /Agent A/);
    expect(store.history(artifactId)).toHaveLength(1);
  });

  it('5. an expired upload, and its folder goes with the sweep', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('x') });
    expect(fs.existsSync(path.join(root, 'uploads', uploadId))).toBe(true);
    clock += 10 * 60_000 + 1;
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 1, data: Buffer.from('y') }), 'expired');
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: manifest({ 'index.html': 'x' }) }), 'expired');
    store.sweep();
    expect(fs.existsSync(path.join(root, 'uploads', uploadId))).toBe(false);
  });

  it('6, 8. the second of two commits on one base, naming the head, with no gap and no reuse after it', () => {
    const { artifactId } = publish(A, { 'index.html': 'v1' });
    const first = store.beginUpdate(A.agentId, artifactId).uploadId;
    const second = store.beginUpdate(A.agentId, artifactId).uploadId;
    send(A.agentId, first, { 'index.html': 'v2' });
    send(A.agentId, second, { 'index.html': 'v2 bis' });
    expect(store.commit(A.agentId, first, { baseVersion: 1, files: manifest({ 'index.html': 'v2' }) }).version).toBe(2);
    refusedWith(() => store.commit(A.agentId, second, { baseVersion: 1, files: manifest({ 'index.html': 'v2 bis' }) }), 'conflict', /version 2/);
    const badHash = store.beginUpdate(A.agentId, artifactId).uploadId;
    send(A.agentId, badHash, { 'index.html': 'v3' });
    refusedWith(() => store.commit(A.agentId, badHash, { baseVersion: 2, files: [{ path: 'index.html', size: 2, sha256: sha('zz') }] }), 'refused');
    expect(update(A.agentId, artifactId, 2, { 'index.html': 'v3' }).version).toBe(3);
    expect(store.history(artifactId).map((v) => v.version)).toEqual([1, 2, 3]);
  });

  it('10. a part that does not start where the received bytes end', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'a.txt', offset: 3, data: Buffer.from('x') }), 'refused');
    store.putPart(A.agentId, uploadId, { path: 'a.txt', offset: 0, data: Buffer.from('abc') });
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'a.txt', offset: 0, data: Buffer.from('abc') }), 'refused');
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'a.txt', offset: 5, data: Buffer.from('x') }), 'refused');
  });

  it('11. a path the guard refuses, in a part or a manifest, and two paths equal by case', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    for (const bad of ['../x.html', '/etc/passwd', 'CON.html', '~tars/a.html']) {
      refusedWith(() => store.putPart(A.agentId, uploadId, { path: bad, offset: 0, data: Buffer.from('x') }), 'refused');
    }
    store.putPart(A.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('x') });
    refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'Index.html', offset: 0, data: Buffer.from('x') }), 'refused');
    refusedWith(() => store.commit(A.agentId, uploadId, { baseVersion: 0, files: [{ path: '../index.html', size: 1, sha256: sha('x') }] }), 'refused');
  });

  it('12. past the artifact\'s limit over all versions, or the store\'s, saying how to make room', () => {
    store.close();
    store = open({ artifactBytes: 10, storeBytes: 25 });
    const { artifactId } = publish(A, { 'index.html': '123456' });
    refusedWith(() => update(A.agentId, artifactId, 1, { 'index.html': 'abcdef' }), 'too-large', /delete/i);
    publish(A, { 'index.html': 'abcdefghij' });
    refusedWith(() => publish(B, { 'index.html': 'klmnopqrst' }), 'too-large', /delete/i);
  });

  it('13. an unknown kind, an empty title, a title over 200 characters', () => {
    refusedWith(() => store.beginCreate(A, { kind: 'movie' as never, title: 'x' }), 'refused');
    refusedWith(() => store.beginCreate(A, { kind: 'page', title: '  ' }), 'refused');
    refusedWith(() => store.beginCreate(A, { kind: 'page', title: 'x'.repeat(201) }), 'refused');
    expect(() => store.beginCreate(A, { kind: 'page', title: 'x'.repeat(200) })).not.toThrow();
  });

  it('15. a part whose data is not bytes', () => {
    const { uploadId } = store.beginCreate(A, { kind: 'page', title: 'x' });
    for (const data of ['text', 42, null, { length: 1 }]) {
      refusedWith(() => store.putPart(A.agentId, uploadId, { path: 'a.txt', offset: 0, data: data as never }), 'refused');
    }
  });

  it('17. an entry that is not one of the files, or none when it is ambiguous', () => {
    const one = store.beginCreate(A, { kind: 'page', title: 'x' }).uploadId;
    send(A.agentId, one, { 'a.html': 'a', 'b.html': 'b' });
    refusedWith(() => store.commit(A.agentId, one, { baseVersion: 0, files: manifest({ 'a.html': 'a', 'b.html': 'b' }) }), 'refused', /entry/);
    refusedWith(() => store.commit(A.agentId, one, { baseVersion: 0, files: manifest({ 'a.html': 'a', 'b.html': 'b' }), entry: 'c.html' }), 'refused', /entry/);
    expect(store.commit(A.agentId, one, { baseVersion: 0, files: manifest({ 'a.html': 'a', 'b.html': 'b' }), entry: 'b.html' }).version).toBe(1);
    const { artifactId } = publish(A, { 'index.html': 'i', 'other.html': 'o' });
    expect(store.history(artifactId)[0].entry).toBe('index.html');
    const single = publish(A, { 'report.html': 'r', 'app.js': 'j' });
    expect(store.history(single.artifactId)[0].entry).toBe('report.html');
  });
});

describe('the blobs', () => {
  it('9. refuses a blob altered on disk, and never returns its bytes', () => {
    const { artifactId } = publish(A, { 'index.html': 'original' });
    const file = path.join(root, 'blobs', sha('original').slice(0, 2), sha('original'));
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, 'tampered');
    refusedWith(() => store.readFile(artifactId, 1, 'index.html'), 'corrupt');
  });

  it('14. keeps one blob per distinct content', () => {
    const { artifactId } = publish(A, { 'index.html': 'same', 'app.js': 'js' });
    update(A.agentId, artifactId, 1, { 'index.html': 'same', 'app.js': 'js', 'more.css': 'css' });
    publish(B, { 'index.html': 'same' });
    expect(blobFiles()).toHaveLength(3);
  });

  it('7, 16. a crash\'s orphan blob and leftover upload are swept at the next opening; what was committed survives', () => {
    const { artifactId } = publish(A, { 'index.html': 'kept' });
    const { uploadId } = store.beginCreate(B, { kind: 'page', title: 'never committed' });
    store.putPart(B.agentId, uploadId, { path: 'index.html', offset: 0, data: Buffer.from('half') });
    const orphan = path.join(root, 'blobs', sha('orphan').slice(0, 2), sha('orphan'));
    fs.mkdirSync(path.dirname(orphan), { recursive: true });
    fs.writeFileSync(orphan, 'orphan');
    store.close();

    store = open();
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(path.join(root, 'uploads', uploadId))).toBe(false);
    expect(store.get(artifactId)).toMatchObject({ head: 1, publisherId: 'agent-a' });
    expect(store.readFile(artifactId, 1, 'index.html').toString()).toBe('kept');
    refusedWith(() => store.putPart(B.agentId, uploadId, { path: 'index.html', offset: 4, data: Buffer.from('x') }), 'not-found');
    expect(store.list({}).map((a) => a.id)).toEqual([artifactId]);
  });
});
