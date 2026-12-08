/**
 * The main process's compiled code, kept between launches.
 *
 * Node compiles every module the main process requires, at every launch, from
 * source. Its compile cache (Node 22.1+, Node 24.21 in Electron 44) stores
 * what V8 produced, keyed by each file's content, and a later launch reads it
 * instead of compiling again. Imported first by main.ts, so that everything
 * main.ts requires after it is covered; main.ts itself is compiled before any
 * of its code runs, and is not.
 *
 * The directory is under userData. An app update changes the files, their
 * keys no longer match, and they are compiled once more.
 *
 * Never in a packaged build (the Audit's M2 on #864): the cache lives in userData, which any process of the account
 * writes, and its entries are keyed by checks anyone can recompute, so an entry planted there would run as Tars's main
 * process at the next start, past the archive check. A packaged build compiles from its archive at every start: measured
 * on the sandbox pack, from start to the API answering, 1.1 to 1.2 s with this cache and app://'s Code Cache, against
 * the figures in #864's description without them. A development build keeps it.
 *
 * Node writes the cache when its process exits, and Electron's main process
 * does not always exit through Node: it is flushed once the window has loaded,
 * by which time main has required everything it requires at startup.
 */
import { app } from 'electron';
import * as path from 'path';
import * as nodeModule from 'module';

// @types/node follows the engines floor, which predates these two.
const compileCache = nodeModule as unknown as {
  enableCompileCache?: (directory: string) => unknown;
  flushCompileCache?: () => void;
};

if (!app.isPackaged) compileCache.enableCompileCache?.(path.join(app.getPath('userData'), 'compile-cache'));

app.once('web-contents-created', (_event, contents) => {
  contents.once('did-finish-load', () => compileCache.flushCompileCache?.());
});
