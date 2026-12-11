import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomBytes } from 'crypto';
import { MIME_TYPES } from '../../constants';
import { logicalPathProblem, pathKey, versionPathsProblem } from './paths';

/**
 * The artifacts store (§4 of the artifacts plan): what agents publish, every version of it, in a folder of userData
 * that no agent is handed (utils/handed-folder.ts refuses it; main registers it).
 *
 * - `artifacts.db`, better-sqlite3 in WAL mode, foreign keys on: the artifacts, their versions, each version's files.
 *   Every write is one transaction. A row is a record for display and history; a file's bytes are trusted only once
 *   they hash to what its row says (readFile).
 * - `blobs/<2 hex>/<sha256>`: the contents, by their hash. Written under a temporary name, then renamed, so a blob
 *   is whole or absent. A version that repeats a file costs nothing.
 * - `uploads/<id>/`: uploads in progress, held in memory (their owner, their files) and on disk (their bytes).
 *   An upload belongs to the agent that opened it and expires 10 minutes after it was opened. Every upload on disk
 *   is removed when the store opens: none survives the run that held it.
 *
 * An agent publishes by opening an upload (beginCreate, or beginUpdate for an artifact it published), sending each
 * file in parts (putPart: at most 2.5 MB each, appended in order), then committing a manifest on a base version
 * (commit). The commit checks the manifest against what was received, each file's hash, the limits and the head,
 * writes the blobs, then the rows in one transaction. A crash between the two leaves blobs no row names: the next
 * opening sweeps them.
 */

export type ArtifactKind = 'page' | 'doc' | 'sheet' | 'slides' | 'data' | 'design' | 'whiteboard';
export const ARTIFACT_KINDS: readonly ArtifactKind[] = ['page', 'doc', 'sheet', 'slides', 'data', 'design', 'whiteboard'];

const MB = 1024 * 1024;

export interface ArtifactLimits {
  partBytes: number;
  fileBytes: number;
  versionBytes: number;
  versionFiles: number;
  /** One artifact, all its versions. */
  artifactBytes: number;
  /** The whole store, each distinct content counted once. */
  storeBytes: number;
  titleChars: number;
  uploadMs: number;
}

export const DEFAULT_LIMITS: ArtifactLimits = {
  partBytes: Math.round(2.5 * MB),
  fileBytes: 10 * MB,
  versionBytes: 25 * MB,
  versionFiles: 500,
  artifactBytes: 250 * MB,
  storeBytes: 2048 * MB,
  titleChars: 200,
  uploadMs: 10 * 60_000,
};

export type ArtifactErrorCode = 'refused' | 'not-found' | 'forbidden' | 'conflict' | 'too-large' | 'expired' | 'corrupt';

/** A refusal, with a sentence the agent or the window reads as it is. */
export class ArtifactError extends Error {
  constructor(readonly code: ArtifactErrorCode, message: string) {
    super(message);
    this.name = 'ArtifactError';
  }
}

/** Who publishes: the agent the token named, and what the artifact records of it. */
export interface Publisher {
  agentId: string;
  name: string;
  projectPath: string;
  chatId?: string | null;
  sessionId?: string | null;
}

export interface ArtifactRecord {
  id: string;
  kind: ArtifactKind;
  title: string;
  publisherId: string;
  publisherName: string;
  projectPath: string;
  chatId: string | null;
  sessionId: string | null;
  createdBy: 'publisher' | 'user';
  sharing: 'only-you';
  created: string;
  updated: string;
  lastOpened: string | null;
  head: number;
  deleted: string | null;
}

export interface VersionRecord {
  version: number;
  author: 'publisher' | 'user' | 'restore' | 'accepted';
  message: string | null;
  entry: string;
  files: number;
  bytes: number;
  restoredFrom: number | null;
  created: string;
}

export interface VersionFile {
  path: string;
  sha256: string;
  size: number;
  mime: string;
}

export interface ManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ArtifactStore {
  /** Opens an upload for a new artifact; the artifact exists once its first version is committed. */
  beginCreate(publisher: Publisher, what: { kind: ArtifactKind; title: string }): { artifactId: string; uploadId: string };
  /** Opens an upload for a new version of an artifact this agent published. */
  beginUpdate(agentId: string, artifactId: string): { uploadId: string; head: number };
  /** Appends one part of one file to an upload. */
  putPart(agentId: string, uploadId: string, part: { path: string; offset: number; data: Uint8Array }): { received: number };
  /** Writes the upload as the next version, if the head is still `baseVersion` (0 for a new artifact). */
  commit(agentId: string, uploadId: string, what: { baseVersion: number; files: ManifestFile[]; entry?: string; message?: string }): { artifactId: string; version: number };
  get(artifactId: string): ArtifactRecord | null;
  /** The user opened it in the window: what Recents orders by (§4.5). */
  markOpened(artifactId: string): void;
  list(filter: { projectPath?: string; publisherId?: string }): ArtifactRecord[];
  history(artifactId: string): VersionRecord[];
  versionFiles(artifactId: string, version: number): VersionFile[];
  /** A file of a version, once its bytes hash to what its row says. */
  readFile(artifactId: string, version: number, filePath: string): Buffer;
  /** Removes the expired uploads (also every minute, by itself). */
  sweep(): void;
  close(): void;
}

interface UploadFile { path: string; size: number; index: number }
interface Upload {
  id: string;
  agentId: string;
  openedAt: number;
  dir: string;
  artifactId: string;
  create?: { publisher: Publisher; kind: ArtifactKind; title: string };
  files: Map<string, UploadFile>;
  bytes: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('page', 'doc', 'sheet', 'slides', 'data', 'design', 'whiteboard')),
    title TEXT NOT NULL,
    publisher_id TEXT NOT NULL,
    publisher_name TEXT NOT NULL,
    project_path TEXT NOT NULL,
    chat_id TEXT,
    session_id TEXT,
    created_by TEXT NOT NULL CHECK (created_by IN ('publisher', 'user')),
    sharing TEXT NOT NULL DEFAULT 'only-you',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_opened_at TEXT,
    head INTEGER NOT NULL CHECK (head >= 1),
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS artifacts_by_project ON artifacts (project_path);
  CREATE INDEX IF NOT EXISTS artifacts_by_publisher ON artifacts (publisher_id);
  CREATE TABLE IF NOT EXISTS versions (
    artifact_id TEXT NOT NULL REFERENCES artifacts (id) ON DELETE CASCADE,
    n INTEGER NOT NULL CHECK (n >= 1),
    author TEXT NOT NULL CHECK (author IN ('publisher', 'user', 'restore', 'accepted')),
    message TEXT,
    entry TEXT NOT NULL,
    manifest_hash TEXT NOT NULL,
    total_bytes INTEGER NOT NULL,
    file_count INTEGER NOT NULL,
    restored_from INTEGER,
    thumbnail TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, n)
  );
  CREATE TABLE IF NOT EXISTS version_files (
    artifact_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT NOT NULL,
    PRIMARY KEY (artifact_id, n, path),
    FOREIGN KEY (artifact_id, n) REFERENCES versions (artifact_id, n) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS version_files_by_blob ON version_files (sha256);
`;

const SHA256 = /^[0-9a-f]{64}$/;
const SWEEP_EVERY_MS = 60_000;

function sizeText(bytes: number): string {
  if (bytes >= 1024 * MB) return `${+(bytes / (1024 * MB)).toFixed(1)} GB`;
  if (bytes >= MB) return `${+(bytes / MB).toFixed(1)} MB`;
  return `${bytes} bytes`;
}

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function mimeOf(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** A rename that waits out a destination held open for a moment (Windows: an antivirus, an indexer). */
function renameInto(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (fs.existsSync(to)) { fs.rmSync(from, { force: true }); return; }
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

type ArtifactRow = {
  id: string; kind: ArtifactKind; title: string; publisher_id: string; publisher_name: string; project_path: string;
  chat_id: string | null; session_id: string | null; created_by: 'publisher' | 'user'; sharing: string;
  created_at: string; updated_at: string; last_opened_at: string | null; head: number; deleted_at: string | null;
};

function toRecord(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id, kind: row.kind, title: row.title, publisherId: row.publisher_id, publisherName: row.publisher_name,
    projectPath: row.project_path, chatId: row.chat_id, sessionId: row.session_id, createdBy: row.created_by,
    // The only value there is (§3): checked in code, so another one later needs no table rebuild.
    sharing: 'only-you',
    created: row.created_at, updated: row.updated_at, lastOpened: row.last_opened_at, head: row.head, deleted: row.deleted_at,
  };
}

export function openArtifactStore(root: string, options: { now?: () => number; limits?: Partial<ArtifactLimits> } = {}): ArtifactStore {
  const now = options.now ?? Date.now;
  const limits: ArtifactLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const blobsDir = path.join(root, 'blobs');
  const uploadsDir = path.join(root, 'uploads');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // No upload outlives the run that held it: its owner and its expiry were in memory.
  fs.rmSync(uploadsDir, { recursive: true, force: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(blobsDir, { recursive: true });

  const db = new Database(path.join(root, 'artifacts.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  sweepOrphanBlobs();

  const uploads = new Map<string, Upload>();
  const timer = setInterval(() => sweep(), SWEEP_EVERY_MS);
  timer.unref?.();

  const iso = () => new Date(now()).toISOString();
  const blobPath = (sha: string) => path.join(blobsDir, sha.slice(0, 2), sha);

  /** Every blob no version names (a crash's), and every temporary file left by a rename that never happened. */
  function sweepOrphanBlobs(): void {
    const named = new Set((db.prepare('SELECT DISTINCT sha256 FROM version_files').all() as Array<{ sha256: string }>).map(r => r.sha256));
    for (const prefix of fs.readdirSync(blobsDir)) {
      const dir = path.join(blobsDir, prefix);
      if (!fs.statSync(dir).isDirectory()) { fs.rmSync(dir, { force: true }); continue; }
      for (const file of fs.readdirSync(dir)) {
        if (!named.has(file)) fs.rmSync(path.join(dir, file), { recursive: true, force: true });
      }
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  }

  function sweep(): void {
    for (const upload of [...uploads.values()]) {
      if (now() - upload.openedAt > limits.uploadMs) drop(upload);
    }
  }

  function drop(upload: Upload): void {
    uploads.delete(upload.id);
    fs.rmSync(upload.dir, { recursive: true, force: true });
  }

  function openUpload(agentId: string, artifactId: string, create?: Upload['create']): string {
    const id = `up-${randomBytes(8).toString('hex')}`;
    const dir = path.join(uploadsDir, id);
    fs.mkdirSync(dir);
    uploads.set(id, { id, agentId, openedAt: now(), dir, artifactId, create, files: new Map(), bytes: 0 });
    return id;
  }

  /** The upload, if this agent opened it and it has not expired. */
  function uploadFor(agentId: string, uploadId: string): Upload {
    const upload = uploads.get(uploadId);
    if (!upload) throw new ArtifactError('not-found', `No upload ${String(uploadId).slice(0, 40)}: it was committed, it expired, or Tars restarted. Publish again.`);
    if (upload.agentId !== agentId) throw new ArtifactError('forbidden', 'This upload was opened by another agent.');
    if (now() - upload.openedAt > limits.uploadMs) {
      throw new ArtifactError('expired', `This upload expired ${limits.uploadMs / 60_000} minutes after it was opened. Publish again.`);
    }
    return upload;
  }

  function row(artifactId: string): ArtifactRow | undefined {
    return db.prepare('SELECT * FROM artifacts WHERE id = ?').get(artifactId) as ArtifactRow | undefined;
  }

  function beginCreate(publisher: Publisher, what: { kind: ArtifactKind; title: string }): { artifactId: string; uploadId: string } {
    if (!ARTIFACT_KINDS.includes(what?.kind)) throw new ArtifactError('refused', `An artifact's kind is one of ${ARTIFACT_KINDS.join(', ')}.`);
    const title = typeof what.title === 'string' ? what.title.trim() : '';
    if (!title) throw new ArtifactError('refused', 'An artifact needs a title.');
    if ([...title].length > limits.titleChars) throw new ArtifactError('refused', `A title is at most ${limits.titleChars} characters.`);
    for (const field of ['agentId', 'name', 'projectPath'] as const) {
      if (typeof publisher?.[field] !== 'string' || !publisher[field]) throw new ArtifactError('refused', `The publisher has no ${field}.`);
    }
    let artifactId: string;
    do { artifactId = `art-${randomBytes(6).toString('hex')}`; } while (row(artifactId));
    const uploadId = openUpload(publisher.agentId, artifactId, { publisher, kind: what.kind, title });
    return { artifactId, uploadId };
  }

  function beginUpdate(agentId: string, artifactId: string): { uploadId: string; head: number } {
    const found = row(artifactId);
    if (!found || found.deleted_at) throw new ArtifactError('not-found', `No artifact ${String(artifactId).slice(0, 40)}.`);
    if (found.publisher_id !== agentId) {
      throw new ArtifactError('forbidden', `${found.id} belongs to ${found.publisher_name} (${found.publisher_id}): only its publisher writes it. Leave it a message instead.`);
    }
    return { uploadId: openUpload(agentId, artifactId), head: found.head };
  }

  function putPart(agentId: string, uploadId: string, part: { path: string; offset: number; data: Uint8Array }): { received: number } {
    const upload = uploadFor(agentId, uploadId);
    if (!(part?.data instanceof Uint8Array)) throw new ArtifactError('refused', 'A part\'s data must be bytes.');
    if (part.data.byteLength > limits.partBytes) throw new ArtifactError('too-large', `A part is at most ${sizeText(limits.partBytes)}: send the file in several.`);
    const problem = logicalPathProblem(part.path);
    if (problem) throw new ArtifactError('refused', problem);
    const key = pathKey(part.path);
    const known = upload.files.get(key);
    if (known && known.path !== part.path) {
      throw new ArtifactError('refused', `${JSON.stringify(known.path)} and ${JSON.stringify(part.path)} would be one file on a system that ignores case or accents.`);
    }
    const received = known?.size ?? 0;
    if (part.offset !== received) {
      throw new ArtifactError('refused', `${JSON.stringify(part.path)}: ${received} bytes received so far, so the next part starts at ${received}, not ${part.offset}.`);
    }
    if (received + part.data.byteLength > limits.fileBytes) throw new ArtifactError('too-large', `${JSON.stringify(part.path)} would pass ${sizeText(limits.fileBytes)}, a file's limit.`);
    if (!known && upload.files.size >= limits.versionFiles) throw new ArtifactError('too-large', `A version holds at most ${limits.versionFiles} files.`);
    if (upload.bytes + part.data.byteLength > limits.versionBytes) throw new ArtifactError('too-large', `The version would pass ${sizeText(limits.versionBytes)}, a version's limit.`);
    const file = known ?? { path: part.path, size: 0, index: upload.files.size };
    fs.appendFileSync(path.join(upload.dir, `f${file.index}`), part.data);
    file.size += part.data.byteLength;
    upload.bytes += part.data.byteLength;
    upload.files.set(key, file);
    return { received: file.size };
  }

  function chooseEntry(paths: string[], asked: string | undefined): string {
    if (asked !== undefined) {
      if (!paths.includes(asked)) throw new ArtifactError('refused', `The entry ${JSON.stringify(asked)} is not one of the version's files.`);
      return asked;
    }
    if (paths.includes('index.html')) return 'index.html';
    const pages = paths.filter(p => /\.html?$/i.test(p));
    if (pages.length === 1) return pages[0];
    throw new ArtifactError('refused', pages.length === 0
      ? 'A page needs an HTML file: name its entry.'
      : `Several HTML files and no index.html: name the entry (one of ${pages.slice(0, 5).join(', ')}).`);
  }

  function commit(agentId: string, uploadId: string, what: { baseVersion: number; files: ManifestFile[]; entry?: string; message?: string }) {
    const upload = uploadFor(agentId, uploadId);
    const files = Array.isArray(what?.files) ? what.files : [];
    for (const f of files) {
      if (typeof f?.path !== 'string' || !Number.isSafeInteger(f.size) || f.size < 0 || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) {
        throw new ArtifactError('refused', 'Each file of the manifest has a path, a size in bytes and a sha256 in lower-case hex.');
      }
    }
    const paths = files.map(f => f.path);
    const pathsProblem = versionPathsProblem(paths);
    if (pathsProblem) throw new ArtifactError('refused', pathsProblem);
    const listed = new Set(paths.map(pathKey));
    for (const received of upload.files.values()) {
      if (!listed.has(pathKey(received.path))) throw new ArtifactError('refused', `${JSON.stringify(received.path)} was sent but is not in the manifest.`);
    }
    const hashed = files.map(f => {
      const received = upload.files.get(pathKey(f.path));
      if (!received || received.path !== f.path) throw new ArtifactError('refused', `${JSON.stringify(f.path)} was never sent.`);
      if (received.size !== f.size) throw new ArtifactError('refused', `${JSON.stringify(f.path)}: ${received.size} of its ${f.size} bytes were sent.`);
      const source = path.join(upload.dir, `f${received.index}`);
      const data = fs.readFileSync(source);
      if (sha256Of(data) !== f.sha256) throw new ArtifactError('refused', `${JSON.stringify(f.path)}: the bytes sent do not hash to the sha256 announced.`);
      return { ...f, source };
    });
    const entry = chooseEntry(paths, what.entry);
    const message = typeof what.message === 'string' && what.message.trim() ? what.message.trim().slice(0, 2000) : null;
    const bytes = hashed.reduce((sum, f) => sum + f.size, 0);

    // The head, the owner and the limits, then the blobs, then the rows: nothing below can interleave (synchronous).
    const existing = row(upload.artifactId);
    if (upload.create) {
      if (what.baseVersion !== 0) throw new ArtifactError('refused', 'A new artifact is committed on base version 0.');
    } else {
      if (!existing || existing.deleted_at) throw new ArtifactError('not-found', `No artifact ${upload.artifactId}.`);
      if (existing.publisher_id !== agentId) throw new ArtifactError('forbidden', `${existing.id} belongs to ${existing.publisher_name} (${existing.publisher_id}).`);
      if (existing.head !== what.baseVersion) {
        const head = db.prepare('SELECT author FROM versions WHERE artifact_id = ? AND n = ?').get(existing.id, existing.head) as { author: string };
        throw new ArtifactError('conflict', `The head of ${existing.id} is version ${existing.head} (${head.author}), not ${what.baseVersion}. Read it and apply your change to it.`);
      }
      const used = (db.prepare('SELECT COALESCE(SUM(total_bytes), 0) AS used FROM versions WHERE artifact_id = ?').get(existing.id) as { used: number }).used;
      if (used + bytes > limits.artifactBytes) {
        throw new ArtifactError('too-large', `${existing.id} would pass ${sizeText(limits.artifactBytes)} over all its versions. Ask the user to delete old versions or the artifact in Tars's window, or publish a new artifact.`);
      }
    }
    const present = db.prepare('SELECT 1 FROM version_files WHERE sha256 = ? LIMIT 1');
    const added = [...new Map(hashed.map(f => [f.sha256, f.size])).entries()]
      .filter(([sha]) => !present.get(sha))
      .reduce((sum, [, size]) => sum + size, 0);
    const stored = (db.prepare('SELECT COALESCE(SUM(size), 0) AS stored FROM (SELECT MAX(size) AS size FROM version_files GROUP BY sha256)').get() as { stored: number }).stored;
    if (stored + added > limits.storeBytes) {
      throw new ArtifactError('too-large', `The artifacts store would pass ${sizeText(limits.storeBytes)}. The user can delete artifacts in Tars's window to make room.`);
    }

    for (const f of hashed) {
      const target = blobPath(f.sha256);
      if (fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const temporary = path.join(path.dirname(target), `.tmp-${randomBytes(6).toString('hex')}`);
      fs.copyFileSync(f.source, temporary);
      renameInto(temporary, target);
    }

    const at = iso();
    const manifestHash = sha256Of(Buffer.from(JSON.stringify(hashed.map(f => [f.path, f.sha256]).sort())));
    const version = (upload.create ? 0 : existing!.head) + 1;
    db.transaction(() => {
      if (upload.create) {
        const { publisher, kind, title } = upload.create;
        db.prepare(`INSERT INTO artifacts (id, kind, title, publisher_id, publisher_name, project_path, chat_id, session_id, created_by, sharing, created_at, updated_at, head)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'publisher', 'only-you', ?, ?, 1)`)
          .run(upload.artifactId, kind, title, publisher.agentId, publisher.name, publisher.projectPath, publisher.chatId ?? null, publisher.sessionId ?? null, at, at);
      } else {
        db.prepare('UPDATE artifacts SET head = ?, updated_at = ? WHERE id = ? AND head = ?').run(version, at, upload.artifactId, what.baseVersion);
      }
      db.prepare(`INSERT INTO versions (artifact_id, n, author, message, entry, manifest_hash, total_bytes, file_count, created_at)
        VALUES (?, ?, 'publisher', ?, ?, ?, ?, ?, ?)`).run(upload.artifactId, version, message, entry, manifestHash, bytes, hashed.length, at);
      const insert = db.prepare('INSERT INTO version_files (artifact_id, n, path, sha256, size, mime) VALUES (?, ?, ?, ?, ?, ?)');
      for (const f of hashed) insert.run(upload.artifactId, version, f.path, f.sha256, f.size, mimeOf(f.path));
    })();
    drop(upload);
    return { artifactId: upload.artifactId, version };
  }

  function get(artifactId: string): ArtifactRecord | null {
    const found = row(artifactId);
    return found ? toRecord(found) : null;
  }

  function markOpened(artifactId: string): void {
    db.prepare('UPDATE artifacts SET last_opened_at = ? WHERE id = ?').run(iso(), artifactId);
  }

  function list(filter: { projectPath?: string; publisherId?: string }): ArtifactRecord[] {
    const rows = db.prepare(`SELECT * FROM artifacts WHERE deleted_at IS NULL
      AND (@projectPath IS NULL OR project_path = @projectPath) AND (@publisherId IS NULL OR publisher_id = @publisherId)
      ORDER BY updated_at DESC, id`).all({ projectPath: filter.projectPath ?? null, publisherId: filter.publisherId ?? null }) as ArtifactRow[];
    return rows.map(toRecord);
  }

  function history(artifactId: string): VersionRecord[] {
    const rows = db.prepare('SELECT * FROM versions WHERE artifact_id = ? ORDER BY n').all(artifactId) as Array<{
      n: number; author: VersionRecord['author']; message: string | null; entry: string; file_count: number; total_bytes: number; restored_from: number | null; created_at: string;
    }>;
    return rows.map(r => ({ version: r.n, author: r.author, message: r.message, entry: r.entry, files: r.file_count, bytes: r.total_bytes, restoredFrom: r.restored_from, created: r.created_at }));
  }

  function versionFiles(artifactId: string, version: number): VersionFile[] {
    return db.prepare('SELECT path, sha256, size, mime FROM version_files WHERE artifact_id = ? AND n = ? ORDER BY path').all(artifactId, version) as VersionFile[];
  }

  function readFile(artifactId: string, version: number, filePath: string): Buffer {
    const file = db.prepare('SELECT sha256, size FROM version_files WHERE artifact_id = ? AND n = ? AND path = ?').get(artifactId, version, filePath) as { sha256: string; size: number } | undefined;
    if (!file) throw new ArtifactError('not-found', `No file ${JSON.stringify(String(filePath).slice(0, 80))} in version ${version} of ${String(artifactId).slice(0, 40)}.`);
    let data: Buffer;
    try {
      data = fs.readFileSync(blobPath(file.sha256));
    } catch {
      throw new ArtifactError('corrupt', `${artifactId} version ${version}: ${filePath} is missing from the store.`);
    }
    if (data.length !== file.size || sha256Of(data) !== file.sha256) {
      throw new ArtifactError('corrupt', `${artifactId} version ${version}: ${filePath} was altered on disk, so it is not served.`);
    }
    return data;
  }

  function close(): void {
    clearInterval(timer);
    for (const upload of [...uploads.values()]) drop(upload);
    db.close();
  }

  return { beginCreate, beginUpdate, putPart, commit, get, markOpened, list, history, versionFiles, readFile, sweep, close };
}
