import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { updateSharedJsonSync } from '../utils/shared-file';
import { trustsTooMuch } from '../utils/trust-too-much';

/**
 * The agent's folder trusted in agy's settings before its agy starts, as ensureProjectTrusted does for Claude Code
 * and ensureCodexProjectTrusted for codex.
 *
 * Measured on the real, signed-in agy 1.5.28 on 2026-12-11: started in a folder it does not trust, agy asks "Do you
 * trust the contents of this project?" (Yes, I trust this folder / No, exit) and does nothing until someone answers,
 * which nobody does in an agent's terminal: Tars holds its messages there (AGY_PICKER_FOOTER), and a task delegated to
 * a new agy agent in a new project waited for good. agy records the answer in ~/.gemini/antigravity-cli/settings.json,
 * `trustedWorkspaces`, a list of exact paths (mode 0600): a folder below a trusted one is asked about again.
 *
 * Under the folder's real path, the one agy starts in. A folder already listed is left as it is; a folder that would
 * trust every folder below it is refused (utils/trust-too-much.ts), and agy asks. A file that is not JSON, or whose
 * list is not a list, is the user's to mend: left untouched, and agy asks. The file is replaced whole (shared-file.ts),
 * so an agy starting meanwhile never reads half of it, and a new one is made 0600, as agy makes it.
 */
export function ensureAgyProjectTrusted(projectPath: string, home: string = os.homedir()): 'written' | 'already' | 'refused' | 'failed' {
  if (!projectPath || trustsTooMuch(projectPath, process.platform, home)) return 'refused';
  let real: string;
  try { real = fs.realpathSync(projectPath); } catch { return 'failed'; }
  const file = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
  type Settings = { trustedWorkspaces?: unknown; [key: string]: unknown };
  let found: 'already' | 'not-a-list' | undefined;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const outcome = updateSharedJsonSync<Settings>(file, settings => {
      const list = settings?.trustedWorkspaces;
      if (list !== undefined && !(Array.isArray(list) && list.every(item => typeof item === 'string'))) {
        found = 'not-a-list';
        return undefined;
      }
      if ((list as string[] | undefined)?.includes(real)) {
        found = 'already';
        return undefined;
      }
      return { ...settings, trustedWorkspaces: [...((list as string[] | undefined) ?? []), real] };
    });
    if (found === 'already') return 'already';
    if (outcome === 'written') return 'written';
    console.warn(found === 'not-a-list' || outcome === 'unreadable'
      ? `[agy] ${file} is not a settings file Tars can add a folder to: ${real} is not trusted there, and agy will ask`
      : `[agy] ${real} not trusted in ${file}: the file kept changing while Tars wrote it`);
    return 'failed';
  } catch (err) {
    console.warn(`[agy] ${real} not trusted in ${file}: it could not be read`, err instanceof Error ? err.message : err);
    return 'failed';
  }
}
