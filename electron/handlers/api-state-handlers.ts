/**
 * The local API's state in the window, and its Retry (the Audit's sign-off of the design review's chapter 1, frame
 * "the local API port is held"): `localApi:state` answers the state with the process holding the port, `localApi:retry` binds
 * again once Tars gave the port up and only then, and every change is pushed as `localApi:state-changed`. Its failures:
 * __tests__/electron/handlers/api-state-handlers.test.ts.
 */

export interface ApiStateHandlerDeps {
  ipc: { handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void };
  /** services/api-server.ts getApiServerState. */
  getState: () => { phase: string };
  /** Starts the API server again (main.ts initApiServer); called only once it gave up. */
  retry: () => void;
  subscribe: (listener: (state: unknown) => void) => void;
  send: (channel: string, payload: unknown) => void;
}

export function registerApiStateHandlers(deps: ApiStateHandlerDeps): void {
  deps.ipc.handle('localApi:state', () => deps.getState());
  deps.ipc.handle('localApi:retry', () => {
    if (deps.getState().phase === 'failed') deps.retry();
    return deps.getState();
  });
  deps.subscribe((state) => deps.send('localApi:state-changed', state));
}
