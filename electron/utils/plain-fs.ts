import * as nodeFs from 'fs';

/**
 * Node's own fs, without Electron's archive support: what every walk of a
 * folder Tars does not own reads it with.
 *
 * In Electron's main process, `fs` reads a file named *.asar as a folder. One
 * stat of it opens it as an archive, and Electron keeps every archive it opened
 * open until the process ends. Measured on 10/12/2026 on the owner's Mac: the
 * running Tars 2.0.6 held eleven archives an agent's copies left in its
 * temporary folder, 2.2 GB deleted and still in use until Tars quit:
 * - the app.asar of three packaged Tars copies;
 * - Hermes's archives;
 * - Electron's default_app.asar.
 *
 * The hourly retention of those folders had lstated them (agent-tmp.ts). The
 * same reading made diskUsage count a packaged copy at 0 bytes, and hid an
 * archive from the Vault's project files, as a folder. __tests__/electron/
 * asar-walk.test.ts lists the walkers that take this fs, and why the others
 * need not.
 *
 * `original-fs` is Electron's name for Node's fs without that support
 * (electron.d.ts). Outside Electron (the tests, an MCP server, a script) there
 * is no such module, and `fs` has no archive support there anyway. Nothing
 * inside Tars's own app.asar can be read through it: a module that reads its
 * own resources keeps `fs`.
 */
export const plainFs: typeof nodeFs = process.versions.electron
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  ? (require('original-fs') as typeof nodeFs)
  : nodeFs;
