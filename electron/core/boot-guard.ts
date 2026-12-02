import * as os from 'os';
import { noteBootFailed } from './api-listening';
import { reportedWords } from '../services/error-reports/report';

/**
 * Main's boot, from noteApiPhase('starting') to initApiServer (main.ts's whenReady callback). Every agent start waits
 * for the API phase to settle (core/api-listening.ts), and a step that threw rejected the whole callback: initApiServer
 * never ran, the phase stayed 'starting', and every start waited forever with no error (#732, QA's D2 on #729).
 *
 * The boot names each step as it reaches it (boot.at). The first that throws settles the phase, through noteBootFailed,
 * with a sentence naming that step and its error, which every start is then refused with; the throw goes on, as before,
 * to the log and the error reports (core/uncaught-guard.ts), and before the window opens Tars still quits on it. Once
 * initApiServer has run (boot.apiStarted), the server settles the phase itself, and a later throw is not the boot's.
 * The steps, and which can throw, are listed in __tests__/electron/core/boot-guard.test.ts.
 */

export interface BootSteps {
  /** The step the boot takes next, in a few words a person reads: "loading the chats". */
  at(step: string): void;
  /** initApiServer has run: from here the API server settles the phase. */
  apiStarted(): void;
}

export async function guardBoot(body: (boot: BootSteps) => Promise<void>): Promise<void> {
  let step = 'its first step';
  let serverStarted = false;
  try {
    await body({ at: (next) => { step = next; }, apiStarted: () => { serverStarted = true; } });
  } catch (err) {
    if (!serverStarted) noteBootFailed(bootFailedSentence(step, err));
    throw err;
  }
}

/**
 * What a start is refused with: the step, the first line of its error, and what it takes. The error's words as a report
 * sends them (reportedWords): the bots echo a refused start to Slack and Discord (the Audit's C1 on #734).
 */
function bootFailedSentence(step: string, err: unknown): string {
  const why = reportedWords((err instanceof Error ? err.message : String(err)).split('\n')[0], { home: os.homedir(), host: os.hostname() });
  return `Tars did not finish starting: ${step} failed (${why}), so no agent starts until Tars is restarted`;
}
