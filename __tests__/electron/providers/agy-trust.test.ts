import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * An agy agent's folder is trusted before its agy starts, as Claude Code's is (ensureProjectTrusted) and codex's
 * (ensureCodexProjectTrusted).
 *
 * Measured on the real, signed-in agy 1.5.28 on 2026-12-11 (the project's reports/antigravity/MEASURE-REAL.md): started
 * in a folder it does not trust, agy draws "Accessing workspace: <folder> / Do you trust the contents of this project?
 * Antigravity CLI requires permission to read, edit, and execute files here. > Yes, I trust this folder / No, exit /
 * ↑/↓ Navigate · enter Confirm", and does nothing until someone answers, which nobody does in an agent's terminal:
 * Tars holds its messages there (AGY_PICKER_FOOTER), and a task delegated to a new agy agent in a new project waits
 * for good. The trust is recorded in ~/.gemini/antigravity-cli/settings.json, `trustedWorkspaces`, by exact path
 * (mode 0600): a folder below a trusted one is asked about again (the owner's home was trusted, its subfolder asked).
 *
 * The ways it fails:
 * 1. The folder not trusted, or under another spelling of its path than agy's own (on macOS /var is /private/var):
 *    the dialog again.
 * 2. The rest of the file lost (another key, the user's own folders), or a new file readable by others.
 * 3. A folder that would trust every folder below it (the home folder, /), as ensureProjectTrusted refuses.
 * 4. A file that is not JSON, or whose `trustedWorkspaces` is not a list, replaced: the user's choices lost. Left as
 *    it is, and agy asks.
 * 5. The folder written again at every launch.
 * 6. An agy agent's terminal started without its folder trusted (spawnAgentPty), or another CLI's folder trusted in
 *    agy's file.
 */

vi.mock('node-pty', () => ({
  spawn: vi.fn(() => ({ pid: 4242, process: 'agy', write: vi.fn(), kill: vi.fn(), resize: vi.fn(), onData: vi.fn(() => ({ dispose() {} })), onExit: vi.fn(() => ({ dispose() {} })) })),
}));
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() }, BrowserWindow: { getAllWindows: () => [] } }));

import { ensureAgyProjectTrusted } from '../../../electron/providers/agy-trust';
import { spawnAgentPty } from '../../../electron/core/agent-pty';

let home: string;
let project: string;
const settingsFile = () => path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
const read = () => JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-agy-trust-'));
  project = path.join(home, 'projects', 'demo');
  fs.mkdirSync(project, { recursive: true });
});

describe("an agy agent's folder", () => {
  it('1, 2. is trusted under its real path, in a new file only its user reads', () => {
    expect(ensureAgyProjectTrusted(project, home)).toBe('written');
    expect(read().trustedWorkspaces).toEqual([fs.realpathSync(project)]);
    if (process.platform !== 'win32') expect(fs.statSync(settingsFile()).mode & 0o777).toBe(0o600);
  });

  it('2. keeps the rest of the file: other keys, the folders the user trusted', () => {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify({ trustedWorkspaces: ['/Users/someone/work'], other: { a: 1 } }, null, 2) + '\n', { mode: 0o600 });
    expect(ensureAgyProjectTrusted(project, home)).toBe('written');
    expect(read()).toEqual({ trustedWorkspaces: ['/Users/someone/work', fs.realpathSync(project)], other: { a: 1 } });
  });

  it('5. is written once: a second launch finds it there and writes nothing', () => {
    expect(ensureAgyProjectTrusted(project, home)).toBe('written');
    const before = fs.readFileSync(settingsFile(), 'utf8');
    expect(ensureAgyProjectTrusted(project, home)).toBe('already');
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe(before);
  });

  it('3. is refused when it would trust every folder below it: the home folder, the root', () => {
    expect(ensureAgyProjectTrusted(home, home)).toBe('refused');
    expect(ensureAgyProjectTrusted(path.parse(home).root, home)).toBe('refused');
    expect(fs.existsSync(settingsFile())).toBe(false);
  });

  it('4. leaves a file that is not JSON, or whose list is not a list, as it is', () => {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), '{ not json', { mode: 0o600 });
    expect(ensureAgyProjectTrusted(project, home)).toBe('failed');
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe('{ not json');
    fs.writeFileSync(settingsFile(), JSON.stringify({ trustedWorkspaces: 'everything' }), { mode: 0o600 });
    expect(ensureAgyProjectTrusted(project, home)).toBe('failed');
    expect(read()).toEqual({ trustedWorkspaces: 'everything' });
  });
});

describe('the terminal of an agy agent (6)', () => {
  it('is opened with its folder trusted in agy\'s file, and another CLI\'s is not', () => {
    const own = fs.mkdtempSync(path.join(os.homedir(), 'agy-spawn-'));
    const other = fs.mkdtempSync(path.join(os.homedir(), 'grok-spawn-'));
    const file = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
    spawnAgentPty({ binaryName: 'grok', shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: other, cols: 80, rows: 24, env: { CLAUDE_AGENT_ID: 'gk' } });
    spawnAgentPty({ binaryName: 'agy', shell: '/bin/bash', args: ['-l'], runsCommand: false, cwd: own, cols: 80, rows: 24, env: { CLAUDE_AGENT_ID: 'ag' } });
    const trusted = (JSON.parse(fs.readFileSync(file, 'utf8')) as { trustedWorkspaces: string[] }).trustedWorkspaces;
    expect(trusted).toContain(fs.realpathSync(own));
    expect(trusted).not.toContain(fs.realpathSync(other));
  });
});
