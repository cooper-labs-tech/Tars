import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A launch that fails: what the window, the agent's card and an agent asking read, in Tars's words (answerError,
 * electron/utils/answer-error.ts), never the error's own text, and the error in the log.
 *
 * How it fails, written before the code:
 * 1. A wake whose launch throws (core/agent-asleep.ts, wakeAgent: the window's wake, a key typed into the pane): the
 *    answer is the error's own text (a path under the home, a code, node-pty's words), where Tars's sentence and the
 *    cause in words must be, and nothing logs it. Or, over-corrected, a launch's own refusal (a command Windows cannot
 *    launch, a full machine) or the launcher's own answer loses its words.
 * 2. A restart whose launch throws (core/agent-restart.ts, restartNow: a restart asked for, or one for new settings):
 *    the agent's error, on its card and read by wait_for_agent, and the restart's answer carry the error's text. Or,
 *    over-corrected, the launcher's own answer loses its words.
 * 3. A command Windows cannot launch (platform/launch.ts, LaunchError): its sentence is Tars's own, yet answerError
 *    takes it for a fault, so the window's start answers "Tars could not start the agent." and loses why, and an error
 *    report is made for a configuration. It must pass word for word, logged at warn.
 *
 * Planted: the launcher, answering or throwing as each case says; an error as the system throws it, its message
 * naming a file under ~/.tars-private.
 */

it.todo('1. a wake whose launch throws: Tars\'s sentence and the cause in words, the error logged whole');
it.todo('1. a launch\'s own refusal, a full machine and the launcher\'s answer keep their words');
it.todo('2. a restart whose launch throws: the agent\'s error and the answer say the cause in words');
it.todo('2. the launcher\'s own answer keeps its words');
it.todo('3. a command Windows cannot launch: its sentence, word for word, as a refusal');
