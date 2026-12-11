/**
 * electron/core/held-exec.ts for a test that mocks child_process's exec and execFile (BAC-670).
 *
 * Every command the main process runs goes through held-exec, which starts it with spawn in a group the quit ends.
 * A test that reads which exec or execFile call a site makes, with its own mock of child_process, keeps reading the
 * same calls through this: a shell line (`shell: true`, no arguments) goes to exec without the flag, as the site
 * called exec before; anything else to execFile, as given. What held-exec itself does at the quit is
 * held-exec-quit.test.ts's. Use it as:
 *   vi.mock('<path>/electron/core/held-exec', async () => (await import('<path>/setup/held-exec-through-child-process')).heldThroughChildProcess());
 */
import * as cp from 'child_process';

type Callback = (err: (Error & { stdout?: string; stderr?: string }) | null, stdout: string, stderr: string) => void;
type Options = Record<string, unknown> & { shell?: unknown };

export function heldThroughChildProcess() {
  const execFileHeld = (file: string, args: readonly string[], options: Options | Callback = {}, callback?: Callback) => {
    const opts = (typeof options === 'function' ? {} : options) as Options;
    const cb = (typeof options === 'function' ? options : callback) as Callback;
    // A mock written for promisify hands back { stdout, stderr } as its one result: read as the two outputs.
    const done = (err: Error | null, stdout: unknown, stderr: unknown) => {
      if (stdout && typeof stdout === 'object' && 'stdout' in stdout) {
        const both = stdout as { stdout?: unknown; stderr?: unknown };
        cb(err, String(both.stdout ?? ''), String(both.stderr ?? ''));
      } else {
        cb(err, String(stdout ?? ''), String(stderr ?? ''));
      }
    };
    if (opts.shell === true && args.length === 0) {
      const rest = { ...opts };
      delete rest.shell;
      return (cp.exec as unknown as (c: string, o: Options, cb: typeof done) => cp.ChildProcess)(file, rest, done);
    }
    return (cp.execFile as unknown as (f: string, a: string[], o: Options, cb: typeof done) => cp.ChildProcess)(file, [...args], opts, done);
  };
  const execFileHeldAsync = (file: string, args: readonly string[] = [], options: Options = {}) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFileHeld(file, args, options, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
    });
  const execHeldAsync = (command: string, options: Options = {}) => execFileHeldAsync(command, [], { ...options, shell: true });
  return { execFileHeld, execFileHeldAsync, execHeldAsync };
}
