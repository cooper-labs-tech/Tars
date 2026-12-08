import { vi } from 'vitest';

/**
 * Every app IPC channel is registered through electron/core/ipc.ts, whose
 * guard refuses any sender but the main window's and the tray panel's top
 * frame (M1 of the artifacts plan). A handler's own test calls the listener it
 * captured with a fake event that has no frame, which the guard refuses, as it
 * should a real one.
 *
 * So, for every test file, core/ipc.ts is passed through: its `ipcMain` is
 * whatever the file's own mock of 'electron' gives, as it was before the
 * guard, and trusting a window does nothing. The guard itself is tested where
 * it is the unit under test (__tests__/electron/core/ipc-guard.test.ts and
 * __tests__/electron/services/error-report-ipc-guard.test.ts), which call
 * vi.unmock on it; and e2e/ipc-sender-guard.spec.ts proves it in the real app.
 */
vi.mock('../../electron/core/ipc', async () => {
  const { ipcMain } = await import('electron');
  return {
    ipcMain,
    trustAppRenderer: () => undefined,
    unguardedChannels: () => [],
  };
});
