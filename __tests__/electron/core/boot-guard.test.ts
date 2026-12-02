import { describe, it, expect, beforeEach } from 'vitest';

/**
 * A boot step that throws before the API server starts no longer hangs every agent start (the root cause behind
 * #732, QA's D2 on #729).
 *
 * main.ts's whenReady callback notes the API phase 'starting', takes its boot steps, then calls initApiServer(). Every
 * agent start (the five `await apiListening()` callers) waits until the phase settles. A step that throws rejected the
 * whole callback: initApiServer never ran, the phase stayed 'starting', and every start waited forever, with no error.
 *
 * How the guard can fail, written before it (core/boot-guard.ts, core/api-listening.ts noteBootFailed):
 * G1. a step throws and the phase stays 'starting': a start waits forever;
 * G2. a start already waiting when the step throws keeps waiting (its waiter never woken);
 * G3. the refusal says "another process holds it" (NOT_LISTENING), which is false here;
 * G4. the refusal does not name the step, names an earlier one, or loses the error's own words;
 * G5. a message of several lines (a module not found, with its require stack) is carried whole;
 * G6. a thrown value that is not an Error (a string) makes the guard itself throw, or says nothing;
 * G7. the throw is swallowed: the boot's rejection, which the log and the error reports read, is gone;
 * G8. a throw after initApiServer, while the server still binds its port, is taken for a boot failure: starts are
 *     refused although the API comes up;
 * G9. a port given up by the server (phase 'failed', services/api-server.ts) now says the boot's sentence, or rejects,
 *     where it answered false and its callers said NOT_LISTENING;
 * G10. a boot that finishes is changed: the phase is the server's, as before.
 *
 * The steps themselves, and which of them can throw, are listed in STEPS below.
 */

import { noteApiPhase, apiListening, NOT_LISTENING } from '../../../electron/core/api-listening';
import { guardBoot } from '../../../electron/core/boot-guard';

const SAID = /^Tars did not finish starting: (.+) failed \((.+)\), so no agent starts until Tars is restarted$/;

/** Settles within the turn, or says it did not. */
async function settled<T>(p: Promise<T>): Promise<{ value?: T; error?: Error } | 'pending'> {
  const marker = Symbol('pending');
  const out = await Promise.race([
    p.then(value => ({ value }), (error: Error) => ({ error })),
    new Promise<typeof marker>(resolve => setTimeout(() => resolve(marker), 20)),
  ]);
  return out === marker ? 'pending' : out as { value?: T; error?: Error };
}

beforeEach(() => {
  // A new boot: what the last one left is forgotten.
  noteApiPhase('starting');
});

describe('the guard around the boot', () => {
  it('G1, G3, G4: a step that throws settles the phase, and every start is refused with the step and its error', async () => {
    const thrown = new Error("EACCES: permission denied, open '/home/u/.tars/agents.json'");
    await expect(guardBoot(async (boot) => {
      boot.at('making the data folder');
      boot.at('loading the agents');
      throw thrown;
    })).rejects.toBe(thrown);
    const answer = await settled(apiListening());
    expect(answer).not.toBe('pending');
    const error = (answer as { error?: Error }).error!;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(SAID);
    expect(error.message.match(SAID)![1]).toBe('loading the agents');
    expect(error.message.match(SAID)![2]).toBe("EACCES: permission denied, open '/home/u/.tars/agents.json'");
    expect(error.message).not.toContain(NOT_LISTENING);
    expect(error.message).not.toMatch(/another process/);
  });

  it('G2: a start already waiting is woken and refused', async () => {
    const waiting = apiListening();
    expect(await settled(waiting)).toBe('pending');
    await guardBoot(async (boot) => { boot.at('opening the window'); throw new Error('no display'); }).catch(() => {});
    const answer = await settled(waiting);
    expect(answer).not.toBe('pending');
    expect((answer as { error?: Error }).error?.message).toMatch(/^Tars did not finish starting: opening the window failed \(no display\)/);
  });

  it('G5: only the first line of a long message', async () => {
    const thrown = new Error("Cannot find module 'x.node'\nRequire stack:\n- /a/b.js\n- /a/c.js");
    await guardBoot(async (boot) => { boot.at('registering the handlers'); throw thrown; }).catch(() => {});
    const answer = await settled(apiListening());
    expect((answer as { error?: Error }).error?.message).toBe(
      "Tars did not finish starting: registering the handlers failed (Cannot find module 'x.node'), so no agent starts until Tars is restarted",
    );
  });

  it('G6: a thrown string is said too, and goes on as thrown', async () => {
    await expect(guardBoot(async (boot) => { boot.at('starting the relay'); throw 'boom'; })).rejects.toBe('boom');
    const answer = await settled(apiListening());
    expect((answer as { error?: Error }).error?.message).toMatch(/^Tars did not finish starting: starting the relay failed \(boom\)/);
  });

  it('G7: the boot still rejects with the very error, for the log and the error reports', async () => {
    const thrown = new TypeError('x is not a function');
    await expect(guardBoot(async (boot) => { boot.at('a step'); throw thrown; })).rejects.toBe(thrown);
  });

  it('G8: a throw once the API server was started is the server\'s to settle, not the boot\'s', async () => {
    const waiting = apiListening();
    await guardBoot(async (boot) => {
      boot.at('starting the API server');
      boot.apiStarted();
      throw new Error('a later step');
    }).catch(() => {});
    expect(await settled(waiting)).toBe('pending');
    noteApiPhase('listening');
    expect(await settled(waiting)).toEqual({ value: true });
    expect(await settled(apiListening())).toEqual({ value: true });
  });

  it('G9: a port given up still answers false, and its callers still say NOT_LISTENING', async () => {
    noteApiPhase('failed');
    expect(await settled(apiListening())).toEqual({ value: false });
  });

  it('G9: a port given up after a boot that failed on another start is not that boot\'s', async () => {
    await guardBoot(async (boot) => { boot.at('a step'); throw new Error('x'); }).catch(() => {});
    noteApiPhase('starting');
    noteApiPhase('failed');
    expect(await settled(apiListening())).toEqual({ value: false });
  });

  it('G10: a boot that finishes leaves the phase to the server', async () => {
    const waiting = apiListening();
    await expect(guardBoot(async (boot) => { boot.at('a step'); boot.apiStarted(); })).resolves.toBeUndefined();
    expect(await settled(waiting)).toBe('pending');
    noteApiPhase('listening');
    expect(await settled(waiting)).toEqual({ value: true });
  });
});
