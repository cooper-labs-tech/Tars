import { ipcMain } from 'electron';
import * as os from 'os';
import type * as pty from 'node-pty';
import { v4 as uuidv4 } from 'uuid';
import type { AppSettings } from '../types';
import { spawnPty } from '../core/pty-spawn';
import { killPty } from '../core/pty-kill';
import { pluginPtyProcesses } from '../core/pty-manager';
import { refuseWhileQuitting } from '../core/quit-state';
import { resolveCliBinary, withPath } from '../platform';
import { broadcastToAllWindows } from '../utils/broadcast';
import { buildFullPath } from '../utils/path-builder';
import { cliPathDirs } from '../utils/cli-path-dirs';
import { createGithubRepository, ghState, type ProjectGitOptions } from '../services/project-git';

/**
 * GitHub without leaving Tars, for the first run (FRO-870, the owner's 2.0.8): until then "No remote" and "The GitHub
 * CLI is not signed in" were text that sent the user to a shell.
 *
 * - Signing in: `gh auth login --web` in a Tars terminal, as Claude's sign-in runs `claude auth login` in one
 *   (claude-accounts-handlers.ts): the window shows it and types into it (its one-time code, its Enter), and its end
 *   says what `gh auth status` says then. The terminal is one of the plugin terminals, which the quit ends.
 * - Publishing: a private repository, `gh repo create <folder> --private --source . --push`, by argv
 *   (services/project-git.ts createGithubRepository), for one of Tars's projects only.
 *
 * The gh run is the one Settings names (CLI paths), else gh on Tars's PATH. IPC only: no agent's token reaches these,
 * and none has an API route, so only the user, in the window, signs in or publishes.
 */

export const GITHUB_CHANNELS = [
  'github:status',
  'github:login-start',
  'github:login-write',
  'github:login-resize',
  'github:login-kill',
  'github:create-repository',
] as const;

/** What gh is told to do to sign in: in the browser, on github.com, git over https with gh's own credentials. */
export const GH_LOGIN_ARGS = ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'] as const;

export interface GithubHandlerDeps {
  getAppSettings: () => AppSettings;
  /** Whether the folder is one of Tars's projects (projects.json, or an agent's project). */
  isProject: (projectPath: string) => boolean;
}

/** The gh Tars runs and the environment it runs in: Settings' path first on the PATH, as every CLI of Tars's. */
export function ghRun(settings: AppSettings): Pick<ProjectGitOptions, 'gh' | 'env'> {
  const cliPaths = settings.cliPaths as Record<string, unknown> | undefined;
  const gh = typeof cliPaths?.gh === 'string' && cliPaths.gh.trim() ? cliPaths.gh.trim() : 'gh';
  return { gh, env: { PATH: buildFullPath(cliPathDirs(cliPaths)) } };
}

type Result<T extends object = object> = ({ success: true } & T) | { success: false; error: string };
const failure = (err: unknown): { success: false; error: string } => ({ success: false, error: err instanceof Error ? err.message : String(err) });

export function registerGithubHandlers(deps: GithubHandlerDeps): void {
  /** The sign-in terminals this file started: only those are written to, resized or ended through its channels. */
  const logins = new Set<string>();

  ipcMain.handle('github:status', async () => ghState(ghRun(deps.getAppSettings())));

  ipcMain.handle('github:login-start', async (_e, p: unknown): Promise<Result<{ ptyId: string }>> => {
    try {
      const { cols, rows } = (p ?? {}) as { cols?: unknown; rows?: unknown };
      const run = ghRun(deps.getAppSettings());
      const env = withPath({ ...process.env }, run.env?.PATH ?? buildFullPath(), process.platform) as Record<string, string>;
      const binary = resolveCliBinary(run.gh ?? 'gh', env, process.platform);
      if (!binary.ok) throw new Error(`The GitHub CLI is not installed, or not where Tars looks for it (${binary.detail})`);
      // One sign-in at a time: a second start ends the first.
      for (const id of logins) {
        const term = pluginPtyProcesses.get(id);
        if (term) killPty(term);
        pluginPtyProcesses.delete(id);
        logins.delete(id);
      }
      refuseWhileQuitting('GitHub sign-in terminal');
      const ptyId = uuidv4();
      let term: pty.IPty;
      try {
        term = spawnPty(binary.file, [...binary.prefixArgs, ...GH_LOGIN_ARGS], {
          name: 'xterm-256color',
          cols: typeof cols === 'number' && cols > 0 ? cols : 100,
          rows: typeof rows === 'number' && rows > 0 ? rows : 30,
          cwd: os.homedir(),
          env,
        });
      } catch (err) {
        throw new Error(`The GitHub sign-in could not start: ${err instanceof Error ? err.message : String(err)}`);
      }
      pluginPtyProcesses.set(ptyId, term);
      logins.add(ptyId);
      term.onData(data => broadcastToAllWindows('github:login-data', { ptyId, data }));
      term.onExit(({ exitCode }) => {
        pluginPtyProcesses.delete(ptyId);
        logins.delete(ptyId);
        // What gh says now, whatever the terminal's end: the window shows that, not the exit code.
        void ghState(ghRun(deps.getAppSettings())).then(
          gh => broadcastToAllWindows('github:login-exit', { ptyId, exitCode, gh }),
          err => broadcastToAllWindows('github:login-exit', { ptyId, exitCode, gh: { installed: true, signedIn: null, account: null, error: String(err) } }),
        );
      });
      return { success: true, ptyId };
    } catch (err) {
      return failure(err);
    }
  });

  const loginTerm = (ptyId: unknown): pty.IPty | undefined =>
    (typeof ptyId === 'string' && logins.has(ptyId) ? pluginPtyProcesses.get(ptyId) : undefined);

  ipcMain.handle('github:login-write', async (_e, p: unknown): Promise<Result> => {
    const { ptyId, data } = (p ?? {}) as { ptyId?: unknown; data?: unknown };
    const term = loginTerm(ptyId);
    if (!term || typeof data !== 'string') return { success: false, error: 'There is no such sign-in terminal.' };
    term.write(data);
    return { success: true };
  });

  ipcMain.handle('github:login-resize', async (_e, p: unknown): Promise<Result> => {
    const { ptyId, cols, rows } = (p ?? {}) as { ptyId?: unknown; cols?: unknown; rows?: unknown };
    const term = loginTerm(ptyId);
    if (!term || typeof cols !== 'number' || typeof rows !== 'number' || cols < 1 || rows < 1) {
      return { success: false, error: 'There is no such sign-in terminal.' };
    }
    term.resize(cols, rows);
    return { success: true };
  });

  ipcMain.handle('github:login-kill', async (_e, p: unknown): Promise<Result> => {
    const { ptyId } = (p ?? {}) as { ptyId?: unknown };
    const term = loginTerm(ptyId);
    if (!term) return { success: false, error: 'There is no such sign-in terminal.' };
    killPty(term);
    pluginPtyProcesses.delete(ptyId as string);
    logins.delete(ptyId as string);
    return { success: true };
  });

  ipcMain.handle('github:create-repository', async (_e, projectPath: unknown) =>
    createGithubRepository(typeof projectPath === 'string' ? projectPath : '', { isProject: deps.isProject, ...ghRun(deps.getAppSettings()) }));
}
