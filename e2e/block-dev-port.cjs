/**
 * Preloaded into a sandboxed Tars's main process (NODE_OPTIONS --require) by
 * a spec that lets the main process pick the window's first page itself
 * (e2e/launch-on-home.spec.ts, test 1). With no DOROTHY_DEV_URL, a dev build
 * loads the default dev server, port 3000, and whatever answers there would
 * render inside the sandbox: a developer's `npm run electron:dev`, an agent's
 * `next dev`, with their page errors. Every request to port 3000 is cancelled
 * here instead, before the app's own code runs, so the window keeps the
 * address it was given and loads nothing from it. The spec reads the address,
 * and `globalThis.__blockedDevPort`, what was cancelled.
 *
 * A NODE_OPTIONS preload runs before Electron has registered its `electron`
 * module, so the block is armed on the first module load that can see it: the
 * app's main script (or whatever requires `electron` first), before any of
 * its code runs. Its `ready` listener is then the first one, ahead of the
 * app's own and of Playwright's hold on that event.
 *
 * Child processes inherit NODE_OPTIONS: in anything but Electron's main
 * process (a node CLI, an MCP server, ELECTRON_RUN_AS_NODE) this does nothing.
 */
if (process.versions.electron && process.type === 'browser') {
  const Module = process.getBuiltinModule('node:module');
  const load = Module._load;
  globalThis.__blockedDevPort = [];

  const arm = (electron) => {
    electron.app.once('ready', () => {
      electron.session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://localhost:3000/*', 'http://127.0.0.1:3000/*', 'http://[::1]:3000/*'] },
        (details, callback) => {
          globalThis.__blockedDevPort.push(details.url);
          callback({ cancel: true });
        },
      );
    });
  };

  Module._load = function (request, parent, isMain) {
    if (isMain || request === 'electron') {
      const electron = load.call(this, 'electron', parent, false);
      if (electron && electron.app) {
        Module._load = load;
        arm(electron);
      }
    }
    return load.apply(this, arguments);
  };
}
