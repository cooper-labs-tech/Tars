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
 *    over-corrected, the launcher's own answer loses its words. Or the cause follows a second colon, after the one the
 *    clause comes after ("...: its CLI could not be started: the system did not allow it"), where it belongs in
 *    parentheses ("its CLI could not be started (the system did not allow it)"). That last one written after the
 *    code, on the Audit's N1 on #846.
 * 3. A command Windows cannot launch (platform/launch.ts, LaunchError): its sentence is Tars's own, yet answerError
 *    takes it for a fault, so the window's start answers "Tars could not start the agent." and loses why, and an error
 *    report is made for a configuration. It must pass word for word, logged at warn.
 *
 * Planted: the launcher, answering or throwing as each case says; an error as the system throws it, its message
 * naming a file under ~/.tars-private.
 */

const h = vi.hoisted(() => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-launch-fails-'));
  return {
    tmp,
    AGENTS_FILE: path.join(tmp, 'agents.json'),
    launch: (async () => ({ success: true })) as (id: string) => Promise<{ success: boolean; error?: string }>,
  };
});

vi.mock('../../../electron/constants', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), DATA_DIR: h.tmp, AGENTS_FILE: h.AGENTS_FILE,
}));
vi.mock('electron', () => ({
  app: { getPath: () => h.tmp, getAppPath: () => h.tmp, getVersion: () => '2.0.6', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined, on: () => undefined },
  Notification: vi.fn(),
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));
vi.mock('../../../electron/core/agent-launch', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  launchAgent: (id: string) => h.launch(id),
}));

import type { AgentStatus } from '../../../electron/types';
import { wakeAgent } from '../../../electron/core/agent-asleep';
import { restartAgent, resetAgentRestarts } from '../../../electron/core/agent-restart';
import { agents } from '../../../electron/core/agent-manager';
import { NoTerminalLeft } from '../../../electron/core/pty-pool';
import { toLaunch, LaunchError } from '../../../electron/platform/launch';
import { answerError } from '../../../electron/utils/answer-error';

const SECRET_FILE = path.join(os.homedir(), '.tars-private', 'api-token');
/** An error as the system throws it, on a file under the home. */
const planted = () => Object.assign(new Error(`EACCES: permission denied, open '${SECRET_FILE}'`), {
  code: 'EACCES', errno: -13, syscall: 'open', path: SECRET_FILE,
});
const DENIED = 'the system did not allow it';

/** A command Windows cannot launch without a shell: toLaunch's own refusal. */
function launchRefused(): LaunchError {
  try {
    toLaunch('claude $(whoami)', 'C:\\work', {}, 'win32');
  } catch (thrown) {
    return thrown as LaunchError;
  }
  throw new Error('toLaunch took a command with an expansion');
}
const full = () => new NoTerminalLeft({ inUse: 511, max: 511, tars: 505 }, 'darwin');

let n = 0;
function agent(status: AgentStatus['status']): AgentStatus {
  n += 1;
  const a = {
    id: `a-${n}`, name: 'Build Worker', status, provider: 'claude', projectPath: path.join(h.tmp, 'project'),
    skills: [], output: [], lastActivity: '', resumableSessionId: '11111111-2222-3333-4444-555555555555',
  } as AgentStatus;
  agents.set(a.id, a);
  return a;
}

let errored: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetAgentRestarts();
  errored = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  agents.clear();
});

describe('a wake whose launch fails', () => {
  it("1. a wake whose launch throws: Tars's sentence and the cause in words, the error logged whole", async () => {
    const err = planted();
    h.launch = async () => { throw err; };
    expect(await wakeAgent(agent('asleep'), 'you', 'wake')).toEqual({ success: false, error: `Tars could not wake Build Worker: ${DENIED}.` });
    expect(errored.mock.calls.flat()).toContain(err);
  });

  it("1. a launch's own refusal, a full machine and the launcher's answer keep their words", async () => {
    for (const thrown of [launchRefused(), full()]) {
      h.launch = async () => { throw thrown; };
      expect(await wakeAgent(agent('asleep'), 'you', 'wake')).toEqual({ success: false, error: thrown.message });
    }
    h.launch = async () => ({ success: false, error: 'its folder is gone' });
    expect(await wakeAgent(agent('asleep'), 'you', 'wake')).toEqual({ success: false, error: 'its folder is gone' });
    expect(errored).not.toHaveBeenCalled();
  });
});

describe('a restart whose launch fails', () => {
  it("2. a restart whose launch throws: the agent's error and the answer say the cause in words, in parentheses", async () => {
    const err = planted();
    h.launch = async () => { throw err; };
    const a = agent('idle');
    const why = `its CLI could not be started (${DENIED})`;
    expect(await restartAgent(a.id)).toEqual({ success: false, error: why });
    expect(a.error).toBe(`The restart asked for did not start the agent again: ${why}`);
    expect(errored.mock.calls.flat()).toContain(err);
  });

  it("2. the launcher's own answer keeps its words", async () => {
    h.launch = async () => ({ success: false, error: 'its folder is gone' });
    const a = agent('idle');
    expect(await restartAgent(a.id)).toEqual({ success: false, error: 'its folder is gone' });
    expect(a.error).toBe('The restart asked for did not start the agent again: its folder is gone');
  });
});

describe('a command Windows cannot launch', () => {
  it('3. a command Windows cannot launch: its sentence, word for word, as a refusal', () => {
    const refused = launchRefused();
    expect(refused.reason).toBe('command-grammar');
    expect(refused.message).toMatch(/^The CLI command cannot be launched without a shell: /);
    expect(answerError('start', refused, 'Tars could not start the agent.')).toEqual({ error: refused.message });
    expect(errored).not.toHaveBeenCalled();
  });
});
