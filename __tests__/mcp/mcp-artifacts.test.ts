import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { gatherFiles } from '../../mcp-artifacts/src/files';
import { publishArtifact, updateArtifact, type ArtifactsApi } from '../../mcp-artifacts/src/publish';

/**
 * mcp-artifacts, the seventh server (A1 of the artifacts plan, §2.1 to §2.3): what it reads of what the agent names
 * (files.ts), and how it sends a version to Tars (publish.ts), so a folder goes without base64 in the model's
 * context.
 *
 * How it fails, written before the code (2026-12-08):
 * 1. Neither `path` nor `content` is given, or both, and something is sent anyway.
 * 2. A relative path is read: the server may be shared by every agent (mcp-shared), and a relative path would be
 *    read against its folder, not the agent's.
 * 3. A path that does not exist is not named in the refusal.
 * 4. A file is not sent under its own name.
 * 5. A folder is not sent whole, by relative POSIX paths, in a stable order; or its dot entries (.git, .DS_Store)
 *    are sent.
 * 6. A symbolic link, as the path or inside the folder, is followed: it can lead anywhere on the disk.
 * 7. ~/.tars-private, a folder inside it, or a folder holding it (the home folder) is read: what agents are never
 *    handed would land in an artifact every agent of the project reads.
 * 8. A folder past 500 files or 25 MB is read and sent part by part before Tars refuses it: the refusal must come
 *    first, naming the count or the size.
 * 9. `content` is not sent as one file, index.html unless named.
 * 10. A file over 2.5 MB is not sent in parts of at most 2.5 MB, at increasing offsets, reassembling to it.
 * 11. An empty file is never sent, so the commit refuses it as missing.
 * 12. The manifest's sizes or hashes are not those of the bytes sent.
 * 13. Tars refusing a part still leads to a commit; or the error does not carry Tars's own words.
 * 14. An update is not committed on the base version the agent gave.
 */

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const MB = 1024 * 1024;

let root: string;
let home: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-artifacts-')));
  home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.tars-private', 'accounts'), { recursive: true });
  fs.mkdirSync(path.join(home, 'site', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(home, 'site', '.git'), { recursive: true });
  fs.writeFileSync(path.join(home, 'site', 'index.html'), '<h1>hi</h1>');
  fs.writeFileSync(path.join(home, 'site', 'assets', 'app.js'), 'js');
  fs.writeFileSync(path.join(home, 'site', '.DS_Store'), 'x');
  fs.writeFileSync(path.join(home, 'site', '.git', 'HEAD'), 'ref');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const gather = (input: Parameters<typeof gatherFiles>[0]) => gatherFiles(input, { home });
const names = (files: ReturnType<typeof gatherFiles>) => files.map((f) => f.path);

describe('what the server reads', () => {
  it('1. refuses neither path nor content, and both', () => {
    expect(() => gather({})).toThrow(/path|content/);
    expect(() => gather({ path: path.join(home, 'site'), content: 'x' })).toThrow(/path|content/);
  });

  it('2. refuses a relative path, saying it must be absolute', () => {
    expect(() => gather({ path: 'site/index.html' })).toThrow(/absolute/);
  });

  it('3. names a path that does not exist', () => {
    expect(() => gather({ path: path.join(home, 'nothing.html') })).toThrow(/nothing\.html/);
  });

  it('4, 5. sends a file by its name, and a folder whole by relative paths, sorted, without its dot entries', () => {
    expect(gather({ path: path.join(home, 'site', 'index.html') }).map((f) => [f.path, f.data.toString()])).toEqual([['index.html', '<h1>hi</h1>']]);
    expect(names(gather({ path: path.join(home, 'site') }))).toEqual(['assets/app.js', 'index.html']);
  });

  it('6. refuses a symbolic link, as the path or inside the folder', () => {
    fs.symlinkSync(path.join(home, 'site', 'index.html'), path.join(home, 'link.html'));
    // Said as a link, not only as neither a file nor a folder (the mutation bench of 2026-12-08).
    expect(() => gather({ path: path.join(home, 'link.html') })).toThrow(/symbolic link/);
    fs.symlinkSync(path.join(home, '.tars-private'), path.join(home, 'site', 'secrets'));
    expect(() => gather({ path: path.join(home, 'site') })).toThrow(/secrets/);
  });

  it('7. refuses ~/.tars-private, a folder inside it, and a folder holding it', () => {
    fs.writeFileSync(path.join(home, '.tars-private', 'settings-secrets.json'), '{}');
    for (const p of [path.join(home, '.tars-private'), path.join(home, '.tars-private', 'settings-secrets.json'), home]) {
      expect(() => gather({ path: p }), p).toThrow(/\.tars-private/);
    }
  });

  it('8. refuses a folder past 500 files or 25 MB before anything is sent', () => {
    const many = path.join(root, 'many');
    fs.mkdirSync(many);
    for (let i = 0; i < 501; i++) fs.writeFileSync(path.join(many, `f${i}.txt`), 'x');
    expect(() => gather({ path: many })).toThrow(/500/);
    const big = path.join(root, 'big');
    fs.mkdirSync(big);
    for (const name of ['a.bin', 'b.bin', 'c.bin']) fs.writeFileSync(path.join(big, name), Buffer.alloc(9 * MB));
    expect(() => gather({ path: big })).toThrow(/25 MB/);
  });

  it('9. sends content as one file, index.html unless named', () => {
    expect(gather({ content: '<p>x</p>' }).map((f) => [f.path, f.data.toString()])).toEqual([['index.html', '<p>x</p>']]);
    expect(names(gather({ content: 'x', contentName: 'report.html' }))).toEqual(['report.html']);
  });
});

/** A stand-in of Tars's routes that records what it is sent, and reassembles each file. */
function fakeTars(refuse?: (endpoint: string) => string | undefined) {
  const calls: Array<{ endpoint: string; method: string; body?: Record<string, any> }> = [];
  const received = new Map<string, Buffer>();
  const api: ArtifactsApi = async (endpoint, method, body) => {
    calls.push({ endpoint, method, body });
    const why = refuse?.(endpoint);
    if (why) throw new Error(why);
    if (endpoint === '/api/artifacts') return { success: true, artifactId: 'art-0123456789ab', uploadId: 'up-0123456789abcdef' };
    if (/\/api\/artifacts\/art-[0-9a-f]{12}\/uploads$/.test(endpoint)) return { success: true, uploadId: 'up-fedcba9876543210', head: 3 };
    if (endpoint.endsWith('/files')) {
      const data = Buffer.from(body!.data, 'base64');
      const before = received.get(body!.path) ?? Buffer.alloc(0);
      expect(body!.offset).toBe(before.length);
      received.set(body!.path, Buffer.concat([before, data]));
      return { success: true, received: before.length + data.length };
    }
    if (endpoint.endsWith('/commit')) return { success: true, artifactId: 'art-0123456789ab', version: (body!.baseVersion as number) + 1 };
    throw new Error(`unexpected ${endpoint}`);
  };
  return { api, calls, received };
}

describe('how a version is sent', () => {
  it('10, 12. sends a large file in parts of at most 2.5 MB, and a manifest of what was sent', async () => {
    const big = Buffer.alloc(6 * MB, 3);
    big[0] = 1; big[big.length - 1] = 2;
    const tars = fakeTars();
    const done = await publishArtifact(tars.api, { kind: 'page', title: 'Big', files: [{ path: 'index.html', data: Buffer.from('i') }, { path: 'data.bin', data: big }] });
    expect(done).toMatchObject({ artifactId: 'art-0123456789ab', version: 1 });
    const parts = tars.calls.filter((c) => c.endpoint.endsWith('/files') && c.body!.path === 'data.bin');
    expect(parts.length).toBe(3);
    for (const p of parts) expect(Buffer.from(p.body!.data, 'base64').length).toBeLessThanOrEqual(Math.round(2.5 * MB));
    expect(tars.received.get('data.bin')!.equals(big)).toBe(true);
    const commit = tars.calls.find((c) => c.endpoint.endsWith('/commit'))!;
    expect(commit.body).toMatchObject({ baseVersion: 0, files: [{ path: 'index.html', size: 1, sha256: sha('i') }, { path: 'data.bin', size: big.length, sha256: sha(big) }] });
    expect(tars.calls[0]).toMatchObject({ endpoint: '/api/artifacts', method: 'POST', body: { kind: 'page', title: 'Big' } });
  });

  it('11. sends an empty file as one empty part', async () => {
    const tars = fakeTars();
    await publishArtifact(tars.api, { kind: 'page', title: 'E', files: [{ path: 'index.html', data: Buffer.from('i') }, { path: 'empty.css', data: Buffer.alloc(0) }] });
    expect(tars.calls.filter((c) => c.endpoint.endsWith('/files') && c.body!.path === 'empty.css').map((c) => c.body!.data)).toEqual(['']);
  });

  it('13. stops at a refused part, with Tars\'s words, and never commits', async () => {
    const tars = fakeTars((e) => (e.endsWith('/files') ? 'A part is at most 2.5 MB: send the file in several.' : undefined));
    await expect(publishArtifact(tars.api, { kind: 'page', title: 'x', files: [{ path: 'index.html', data: Buffer.from('i') }] })).rejects.toThrow(/at most 2\.5 MB/);
    expect(tars.calls.some((c) => c.endpoint.endsWith('/commit'))).toBe(false);
  });

  it('14. commits an update on the base version given, with its message and entry', async () => {
    const tars = fakeTars();
    const done = await updateArtifact(tars.api, { id: 'art-0123456789ab', baseVersion: 3, files: [{ path: 'b.html', data: Buffer.from('b') }], entry: 'b.html', message: 'second take' });
    expect(done).toMatchObject({ version: 4 });
    expect(tars.calls[0]).toMatchObject({ endpoint: '/api/artifacts/art-0123456789ab/uploads', method: 'POST' });
    expect(tars.calls.find((c) => c.endpoint.endsWith('/commit'))!.body).toMatchObject({ baseVersion: 3, entry: 'b.html', message: 'second take' });
  });
});
