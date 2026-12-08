import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { registerApiStateHandlers } from '../../../electron/handlers/api-state-handlers';

/**
 * The window reads the local API's state and can ask Tars to try its port again (the Audit's sign-off of the design
 * review's chapter 1, frame "the local API port is held": the window names the process holding it and offers Retry).
 *
 * How it can fail, written before the code:
 * I1. `localApi:state` is missing, or answers a copy without the holder, or a stale one.
 * I2. `localApi:retry` binds again while Tars already listens or still retries (two servers, two attempt budgets), or does
 *     nothing once Tars gave up.
 * I3. A change of state is not pushed to the window (`localApi:state-changed`): the banner would show a retry that ended.
 */

type State = { phase: string; holder: { pid: number | null; name: string | null; user: string | null } | null };

function harness(initial: State) {
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  const ipc = { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { handlers.set(ch, fn); } };
  let state = initial;
  const emitter = new EventEmitter();
  const retry = vi.fn(() => { state = { phase: 'starting', holder: null }; emitter.emit('state', state); });
  const sent: Array<[string, unknown]> = [];
  registerApiStateHandlers({
    ipc,
    getState: () => ({ ...state }),
    retry,
    subscribe: (fn) => { emitter.on('state', fn); },
    send: (channel, payload) => { sent.push([channel, payload]); },
  });
  return { handlers, retry, sent, emitter, set: (s: State) => { state = s; } };
}

describe('the local API state in the window', () => {
  it('I1. localApi:state answers the state with its holder', async () => {
    const h = harness({ phase: 'failed', holder: { pid: 4242, name: 'node', user: null } });
    expect(await h.handlers.get('localApi:state')!({})).toEqual({ phase: 'failed', holder: { pid: 4242, name: 'node', user: null } });
  });

  it('I2. localApi:retry binds again only once Tars gave up', async () => {
    const h = harness({ phase: 'listening', holder: null });
    expect(await h.handlers.get('localApi:retry')!({})).toEqual({ phase: 'listening', holder: null });
    h.set({ phase: 'retrying', holder: { pid: 1, name: 'x', user: null } });
    await h.handlers.get('localApi:retry')!({});
    expect(h.retry).not.toHaveBeenCalled();
    h.set({ phase: 'failed', holder: { pid: 1, name: 'x', user: null } });
    expect(await h.handlers.get('localApi:retry')!({})).toEqual({ phase: 'starting', holder: null });
    expect(h.retry).toHaveBeenCalledTimes(1);
  });

  it('I3. every change of state is pushed to the window', () => {
    const h = harness({ phase: 'starting', holder: null });
    const next = { phase: 'retrying', holder: { pid: 9, name: 'squat', user: null } };
    h.emitter.emit('state', next);
    expect(h.sent).toEqual([['localApi:state-changed', next]]);
  });
});
