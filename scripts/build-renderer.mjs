#!/usr/bin/env node
/**
 * `npm run build:renderer`: the renderer as a static export, for packaging. It
 * replaces this, which neither cmd.exe nor PowerShell can run (and whose
 * `bash`, on Windows, is WSL's):
 *
 *   set -e
 *   rm -rf .next out
 *   mv src/app/api src/app/_api_backup
 *   mv src/app/icon.tsx src/app/_icon_backup.tsx 2>/dev/null || true
 *   trap "mv src/app/_api_backup src/app/api; mv src/app/_icon_backup.tsx src/app/icon.tsx" EXIT
 *   ELECTRON_BUILD=1 next build
 *
 * next.config.ts switches to `output: 'export'` under ELECTRON_BUILD=1, and a
 * static export can hold neither route handlers nor a dynamic icon: both wait
 * aside while next build runs, and come back however it ends. The same steps,
 * in the same order, and the same exit code: next build's own, or, when a
 * signal stopped it, death by that same signal. Where it does more than the
 * shell did, it is where the shell lost work without a word:
 *   - an interrupted build (Ctrl+C, SIGTERM, a closed terminal) puts them back
 *     only once next build has stopped, and on POSIX a signal sent to this
 *     process alone is passed on to next build, which the shell left running.
 *     On Windows a next build the Ctrl+C did not reach, started just after it
 *     was pressed, is stopped with its workers if it has not stopped by itself
 *     5 s later;
 *   - a backup left by a build killed outright (SIGKILL: nothing can put it
 *     back) stops the build before anything moves. The shell moved
 *     src/app/api inside it;
 *   - a restore that fails is reported and fails the build. The shell's mv
 *     nested the folder or failed silently, and exited 0.
 *
 * It also takes the renderer's module graph, which the third-party list
 * (scripts/third-party/) reads the export's packages from. The graph is the
 * export build's own: next build runs with --analyze, which saves Turbopack's
 * graph of that very compile under .next, and right after it, with the routes
 * and the icon still aside, `next analyze export` writes that snapshot into
 * build/third-party/renderer-graph.jsonl. Not a separate `next analyze`: it
 * compiles again, and its chunks get other names (06/12: 1 of the 64 chunks
 * out/ shipped was in its graph). .next is removed before the build, so the
 * only snapshot there is this build's. A failed build takes none, an earlier
 * graph is removed first, and a failed graph run fails the command and leaves
 * no file.
 *
 * Even this graph names the chunks before their final names (06/12: 63 of the
 * 64 out/ ships under other names), so nothing can tie it to out/ chunk by
 * chunk. It is tied by construction, and the construction is checked: Next's
 * snapshot history must hold this build's snapshot alone, the export must say
 * it is that snapshot, and out/ must be the same, byte for byte, before and
 * after it. Then build/third-party/renderer-graph.json stamps the graph: how
 * next build ran, the snapshot, out/'s digest and the graph file's sha256,
 * which the third-party list checks against the out/ it packs and the graph
 * it reads.
 *
 * Tested in __tests__/scripts/build-renderer.test.ts.
 */

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDigest } from './third-party/licences.mjs';

/** What a static export cannot hold, and where it waits during the build. A checkout may have no icon. */
const ASIDE = [
  { from: 'src/app/api', to: 'src/app/_api_backup', required: true },
  { from: 'src/app/icon.tsx', to: 'src/app/_icon_backup.tsx', required: false },
];

const RECOVER = 'OPERATIONS.md, "Build the renderer for packaging", says how to put things back by hand';

const log = message => process.stderr.write(`build:renderer: ${message}\n`);

/** How long next build has, on Windows, to stop by itself after a Ctrl+C before it is stopped. */
const WINDOWS_GRACE_MS = 5_000;

/**
 * Ends `pid` and every process under it, on Windows: child.kill would be a
 * TerminateProcess of next build alone, which leaves its workers running.
 * taskkill by its full path, under a SystemRoot that is a real folder.
 */
function endTree(pid) {
  const root = process.env.SystemRoot;
  const windows = root && path.win32.isAbsolute(root) ? root : 'C:\\Windows';
  execFile(path.win32.join(windows, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, err => {
    if (err) log(`could not stop next build (${err.message}): it may still be running`);
  });
}

/** `next build`, as `npm run` would start it: this checkout's next, by the node running this script. */
export function nextBuild() {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve('next/package.json');
  const { bin } = require(manifest);
  return { command: process.execPath, args: [path.join(path.dirname(manifest), typeof bin === 'string' ? bin : bin.next), 'build'] };
}

/** Where the renderer's module graph goes, from the checkout's root. */
export const GRAPH_FILE = path.join('build', 'third-party', 'renderer-graph.jsonl');
/** Its stamp: how next build ran, which snapshot the graph is, the digest of the out/ that build wrote, and the graph's sha256. */
export const GRAPH_STAMP = path.join('build', 'third-party', 'renderer-graph.json');
/** Next's index of the analyzer's snapshots, latest first, which `next analyze export` reads. */
const SNAPSHOT_HISTORY = path.join('.next', 'diagnostics', 'analyze', 'history', 'history.json');

/** The snapshot an exported graph says it is: its first record, the meta, names it. */
function graphSnapshot(file) {
  const first = fs.readFileSync(file, 'utf8').split('\n', 1)[0];
  try {
    return JSON.parse(first).snapshot_name ?? '(none)';
  } catch {
    return '(none)';
  }
}

/** The graph by default: this checkout's next, exporting the snapshot the build saved (the latest, and the only one). */
export function nextGraph() {
  const { command, args: [bin] } = nextBuild();
  return { export: { command, args: [bin, 'analyze', 'export'] } };
}

/**
 * Moves the routes and the icon aside, runs `build` in `root` with
 * ELECTRON_BUILD=1, and puts them back. With a `graph`, the build runs with
 * --analyze and the graph's export follows it. Resolves to how the build
 * ended, `{ code, signal }`, as a child process reports it.
 */
export async function buildRenderer({ root = process.cwd(), build = nextBuild(), graph = null, platform = process.platform } = {}) {
  const at = file => path.join(root, file);
  let child;

  // Caught from the start, so that nothing kills this process between a move
  // and its restore. On POSIX a signal can be meant for this process alone (a
  // kill, a parent tool), so it is passed on and next build stops. On Windows,
  // Ctrl+C, Ctrl+Break and closing the console reach every process of the
  // console, next build included, unless it was pressed before next build was
  // in the console: this process hears of it only once its moves are done and
  // next build has started, and next build never does. So next build is given
  // a moment to stop by itself, then stopped with its workers. One that came
  // before next build was started keeps it from starting at all.
  const signals = platform === 'win32' ? ['SIGINT', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let interrupted = null;
  let stopping;
  const onSignal = signal => {
    interrupted ??= signal;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (platform !== 'win32') child.kill(signal);
    else stopping ??= setTimeout(() => endTree(child.pid), WINDOWS_GRACE_MS);
  };
  for (const signal of signals) process.on(signal, onSignal);

  const moved = [];
  let result;
  try {
    result = await (async () => {
      for (const dir of ['.next', 'out', GRAPH_FILE, `${GRAPH_FILE}.part`, GRAPH_STAMP]) fs.rmSync(at(dir), { recursive: true, force: true });
      for (const { to } of ASIDE) {
        if (fs.existsSync(at(to))) {
          log(`${to} already exists: a build was stopped before it could put it back. Nothing was moved. ${RECOVER}.`);
          return { code: 1, signal: null };
        }
      }
      for (const { from, to, required } of ASIDE) {
        if (!fs.existsSync(at(from))) {
          if (!required) continue;
          log(`cannot move ${from} aside: it does not exist. Nothing was built.`);
          return { code: 1, signal: null };
        }
        fs.renameSync(at(from), at(to));
        moved.push({ from, to });
      }
      // One step at a time, as the build itself: with ELECTRON_BUILD=1, in the checkout, a signal passed on.
      const step = (name, { command, args }, stdout) => new Promise(resolve => {
        if (interrupted) { resolve({ code: null, signal: interrupted }); return; }
        child = spawn(command, args, { cwd: root, stdio: ['inherit', stdout ?? 'inherit', 'inherit'], env: { ...process.env, ELECTRON_BUILD: '1' } });
        child.once('error', err => {
          log(`could not start ${name}: ${err.message}`);
          resolve({ code: 1, signal: null });
        });
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      // With a graph, the build saves its own: the one compile that writes out/ is the one the graph describes.
      const ran = graph ? { ...build, args: [...build.args, '--analyze'] } : build;
      const built = await step('next build', ran);
      if (!graph || built.code !== 0 || built.signal) return built;
      // The graph is tied to out/ by construction, since it names the chunks before their final names: this
      // build's snapshot, the only one, and the out/ it wrote, unchanged until the graph is out.
      const history = fs.existsSync(at(SNAPSHOT_HISTORY)) ? JSON.parse(fs.readFileSync(at(SNAPSHOT_HISTORY), 'utf8')).snapshots ?? [] : [];
      if (history.length !== 1) {
        log(`next build --analyze left ${history.length} snapshots in ${SNAPSHOT_HISTORY}, not its own alone: no graph taken.`);
        return { code: 1, signal: null };
      }
      const snapshot = history[0].name;
      const out = exportDigest(at('out'));
      // Into a .part file, renamed once the export has passed: a partial graph is never left as the graph.
      fs.mkdirSync(path.dirname(at(GRAPH_FILE)), { recursive: true });
      const fd = fs.openSync(at(`${GRAPH_FILE}.part`), 'w');
      let exported;
      try {
        exported = await step('next analyze export', graph.export, fd);
      } finally {
        fs.closeSync(fd);
      }
      const refused = message => {
        log(message);
        return { code: 1, signal: null };
      };
      const failed = (() => {
        if (exported.code !== 0 || exported.signal) return exported;
        if (exportDigest(at('out')) !== out) return refused('out/ changed while the graph was taken: no graph kept.');
        const got = graphSnapshot(at(`${GRAPH_FILE}.part`));
        if (got !== snapshot) return refused(`the graph exported is snapshot ${got}, not ${snapshot}, the build's: no graph kept.`);
        return null;
      })();
      if (failed) {
        fs.rmSync(at(`${GRAPH_FILE}.part`), { force: true });
        return failed;
      }
      fs.renameSync(at(`${GRAPH_FILE}.part`), at(GRAPH_FILE));
      // The graph's own bytes too: a graph written again into the same file and cut short names the same snapshot.
      const graphSha = crypto.createHash('sha256').update(fs.readFileSync(at(GRAPH_FILE))).digest('hex');
      fs.writeFileSync(at(GRAPH_STAMP), `${JSON.stringify({ build: ran.args.slice(1), snapshot, out, graph: graphSha })}\n`);
      return exported;
    })();
  } catch (err) {
    log(err.message);
    result = { code: 1, signal: null };
  }
  clearTimeout(stopping);

  let restored = true;
  for (const { from, to } of moved) {
    try {
      fs.renameSync(at(to), at(from));
    } catch (err) {
      restored = false;
      log(`could not put ${to} back as ${from} (${err.code ?? err.message}): it is still there. ${RECOVER}.`);
    }
  }
  for (const signal of signals) process.off(signal, onSignal);
  return !restored && result.code === 0 ? { code: 1, signal: null } : result;
}

/** The command: exits as next build did, or dies of the signal that stopped it, as the shell did. */
export async function main(options = { graph: nextGraph() }) {
  const { code, signal } = await buildRenderer(options);
  if (signal) {
    process.exitCode = 128 + (constants.signals[signal] ?? 0);
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code;
}

/** Run as a command, and not imported: Node runs a module from its real path, so argv[1] is compared resolved, as in release.mjs. */
function invokedDirectly() {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch(err => {
    log(err.stack ?? String(err));
    process.exitCode = 1;
  });
}
