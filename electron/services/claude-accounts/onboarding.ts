import * as os from 'os';
import * as path from 'path';
import { updateSharedJsonSync } from '../../utils/shared-file';

/**
 * Claude Code's onboarding marked done for account 1 (~/.claude.json), once Claude Code says it is signed in
 * (FRO-871, the owner's 2.0.8). Accounts 2 and later have it from their folders' provisioning (provision.ts).
 *
 * Measured on claude 2.1.345 in throwaway HOMEs (reports/fro-871-onboarding in the project folder): signed in and
 * without hasCompletedOnboarding, each new terminal shows the theme picker, then the security notes, each waiting for
 * Enter, before the trust screen Tars already pre-writes (core/agent-manager.ts ensureProjectTrusted); with it, the
 * prompt at once. Signed OUT with it, Claude Code skips its login choice and opens on a prompt that says "Not logged
 * in · run /login": so only a signed-in answer writes it. Nothing else is written: the theme stays Claude Code's
 * default, and the bypass warning is the user's to accept.
 *
 * Through updateSharedJsonSync, as every write of this file Claude Code rewrites all the time: never in place, never
 * when it already says true, never over a file that does not parse, owner-only when made.
 */
export type OnboardingOutcome = 'written' | 'already' | 'unreadable' | 'busy' | 'signed-out';

export function markOnboardingDone(signedIn: boolean | null, home: string = os.homedir()): OnboardingOutcome {
  if (signedIn !== true) return 'signed-out';
  const outcome = updateSharedJsonSync<Record<string, unknown>>(path.join(home, '.claude.json'), current => {
    if (current?.hasCompletedOnboarding === true) return undefined;
    return { ...(current ?? {}), hasCompletedOnboarding: true };
  }, { createMode: 0o600 });
  if (outcome === 'written') console.log('[claude-accounts] Claude Code is signed in: its onboarding marked done in ~/.claude.json');
  if (outcome === 'unchanged') return 'already';
  // 'refused' (what would be written did not parse once written): the file was put back, as when it kept changing.
  return outcome === 'refused' ? 'busy' : outcome;
}
