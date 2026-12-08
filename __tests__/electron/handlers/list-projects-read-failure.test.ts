import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * fs:list-projects tells the window "no project" only when there is none (found by Frontend-2 with #804, whose
 * Home and template picker say "Tars could not read your projects" when the call rejects).
 *
 * How it fails, written before the fix:
 * 1. A failure inside main is answered [] and reads as no project: ~/.tars/projects.json that cannot be parsed, or
 *    holds no list, or ~/.claude/projects that cannot be read. The handler caught everything and answered [].
 * 2. Over-correction: an honest empty list rejects. No projects.json yet, no ~/.claude/projects yet (a first
 *    launch), or a project added by hand whose folder is gone, must still answer the list, [] when it is empty.
 * 3. Brain's list (memory:list-projects), which reads ~/.claude/projects the same way, still lists none when it
 *    cannot read it, instead of saying so (7: it names the CLI whose folder it could not read).
 * 4. Adding or removing a project writes over a projects.json it could not read: the list read as none, and the
 *    file was written back with the one project added, every other one lost. It must refuse and say why.
 * 5. Over-correction: the Brain's file reader (fs:read-project-files), which takes the same folders as the roots it
 *    may read under, stops reading an agent's own project when ~/.claude/projects cannot be read. Fewer roots is its
 *    safe side: it reads what its other roots allow.
 * 6. The failures reach the screen as raw errors (the Audit's M1 on #807): add and remove answered err.message, which
 *    the sidebar shows, and the list's rejection carried the same. V8's parse message quotes the file around the
 *    fault, and EACCES names the owner's home. Main logs the error whole and answers Tars's own sentence, with no
 *    path of the home and no word of the file:
 *    - add and remove, the file unread (an empty file too, the Audit's N1): "Tars could not read its list of projects
 *      (~/.tars/projects.json), so it changes nothing."; the file not written: "Tars could not save its list of
 *      projects (~/.tars/projects.json).";
 *    - the list: "Tars could not read the projects.";
 *    - Brain's list, when it fails whole: "Tars could not read the projects' memory folders."
 * 7. One CLI's memory folder Tars cannot read, by its permissions or a file where the folder should be (ENOTDIR),
 *    empties Brain for every project (the Audit's M2): its rows go, the other CLIs' are listed, and the answer names
 *    the CLI.
 */

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({
  autoUpdater: { autoDownload: false, autoInstallOnAppQuit: true, on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() },
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => process.env.HOME, getAppPath: () => process.cwd(), isPackaged: false,
    getVersion: () => '2.1.0', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn(),
  },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [], getFocusedWindow: () => null }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, fn); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
  clipboard: { writeText: vi.fn() },
}));

import type { IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';

const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
const listProjects = () => call('fs:list-projects') as Promise<Array<{ path: string; custom?: boolean }>>;

// Under the throwaway HOME every test file gets (__tests__/setup/home-isolation.ts).
const projectsJson = () => path.join(os.homedir(), '.tars', 'projects.json');
const claudeProjects = () => path.join(os.homedir(), '.claude', 'projects');
const OTHER_CLIS = ['.codex', '.gemini', '.grok'];

const READ_REFUSAL = 'Tars could not read its list of projects (~/.tars/projects.json), so it changes nothing.';
const SAVE_REFUSAL = 'Tars could not save its list of projects (~/.tars/projects.json).';
const LIST_FAILURE = 'Tars could not read the projects.';
type BrainAnswer = { projects: Array<{ id: string; provider: string }>; error: string | null; unreadable?: string[] };

/** Why a call rejected, or null when it did not. */
const rejection = (p: Promise<unknown>) => p.then(() => null, (err: Error) => err.message);

/** Tars's own words: no path of the owner's home, nor a word of the file it could not read (6). */
function ownWords(message: string | null | undefined, ...fileText: string[]): void {
  expect(message).toBeTruthy();
  expect(message).not.toContain(os.homedir());
  for (const text of fileText) expect(message).not.toContain(text);
}
let tmp: string;
const agents = new Map<string, { id: string; projectPath: string }>();

beforeAll(async () => {
  const deps = new Proxy({ agents, getClaudeSkills: async () => [] } as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
  (await import('../../../electron/handlers/ipc-handlers')).registerIpcHandlers(deps);
  (await import('../../../electron/handlers/memory-handlers')).registerMemoryHandlers();
}, 60_000);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-list-projects-')));
  fs.rmSync(projectsJson(), { force: true });
  fs.rmSync(claudeProjects(), { recursive: true, force: true });
  for (const cli of OTHER_CLIS) fs.rmSync(path.join(os.homedir(), cli), { recursive: true, force: true });
});

afterEach(() => {
  agents.clear();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A project folder on disk, added by hand. */
function addedByHand(...names: string[]): string[] {
  const paths = names.map(name => path.join(tmp, name));
  for (const p of paths) fs.mkdirSync(p, { recursive: true });
  fs.mkdirSync(path.dirname(projectsJson()), { recursive: true });
  fs.writeFileSync(projectsJson(), JSON.stringify(paths));
  return paths;
}

describe('fs:list-projects', () => {
  it('2. answers [] when there is no project yet: no projects.json, no ~/.claude/projects', async () => {
    await expect(listProjects()).resolves.toEqual([]);
  });

  it('2. lists the projects added by hand, leaving out one whose folder is gone', async () => {
    const [atlas, gone] = addedByHand('atlas', 'gone');
    fs.rmSync(gone, { recursive: true });
    fs.mkdirSync(claudeProjects(), { recursive: true });
    expect((await listProjects()).map(p => p.path)).toEqual([atlas]);
  });

  it('1. rejects when projects.json cannot be parsed, in Tars\'s own words (6)', async () => {
    fs.mkdirSync(path.dirname(projectsJson()), { recursive: true });
    fs.writeFileSync(projectsJson(), '["/half a list');
    const why = await rejection(listProjects());
    expect(why).toBe(LIST_FAILURE);
    ownWords(why, 'half a list');
  });

  it('1. rejects when projects.json holds no list, in Tars\'s own words (6)', async () => {
    fs.mkdirSync(path.dirname(projectsJson()), { recursive: true });
    fs.writeFileSync(projectsJson(), '{"projects": []}');
    const why = await rejection(listProjects());
    expect(why).toBe(LIST_FAILURE);
    ownWords(why, 'projects.json holds');
  });

  it('4. adding or removing a project never writes over a projects.json it could not read, and says so in Tars\'s words (6)', async () => {
    const [atlas] = addedByHand('atlas');
    const unread = '["/half a list';
    fs.writeFileSync(projectsJson(), unread);
    const added = await call('fs:add-custom-project', atlas) as { success: boolean; error?: string };
    expect(added).toEqual({ success: false, error: READ_REFUSAL });
    ownWords(added.error, 'half a list');
    const removed = await call('fs:remove-custom-project', atlas) as { success: boolean; error?: string };
    expect(removed).toEqual({ success: false, error: READ_REFUSAL });
    expect(fs.readFileSync(projectsJson(), 'utf-8')).toBe(unread);
  });

  it('4. an empty projects.json is refused the same way, the file named (the Audit\'s N1)', async () => {
    const [atlas] = addedByHand('atlas');
    fs.writeFileSync(projectsJson(), '');
    const added = await call('fs:add-custom-project', atlas) as { success: boolean; error?: string };
    expect(added).toEqual({ success: false, error: READ_REFUSAL });
    expect(fs.readFileSync(projectsJson(), 'utf-8')).toBe('');
  });

  // A folder with no permission: Windows has no mode bits to take away, and root reads it anyway.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('6. a save that fails says so in Tars\'s words, the list as it was', async () => {
    const [atlas] = addedByHand('atlas');
    const beta = path.join(tmp, 'beta');
    fs.mkdirSync(beta);
    const before = fs.readFileSync(projectsJson(), 'utf-8');
    fs.chmodSync(path.dirname(projectsJson()), 0o555);
    try {
      const added = await call('fs:add-custom-project', beta) as { success: boolean; error?: string };
      expect(added).toEqual({ success: false, error: SAVE_REFUSAL });
      ownWords(added.error, atlas);
      expect(fs.readFileSync(projectsJson(), 'utf-8')).toBe(before);
    } finally {
      fs.chmodSync(path.dirname(projectsJson()), 0o755);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('1. rejects when ~/.claude/projects cannot be read, and 3. Brain\'s list names Claude\'s folder (6, 7)', async () => {
    addedByHand('atlas');
    fs.mkdirSync(claudeProjects(), { recursive: true });
    fs.chmodSync(claudeProjects(), 0o000);
    try {
      const why = await rejection(listProjects());
      expect(why).toBe(LIST_FAILURE);
      ownWords(why, 'EACCES');
      const brain = await call('memory:list-projects', []) as BrainAnswer;
      expect(brain.error).toBeNull();
      expect(brain.unreadable).toEqual(['claude']);
    } finally {
      fs.chmodSync(claudeProjects(), 0o755);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('5. the Brain still reads an agent\'s own project when ~/.claude/projects cannot be read', async () => {
    const project = path.join(tmp, 'atlas');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# atlas');
    agents.set('a1', { id: 'a1', projectPath: project });
    fs.mkdirSync(claudeProjects(), { recursive: true });
    fs.chmodSync(claudeProjects(), 0o000);
    try {
      const read = await call('fs:read-project-files', { paths: [project], relative: ['CLAUDE.md'] }) as { files: Record<string, string> };
      expect(read.files).toEqual({ [path.join(project, 'CLAUDE.md')]: '# atlas' });
    } finally {
      fs.chmodSync(claudeProjects(), 0o755);
    }
  });
});

describe('memory:list-projects', () => {
  /** A project folder of Claude Code's, with a MEMORY.md. */
  function claudeProject(name: string): void {
    const memory = path.join(claudeProjects(), name, 'memory');
    fs.mkdirSync(memory, { recursive: true });
    fs.writeFileSync(path.join(memory, 'MEMORY.md'), '# notes');
  }
  const claudeRows = (brain: BrainAnswer) => brain.projects.filter(p => p.provider === 'claude').map(p => p.id);

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('7. one CLI\'s folder it cannot read costs that CLI\'s rows only, and the answer names it', async () => {
    claudeProject('-work-atlas');
    const gemini = path.join(os.homedir(), '.gemini', 'projects');
    fs.mkdirSync(gemini, { recursive: true });
    fs.chmodSync(gemini, 0o000);
    try {
      const brain = await call('memory:list-projects', []) as BrainAnswer;
      expect(brain.error).toBeNull();
      expect(claudeRows(brain)).toEqual(['claude:-work-atlas']);
      expect(brain.unreadable).toEqual(['gemini']);
    } finally {
      fs.chmodSync(gemini, 0o755);
    }
  });

  it('7. a file where a CLI\'s folder should be costs that CLI\'s rows only, and the answer names it', async () => {
    claudeProject('-work-atlas');
    fs.mkdirSync(path.join(os.homedir(), '.grok'), { recursive: true });
    fs.writeFileSync(path.join(os.homedir(), '.grok', 'projects'), 'not a folder');
    const brain = await call('memory:list-projects', []) as BrainAnswer;
    expect(brain.error).toBeNull();
    expect(claudeRows(brain)).toEqual(['claude:-work-atlas']);
    expect(brain.unreadable).toEqual(['grok']);
  });

  it('7. every folder read: nothing named', async () => {
    claudeProject('-work-atlas');
    const brain = await call('memory:list-projects', []) as BrainAnswer;
    expect(brain).toMatchObject({ error: null, unreadable: [] });
    expect(claudeRows(brain)).toEqual(['claude:-work-atlas']);
  });
});
