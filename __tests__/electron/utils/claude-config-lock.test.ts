import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { updateSharedJsonSync } from '../../../electron/utils/shared-file';

/**
 * Claude Code's own lock on `.claude.json`, which Tars's writes take too (01/12).
 *
 * Found by #665's live spec on claude 2.1.333: once in 20 runs, under load, the agent stopped on Claude Code's trust
 * question for its own folder, and `~/.claude.json` ended with no folder trusted. Read in the 2.1.333 binary and
 * measured (bench-b4/fix-665: probe-config-lock.cjs, probe-auth-race.cjs, live-lock-race.cjs): Claude Code saves
 * `.claude.json` under a lock, the folder `<file>.lock` (proper-lockfile's, `lockfilePath: \`${path}.lock\``): it takes
 * the lock, reads the file, applies its change, merges `projects`, writes, and gives the lock back. A holder it finds
 * there is waited for (600 ms measured), and after about 1.7 s it writes without the lock. Tars wrote the same file
 * without that lock: a Tars write landing between Claude Code's locked read and its rename was lost, and with it the
 * trust a claude agent's first start needs. A `claude auth status` the window's accounts list runs, and every live
 * Claude Code, write the file that way.
 *
 * Every way it can fail, written before the code:
 * L1. A Claude-like writer holds `<file>.lock` while it reads the file, then writes its copy: an update Tars makes
 *     meanwhile is written at once and lost under the other's rename.
 * L2. Tars changes `.claude.json` without holding `<file>.lock`, so a Claude Code that honours the lock does not wait
 *     for Tars, and its locked read can land in the middle of Tars's update.
 * L3. Tars's lock is left behind: after a write, after nothing to write, after a file that is not JSON, after an
 *     update that throws. Every Claude Code would then wait for it at every save, then write without it.
 * L4. A lock a crashed Claude Code left (older than proper-lockfile's 10 s staleness) holds every Tars write up for
 *     the whole wait, and is left in place; or a lock a live holder keeps (fresh) is taken from it by Tars.
 * L5. A holder that never gives the lock back blocks Tars for ever: past its wait Tars writes as it did before the
 *     lock (re-reading, then renaming), and leaves the other's lock where it is.
 * L6. Files Claude Code does not lock (`settings.json`, `~/.claude/mcp.json`, another CLI's) wait for a `.lock` beside
 *     them, or get one from Tars.
 * L7. The lock is taken beside the file's target when `.claude.json` is a link (a dotfile kept elsewhere), where
 *     Claude Code takes it beside the link (its lockfilePath is the path, not the real path).
 * L8. The lock is a file rather than a folder, so proper-lockfile's staleness check (a folder's time) misreads it.
 */

let dir: string;
let file: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-cfglock-'));
  file = path.join(dir, '.claude.json');
  fs.writeFileSync(file, `${JSON.stringify({ numStartups: 1, projects: {} }, null, 2)}\n`, { mode: 0o600 });
});

afterEach(() => {
  for (const c of children) if (c.exitCode === null) c.kill();
  children.length = 0;
  fs.rmSync(dir, { recursive: true, force: true });
});

const trust = (key: string) => (c: { projects?: Record<string, unknown> } | undefined) => ({ ...c, projects: { ...c?.projects, [key]: { hasTrustDialogAccepted: true } } });
const read = (f = file) => JSON.parse(fs.readFileSync(f, 'utf8')) as { projects?: Record<string, { hasTrustDialogAccepted?: boolean }>; claude?: string };

/**
 * A writer as Claude Code saves `.claude.json`: it takes `<file>.lock` (a folder), reads the file, says it holds the
 * lock, waits `holdMs`, writes what it read plus its own key (beside the file, renamed over it), and gives the lock back.
 */
function claudeLikeWriter(target: string, holdMs: number): { ready: string; done: Promise<void> } {
  const ready = path.join(dir, `held-${Math.random().toString(36).slice(2)}`);
  const script = `
    const fs = require('fs');
    const [file, ready, hold] = process.argv.slice(1);
    const lock = file + '.lock';
    for (;;) { try { fs.mkdirSync(lock); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } }
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(ready, 'held');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(hold));
    config.claude = 'saved';
    const tmp = file + '.tmp.claude-like';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    fs.rmdirSync(lock);
  `;
  const child = spawn(process.execPath, ['-e', script, target, ready, String(holdMs)], { stdio: 'ignore' });
  children.push(child);
  const done = new Promise<void>(resolve => child.on('exit', () => resolve()));
  return { ready, done };
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 5));
  }
}

describe('L1, L2. Tars waits for Claude Code\'s lock, and holds it while it changes the file', () => {
  it('L1: an update made while a Claude-like writer holds the lock survives that writer\'s save', async () => {
    const other = claudeLikeWriter(file, 400);
    await until(() => fs.existsSync(other.ready));
    updateSharedJsonSync(file, trust('/work/app'));
    await other.done;
    const after = read();
    expect(after.claude, 'the other writer\'s save').toBe('saved');
    expect(after.projects?.['/work/app']?.hasTrustDialogAccepted, 'Tars\'s trust, after the other\'s rename').toBe(true);
  });

  it('L2, L8: while Tars computes the new file, it holds <file>.lock, a folder', () => {
    let held: { exists: boolean; folder: boolean } | undefined;
    updateSharedJsonSync(file, c => {
      const lock = `${file}.lock`;
      held = { exists: fs.existsSync(lock), folder: fs.existsSync(lock) && fs.statSync(lock).isDirectory() };
      return trust('/work/app')(c as never);
    });
    expect(held).toEqual({ exists: true, folder: true });
  });
});

describe('L3. Tars never leaves its lock behind', () => {
  it('after a write, after nothing to write, after a file that is not JSON, after an update that throws', () => {
    updateSharedJsonSync(file, trust('/work/app'));
    expect(fs.existsSync(`${file}.lock`), 'written').toBe(false);
    updateSharedJsonSync(file, () => undefined);
    expect(fs.existsSync(`${file}.lock`), 'unchanged').toBe(false);
    fs.writeFileSync(file, 'not json');
    expect(updateSharedJsonSync(file, trust('/x'))).toBe('unreadable');
    expect(fs.existsSync(`${file}.lock`), 'unreadable').toBe(false);
    fs.writeFileSync(file, '{}\n');
    expect(() => updateSharedJsonSync(file, () => { throw new Error('the update failed'); })).toThrow('the update failed');
    expect(fs.existsSync(`${file}.lock`), 'thrown').toBe(false);
  });
});

describe('L4, L5. a lock nobody gives back', () => {
  it('L4: a stale lock (a crashed Claude Code\'s, 20 s old) is taken over at once, and none is left', () => {
    const lock = `${file}.lock`;
    fs.mkdirSync(lock);
    const old = (Date.now() - 20_000) / 1000;
    fs.utimesSync(lock, old, old);
    const t0 = Date.now();
    updateSharedJsonSync(file, trust('/work/app'));
    expect(Date.now() - t0, 'no wait for a stale lock').toBeLessThan(300);
    expect(read().projects?.['/work/app']?.hasTrustDialogAccepted).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('L4, L5: a fresh lock its holder keeps is waited for, never taken from it, and Tars writes as before past the wait', () => {
    const lock = `${file}.lock`;
    fs.mkdirSync(lock);
    const t0 = Date.now();
    updateSharedJsonSync(file, trust('/work/app'));
    const waited = Date.now() - t0;
    expect(waited, 'it waited for the holder').toBeGreaterThanOrEqual(500);
    expect(waited, 'within Claude Code\'s own give-up (about 1.7 s)').toBeLessThan(1700);
    expect(read().projects?.['/work/app']?.hasTrustDialogAccepted, 'written past the wait').toBe(true);
    expect(fs.existsSync(lock), 'the holder\'s lock is still there').toBe(true);
  });
});

describe('L6. only .claude.json takes Claude Code\'s lock', () => {
  it('settings.json and mcp.json, with a .lock beside them, are written at once and get no lock from Tars', () => {
    for (const name of ['settings.json', 'mcp.json']) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, '{}\n');
      fs.mkdirSync(`${f}.lock`);
      let held = true;
      const t0 = Date.now();
      updateSharedJsonSync(f, c => { held = fs.existsSync(`${f}.lock`) && fs.readdirSync(dir).includes(`${name}.lock`) && false; return { ...(c as object), x: 1 }; });
      expect(Date.now() - t0, name).toBeLessThan(300);
      expect(held, name).toBe(false);
      expect(JSON.parse(fs.readFileSync(f, 'utf8')).x, name).toBe(1);
      fs.rmdirSync(`${f}.lock`);
    }
  });

  it('an account\'s own .claude.json (its CLAUDE_CONFIG_DIR) takes the lock beside it', () => {
    const account = path.join(dir, 'accounts', 'a2');
    fs.mkdirSync(account, { recursive: true });
    const f = path.join(account, '.claude.json');
    fs.writeFileSync(f, '{}\n');
    let held = false;
    updateSharedJsonSync(f, c => { held = fs.existsSync(`${f}.lock`); return trust('/work/app')(c as never); });
    expect(held).toBe(true);
    expect(fs.existsSync(`${f}.lock`)).toBe(false);
  });
});

describe('L7. a .claude.json that is a link', () => {
  it.skipIf(process.platform === 'win32')('the lock is taken beside the link, where Claude Code takes it, and the target is written', () => {
    const kept = path.join(dir, 'dotfiles');
    fs.mkdirSync(kept);
    const target = path.join(kept, 'claude.json');
    fs.renameSync(file, target);
    fs.symlinkSync(target, file);
    let seen: { link: boolean; target: boolean } | undefined;
    updateSharedJsonSync(file, c => { seen = { link: fs.existsSync(`${file}.lock`), target: fs.existsSync(`${target}.lock`) }; return trust('/work/app')(c as never); });
    expect(seen).toEqual({ link: true, target: false });
    expect(fs.lstatSync(file).isSymbolicLink(), 'still a link').toBe(true);
    expect(read(target).projects?.['/work/app']?.hasTrustDialogAccepted).toBe(true);
  });
});
