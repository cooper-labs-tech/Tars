import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

/**
 * Tars never opens an .asar archive it meets while walking folders it does not own (task t-000afbca, 10/12/2026).
 *
 * The defect, measured on 10/12/2026 on the owner's Mac. The running Tars 2.0.6 held open eleven archives in
 * its agents' temporary folders, 2.2 GB already deleted and still in use until Tars quit:
 * - the app.asar of three packaged Tars copies an agent had made;
 * - Hermes's archives;
 * - Electron's default_app.asar.
 *
 * In Electron's main process, `fs` reads a file named *.asar as a folder. One lstat opens it as an archive, and
 * Electron keeps every archive it opened open until the process ends. The hourly retention of the agents'
 * temporary folders (agent-tmp.ts) lstats every file under them.
 *
 * Reproduced with 2.0.6's own code, in its own binary (ELECTRON_RUN_AS_NODE):
 * - one retention pass opened a packaged copy's app.asar, which stayed open after the copy was deleted;
 * - diskUsage measured that 4 MB copy at 0 bytes.
 *
 * How it fails, written before the code:
 * 1. A walk stats a file named *.asar through Electron's fs. The archive opens and stays open, and once deleted
 *    its space stays in use until Tars quits.
 * 2. The same walk reads the archive as a folder:
 *    - diskUsage counts it as nothing;
 *    - the Vault's project files hide it (not a file);
 *    - the retention weighs its inner files instead of the file.
 * 3. The fix reaches some walkers and not others, or a walker added later goes back to Electron's fs.
 * 4. plain-fs picks Electron's fs inside Electron, or does not load outside it (these tests, an MCP server, a
 *    script).
 * 5. A module moved to the plain fs reads a file inside Tars's own app.asar, which the plain fs cannot.
 * 6. The proof sees nothing on Windows, where no tool lists a process's open files. There a held file cannot be
 *    deleted, so the deletion is the witness.
 * 7. The runtime under test no longer reproduces the defect (Electron dropped or changed its archive support), and
 *    the walkers pass for that reason alone. A control opens an archive through Electron's fs and must see it
 *    held.
 */

const REPO = path.resolve(__dirname, '..', '..');
const requireHere = createRequire(__filename);

/** The modules that walk folders Tars does not own and stat what they find there: on the plain fs. */
const WALKERS: Record<string, string> = {
  'electron/services/agent-tmp.ts': 'the agents\' temporary folders, every file, every hour (the measured defect)',
  'electron/platform/disk-usage.ts': 'any folder the disk view, the janitor or the orphan folders measure',
  'electron/services/janitor-rules.ts': 'worktrees, the npx cache and the temporary folders, for their newest change',
  'electron/services/disk-janitor.ts': 'the project folders\' reports',
  'electron/services/orphan-folders.ts': 'orphan folders under a project\'s .worktrees, for their last change',
  'electron/services/review-repositories.ts': 'the untracked files of a repository Review shows',
  'electron/services/vault-project-files.ts': 'what agents leave in a project folder\'s reports and tools',
};

/**
 * Every other module that lists a folder and stats something, with why it never stats an archive it did not
 * name. A module that starts doing both is either added here, with its reason, or to WALKERS (failure 3).
 */
const NOT_WALKERS: Record<string, string> = {
  'electron/core/data-dir-move.ts': 'lists the legacy data folder for the files it moves by name',
  'electron/core/pty-pool.ts': '/dev and the process\'s own descriptors',
  'electron/core/pty-spawn.ts': '/dev and the process\'s own descriptors',
  'electron/handlers/ipc-handlers.ts': 'project:list-files reads dirents only; its stats are of paths a caller names',
  'electron/platform/crash-type.ts': 'Tars-*.ips names only',
  'electron/platform/owner-only.ts': 'Tars\'s private folder, on Windows',
  'electron/providers/codex-cli.ts': 'codex\'s session folders, by their numbered names',
  'electron/services/acp/run-token-file.ts': 'tars-run-* folders only',
  'electron/services/bus-files.ts': 'Tars\'s own staged attachment folders',
  'electron/services/chat-history.ts': 'the Claude account folders Tars made',
  'electron/services/claude-service.ts': 'Claude Code\'s own folders: session .json files, project folders, skill folders',
  'electron/services/cli-updater-windows.ts': 'claude\'s versions folder, by version names',
  'electron/services/cli-updater.ts': 'its own scratch folders, by their pattern',
  'electron/services/codex-sessions.ts': 'codex\'s session folders, by their numbered names',
  'electron/services/memory-guard.ts': 'the MEMORY.md files of Claude Code\'s memory folders',
  'electron/services/memory-service.ts': 'the .md files of a memory folder',
  'electron/services/obsidian-service.ts': 'stats only the .md files of a vault',
  'electron/services/pi-sessions.ts': 'pi\'s .jsonl session files',
  'electron/services/project-index.ts': 'Claude Code\'s project folders, whose names are encoded paths',
  'electron/services/settings-secrets.ts': 'its own settings backups, by their prefix',
  'electron/services/state-mod.ts': 'its own copy of the state mod',
  'electron/services/task-cost.ts': 'a Claude session\'s subagent transcripts',
  'electron/services/transcript-usage.ts': 'Claude Code\'s transcript folders',
  'electron/services/worktree-deps.ts': 'the node_modules folders it names in a worktree',
  'electron/utils/path-identity.ts': 'the private folder and ~/.ssh, for a hard link',
  'electron/utils/project-files.ts': 'whether a notes folder is empty',
  'electron/utils/secret-file.ts': 'the entries at the top of Tars\'s data folder',
};

const LISTS = /readdir(Sync)?\(|opendir/;
const STATS = /lstat(Sync)?\(|[^a-zA-Z]stat(Sync)?\(|\.stat\(/;

function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (entry.name !== 'dist' && entry.name !== 'node_modules') out.push(...sourcesUnder(rel)); }
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(rel);
  }
  return out;
}

describe('every module that lists a folder and stats what it finds is classified (failure 3)', () => {
  it('lists exactly the modules that both read a folder and stat something', () => {
    const both = sourcesUnder('electron').filter((rel) => {
      const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
      return LISTS.test(text) && STATS.test(text);
    }).sort();
    expect(both).toEqual([...Object.keys(WALKERS), ...Object.keys(NOT_WALKERS)].sort());
  });

  it.each(Object.keys(WALKERS))('%s takes its fs from utils/plain-fs, and nothing but types from fs', (rel) => {
    const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
    expect(text).toMatch(/import \{ plainFs as fs \} from '(\.\.\/)+utils\/plain-fs';/);
    const fromFs = text.match(/^import (?!type )[^;]*from '(node:)?fs(\/promises)?';/gm) ?? [];
    expect(fromFs).toEqual([]);
    expect(text).not.toMatch(/require\('(node:)?fs(\/promises)?'\)/);
  });

  it.each(Object.keys(WALKERS))('%s reads nothing inside Tars\'s own app.asar (failure 5)', (rel) => {
    const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
    expect(text).not.toMatch(/__dirname|getAppPath|resourcesPath/);
  });
});

describe('outside Electron (failure 4)', () => {
  it('plainFs is Node\'s own fs', async () => {
    const { plainFs } = await import('../../electron/utils/plain-fs');
    expect(plainFs.lstatSync).toBe(fs.lstatSync);
    expect(plainFs.promises.readdir).toBe(fs.promises.readdir);
  });
});

/**
 * The child: the repository's Electron as Node, the TypeScript sources loaded through typescript's transpiler,
 * the walkers run over folders holding real archives, and what the process holds afterwards. Nothing of the
 * child's output but its JSON is read.
 */
const CHILD = String.raw`
'use strict';
const path = require('path');
const ofs = require('original-fs');
const { REPO, TS, WORK, AGENT } = JSON.parse(process.argv[2]);
const ts = require(TS);
require.extensions['.ts'] = (module, filename) => {
  const out = ts.transpileModule(ofs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(out.outputText, filename);
};
const electronFs = require('fs');
const MiB = 1024 * 1024;

// An archive as Electron writes one: an 8-byte size pickle, the header pickle (length-prefixed JSON padded to 4), the files.
function writeAsar(file, bytes) {
  ofs.mkdirSync(path.dirname(file), { recursive: true });
  const body = Buffer.alloc(bytes, 120);
  const json = Buffer.from(JSON.stringify({ files: { 'main.js': { size: body.length, offset: '0' } } }));
  const padded = Math.ceil((4 + json.length) / 4) * 4;
  const header = Buffer.alloc(4 + padded);
  header.writeUInt32LE(padded, 0);
  header.writeUInt32LE(json.length, 4);
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  ofs.writeFileSync(file, Buffer.concat([size, header, body]));
  return file;
}

// Whether this process holds the file: its open files where the system lists them, else (Windows) whether it can be deleted.
async function held(file) {
  if (process.platform === 'win32') {
    try { ofs.unlinkSync(file); return false; } catch { return true; }
  }
  const { filesOpenBy } = require(path.join(REPO, 'electron/platform/open-files.ts'));
  const open = await filesOpenBy([process.pid]);
  if (!open) return 'unknown';
  return open.has(ofs.realpathSync(file));
}

(async () => {
  const out = { electron: process.versions.electron, platform: process.platform };
  try {
    out.plainIsOriginal = require(path.join(REPO, 'electron/utils/plain-fs.ts')).plainFs === ofs;
  } catch (err) {
    out.plainIsOriginal = 'not loadable: ' + String(err.message).split('\n')[0];
  }

  const tmp = require(path.join(REPO, 'electron/services/agent-tmp.ts'));
  const root = path.join(WORK, 'tmp-root');
  ofs.mkdirSync(path.join(root, tmp.shortIdOf(AGENT), 'c'), { recursive: true });
  const a1 = writeAsar(path.join(root, tmp.shortIdOf(AGENT), 't', 'tars-packaged-copy-test', 'Tars.app', 'Contents', 'Resources', 'app.asar'), MiB);
  const r = await tmp.enforceTmpRetention({ root, liveAgentIds: () => [], knownAgentIds: () => [AGENT], freeBytes: () => null, log: () => {} });
  out.retention = { totalBytes: r.totalBytes, removed: r.removed.length, fileBytes: ofs.statSync(a1).size, held: await held(a1) };

  const { diskUsage } = require(path.join(REPO, 'electron/platform/disk-usage.ts'));
  const du = path.join(WORK, 'du');
  const a2 = writeAsar(path.join(du, 'Tars.app', 'Contents', 'Resources', 'app.asar'), MiB);
  out.diskUsage = { bytes: await diskUsage(du), fileBytes: ofs.statSync(a2).size, held: await held(a2) };

  const vault = require(path.join(REPO, 'electron/services/vault-project-files.ts'));
  const key = 'asar-walk-0123456789';
  const a3 = writeAsar(path.join(process.env.HOME, '.tars', 'project-files', key, 'reports', 'app.asar'), 64 * 1024);
  const listed = vault.listProjectFiles(key, 'reports');
  out.vault = { listed: listed.files ? listed.files.map((f) => f.name) : listed, held: await held(a3) };

  const a4 = writeAsar(path.join(WORK, 'control', 'app.asar'), 64 * 1024);
  let readsAsFolder = null;
  try { readsAsFolder = electronFs.lstatSync(a4).isDirectory(); } catch (err) { readsAsFolder = 'threw: ' + err.code; }
  out.control = { readsAsFolder, held: await held(a4) };

  process.stdout.write(JSON.stringify(out) + '\n');
})().catch((err) => { process.stdout.write(JSON.stringify({ crash: String((err && err.stack) || err) }) + '\n'); });
`;

describe('in Electron, the walkers over folders Tars does not own open no archive (failures 1, 2, 4, 6, 7)', () => {
  type Held = boolean | 'unknown';
  let result: {
    crash?: string; electron?: string; plainIsOriginal?: boolean | string;
    retention?: { totalBytes: number; removed: number; fileBytes: number; held: Held };
    diskUsage?: { bytes: number; fileBytes: number; held: Held };
    vault?: { listed: string[] | unknown; held: Held };
    control?: { readsAsFolder: boolean | string | null; held: Held };
  };
  let work: string;

  beforeAll(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-asar-walk-'));
    const home = path.join(work, 'home');
    fs.mkdirSync(home, { recursive: true });
    const script = path.join(work, 'child.js');
    fs.writeFileSync(script, CHILD);
    // The binary the repository's electron package names; CI installs it in a step of its own (ci.yml).
    const electron = requireHere('electron') as unknown as string;
    const out = execFileSync(electron, [script, JSON.stringify({ REPO, TS: requireHere.resolve('typescript'), WORK: work, AGENT: 'agent-asar-walk' })], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: home, USERPROFILE: home },
      cwd: work,
      timeout: 60_000,
    }).toString();
    result = JSON.parse(out.trim().split('\n').pop() as string);
  }, 90_000);

  afterAll(() => {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  it('ran in Electron, to the end', () => {
    expect(result.crash).toBeUndefined();
    expect(result.electron).toMatch(/^\d+\./);
  });

  it('control: Electron\'s own fs still reads an archive as a folder and keeps it open, so the checks below mean something', () => {
    expect(result.control?.readsAsFolder).toBe(true);
    expect(result.control?.held).toBe(true);
  });

  it('plainFs is Electron\'s original-fs inside Electron', () => {
    expect(result.plainIsOriginal).toBe(true);
  });

  it('the retention of the agents\' temporary folders weighs a packaged copy and keeps nothing of it open', () => {
    expect(result.retention?.held).toBe(false);
    expect(result.retention?.removed).toBe(0);
    expect(result.retention?.totalBytes).toBeGreaterThanOrEqual(result.retention?.fileBytes ?? Infinity);
  });

  it('diskUsage counts a packaged copy\'s archive as the file it is, and keeps nothing open', () => {
    expect(result.diskUsage?.held).toBe(false);
    expect(result.diskUsage?.bytes).toBeGreaterThanOrEqual(result.diskUsage?.fileBytes ?? Infinity);
  });

  it('the Vault lists an archive in a project folder\'s reports as a file, and keeps nothing open', () => {
    expect(result.vault?.listed).toEqual(['app.asar']);
    expect(result.vault?.held).toBe(false);
  });
});
