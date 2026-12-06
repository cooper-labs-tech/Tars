import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the code panel, the Brain, the Review page and Settings' folders no agent owns read when a call of
 * ipc-handlers.ts fails: fs:read-text-file, fs:write-text-file, review:diff, review:repo, review:file and
 * system:removeOrphanFolders.
 *
 * What these calls reach can throw what a page must never show: fs's errors name the file's path under the home and
 * an errno, git's carry its command line, the repository's path and its own lines, and anything else says what it
 * says. The pages show the answer's `error` as it is.
 *
 * How this can fail, written before the code:
 * 1. a channel answers with the error's own message: a path, an errno, git's command line and lines reach the page;
 * 2. the cause dropped: the page says it failed and not why, when Tars can say it (the system did not allow it, the
 *    program is not installed), or the code the window can act on is missing from the answer;
 * 3. a cause Tars has no words for (git's exit status) said in git's words rather than not at all;
 * 4. the error not in the log: nobody can find what happened;
 * 5. over-correction: a sentence Tars means, thrown by what a channel calls (a Refusal: git-review's "not a git
 *    repository", a removal already under way), swallowed into the channel's own sentence; or the answers a channel
 *    gives on purpose (a path outside the allowed roots, a write that is not an instruction file, a repository Tars
 *    did not find, a list that is not the one the window showed) changed.
 *
 * The whole of ipc-handlers.ts is mounted, as fs-roots-home.test.ts does. git-review and the folder removal run for
 * real unless a test plants what they throw; a file the system will not read or write is a real one, in a project of
 * the suite's throwaway home.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<Record<string, unknown>>>(),
  fail: { at: '', err: null as unknown },
}));
/** Throws what the test planted, when the channel reaches this call. */
const failAt = (name: string) => {
  if (h.fail.at === name) throw h.fail.err;
};

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({
  autoUpdater: {
    autoDownload: false, autoInstallOnAppQuit: true,
    on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(),
  },
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => os.homedir(), getAppPath: () => process.cwd(), isPackaged: false,
    getVersion: () => '1.9.1', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<Record<string, unknown>>) => { h.handlers.set(channel, fn); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/services/git-review', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/git-review')>();
  return {
    ...actual,
    reviewDiff: (...args: Parameters<typeof actual.reviewDiff>) => { failAt('reviewDiff'); return actual.reviewDiff(...args); },
    repoSummary: (...args: Parameters<typeof actual.repoSummary>) => { failAt('repoSummary'); return actual.repoSummary(...args); },
    fileDiff: (...args: Parameters<typeof actual.fileDiff>) => { failAt('fileDiff'); return actual.fileDiff(...args); },
  };
});
vi.mock('../../../electron/services/orphan-folders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/services/orphan-folders')>();
  return {
    ...actual,
    removeOrphanFolders: (...args: Parameters<typeof actual.removeOrphanFolders>) => {
      failAt('removeOrphanFolders');
      return actual.removeOrphanFolders(...args);
    },
  };
});

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { DATA_DIR } from '../../../electron/constants';

const call = (channel: string, ...args: unknown[]) => {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} is not registered`);
  return fn({}, ...args);
};

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = { agents: new Map(), getClaudeSkills: async () => [] };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}

// The suite's throwaway home (__tests__/setup/home-isolation.ts).
const HOME = os.homedir();
const project = path.join(HOME, 'projects', 'atlas');
const instructions = path.join(project, 'CLAUDE.md');
// A folder Tars knows as a project and that is no repository, outside the home as git-review.test.ts keeps one.
const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-file-answers-')));
const plain = path.join(box, 'plain');

let errored: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.handlers.clear();
  h.fail = { at: '', err: null };
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(instructions, 'a project file');
  fs.mkdirSync(plain, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'projects.json'), JSON.stringify([project, plain]));
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  registerIpcHandlers(deps());
});
afterEach(() => {
  errored.mockRestore();
  warned.mockRestore();
});
afterAll(async () => {
  await fs.promises.rm(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
/** Everything Tars logged, as text. */
const logged = () => [...errored.mock.calls, ...warned.mock.calls].flat().map(v => (v instanceof Error ? `${v.name}: ${v.message}` : String(v))).join('\n');
/** No path of the home or of the project, and no word of what was planted. */
function holdsNone(text: unknown, ...planted: string[]): void {
  expect(typeof text).toBe('string');
  expect(text).not.toContain(HOME);
  expect(text).not.toContain(box);
  for (const p of planted) expect(text).not.toContain(p);
}

/** What git or a folder's removal can throw: [what, the error, the clause Tars adds, its code, words the page must not show]. */
const CARRIERS: Array<[string, () => unknown, string, string | undefined, string[]]> = [
  ['git\'s command line and its lines',
    () => Object.assign(new Error(`Command failed: git -C ${plain} diff -M main --\nfatal: bad revision 'main'`), { code: 128 }),
    '', undefined, ['Command failed', 'fatal', 'bad revision', 'plain']],
  ['an errno and a path under the home',
    () => Object.assign(new Error(`EACCES: permission denied, open '${instructions}'`), { code: 'EACCES', errno: -13, syscall: 'open', path: instructions }),
    ': the system did not allow it', 'denied', ['EACCES', 'permission denied', 'atlas']],
  ['a program that is not installed',
    () => Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', errno: -2, syscall: 'spawn git', path: 'git' }),
    ': the program is not installed', 'not-installed', ['ENOENT', 'spawn']],
];

/** Each channel: [channel, its arguments, the call it fails at, Tars's sentence, the rest of its answer]. */
const CHANNELS: Array<[string, () => unknown[], string, string, Record<string, unknown>]> = [
  ['review:diff', () => [{ repoPath: plain }], 'reviewDiff', 'Tars could not read the changes.', { success: false }],
  ['review:repo', () => [{ repoPath: plain }], 'repoSummary', 'Tars could not read this repository.', { success: false }],
  ['review:file', () => [{ repoPath: plain, file: 'a.txt' }], 'fileDiff', 'Tars could not read this file\'s changes.', { success: false }],
  ['system:removeOrphanFolders', () => [[path.join(project, '.worktrees', 'gone')]], 'removeOrphanFolders', 'Tars could not remove the folders.', {}],
];

const CASES = CHANNELS.flatMap(([channel, args, at, sentence, rest]) =>
  CARRIERS.map(([what, planted, clause, code, words]) => [channel, what, args, at, sentence, rest, planted, clause, code, words] as const));

describe('what the Review page and Settings\' folders read when a call fails', () => {
  it.each(CASES)('%s, on %s: its own sentence, the clause and code when they fit, the error in the log',
    async (channel, _what, args, at, sentence, rest, planted, clause, code, words) => {
      const err = planted();
      h.fail = { at, err };
      const answer = await call(channel, ...args());
      expect(answer).toEqual({ ...rest, error: `${sentence.replace(/\.$/, '')}${clause}.`, ...(code ? { code } : {}) });
      holdsNone(answer.error, ...words);
      expect(logged()).toContain((err as Error).message);
    });
});

describe('5. a sentence Tars means passes word for word', () => {
  it('git-review\'s, on a folder that is no repository, a file git could read as an option, a base branch it could too', async () => {
    expect(await call('review:repo', { repoPath: plain })).toEqual({ success: false, error: 'not a git repository' });
    expect(await call('review:file', { repoPath: plain, file: '-x' })).toEqual({ success: false, error: 'invalid path' });
    expect(await call('review:diff', { repoPath: plain, baseBranch: '--output=x' }))
      .toEqual({ success: false, error: 'invalid base branch: --output=x' });
  });

  it('a second removal of the folders while one is under way', async () => {
    const paths = [path.join(project, '.worktrees', 'gone')];
    const first = call('system:removeOrphanFolders', paths);
    expect(await call('system:removeOrphanFolders', paths)).toEqual({ error: 'a removal is already under way' });
    await expect(first).resolves.toMatchObject({ removed: 0 });
  });
});

describe('5. the answers given on purpose stay', () => {
  it('a path outside the allowed roots, a file that is not there', async () => {
    expect(await call('fs:read-text-file', path.join(HOME, 'outside.txt'))).toEqual({ content: '', error: 'Path outside allowed roots' });
    expect(await call('fs:read-text-file', path.join(project, 'NOTES.md'))).toEqual({ content: '', error: 'Not found' });
  });

  it('a write that is not an instruction file', async () => {
    expect(await call('fs:write-text-file', { filePath: path.join(project, 'notes.txt'), content: 'x' }))
      .toEqual({ success: false, error: 'Only an instruction file (CLAUDE.md) is written from here' });
  });

  it('a repository Tars did not find, a list that is not the one the window showed', async () => {
    const unknown = 'Not a repository Tars found in a project or an agent\'s folder.';
    expect(await call('review:repo', { repoPath: path.join(HOME, 'elsewhere') })).toEqual({ success: false, error: unknown });
    expect(await call('system:removeOrphanFolders', 'not a list'))
      .toEqual({ error: 'the folders to remove must be the list of paths the window showed' });
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file the system will not read or write', () => {
  it('fs:read-text-file says it in Tars\'s sentence with the clause and code, the error in the log', async () => {
    fs.chmodSync(instructions, 0o000);
    try {
      const answer = await call('fs:read-text-file', instructions);
      expect(answer).toEqual({ content: '', error: 'Tars could not read this file: the system did not allow it.', code: 'denied' });
      holdsNone(answer.error, 'EACCES', 'CLAUDE.md');
      expect(logged()).toMatch(/EACCES/);
    } finally {
      fs.chmodSync(instructions, 0o644);
    }
  });

  it('fs:write-text-file says it in Tars\'s sentence with the clause and code, and writes nothing', async () => {
    fs.chmodSync(instructions, 0o444);
    try {
      const answer = await call('fs:write-text-file', { filePath: instructions, content: 'edited' });
      expect(answer).toEqual({ success: false, error: 'Tars could not save this file: the system did not allow it.', code: 'denied' });
      holdsNone(answer.error, 'EACCES', 'CLAUDE.md');
      expect(logged()).toMatch(/EACCES/);
      expect(fs.readFileSync(instructions, 'utf-8')).toBe('a project file');
    } finally {
      fs.chmodSync(instructions, 0o644);
    }
  });
});
