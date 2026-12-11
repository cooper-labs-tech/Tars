/**
 * What every test file but the guard's own gets in place of electron/core/ipc.ts (ipc-passthrough.ts says why).
 * Here, not inside the mock's factory, so __tests__/electron/core/ipc-guard.test.ts can check that it exports what
 * core/ipc.ts exports (QA's N1 on #854): a name core/ipc.ts gains would otherwise be undefined in every handler's
 * test, and fail there for a reason that has nothing to do with the handler.
 */
export function ipcPassthrough(electron: unknown) {
  // Read at each use, not at load: a file whose mock of 'electron' has no
  // ipcMain (it never registers a channel) still loads a module that imports
  // this one, as it did before the guard. removeHandler, which only the
  // error-report bridge calls, answers nothing on a mock that lacks it.
  const ipcMain = new Proxy({}, {
    get(_target, name) {
      const real = (electron as { ipcMain: Record<PropertyKey, unknown> }).ipcMain;
      if (name === 'removeHandler' && typeof real.removeHandler !== 'function') return () => undefined;
      return real[name];
    },
  });
  return {
    ipcMain,
    trustAppRenderer: () => undefined,
    unguardedChannels: () => [],
  };
}
