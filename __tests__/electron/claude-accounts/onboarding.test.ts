/**
 * Claude Code's onboarding marked done for account 1, once Claude Code says it is signed in
 * (electron/services/claude-accounts/onboarding.ts; FRO-871, the owner's 2.0.8). Accounts 2 and later have had it
 * since their folders were made (provision.ts, mirrorClaudeJson).
 *
 * Measured first, on claude 2.1.345 in throwaway HOMEs (never ~/.claude.json), with a fake key Claude Code was told
 * was approved: ~/.tars/project-files/tars-510d6f6b18/reports/fro-871-onboarding/ (measure.cjs, run1/out-*.txt).
 * - signed in, no hasCompletedOnboarding: the theme picker, then the security notes, each waiting for Enter, then the
 *   trust screen (B), and the same two screens with the trust pre-written as Tars does (C);
 * - signed in, hasCompletedOnboarding true and the folder trusted: straight to the prompt (D);
 * - signed OUT with hasCompletedOnboarding true: the prompt, with "Not logged in · run /login" in a corner, instead
 *   of the login method's choice (F). So it is written only on a signed-in answer;
 * - the bypass warning (--dangerously-skip-permissions without bypassPermissionsModeAccepted, G) is a choice of the
 *   user's: never written here.
 *
 * How it fails, written before the code:
 * 1. Written while Claude Code is signed out, or its answer unknown: the agent's terminal hides the login choice.
 *    Only a signed-in answer writes.
 * 2. The user's ~/.claude.json loses or changes a key (its projects, its account, its MCP servers): only
 *    hasCompletedOnboarding is added, everything else kept as it was.
 * 3. Rewritten when it already says true: Claude Code rewrites this file all the time, and every needless write is
 *    a chance to lose one of its updates. Nothing is written then.
 * 4. A file that does not parse is replaced: it is left untouched, and said.
 * 5. No file yet (a sign-in that wrote only the keychain): made, owner-only (0600), with the one key.
 * 6. Written under CLAUDE_CONFIG_DIR, an account's folder: account 1's is the home's .claude.json, whatever the
 *    environment Tars runs in says.
 * 7. A false the file holds (onboarding not finished) is kept false: no. Signed in, it is made true, as Claude Code
 *    makes it at the end of its own screens (measured: B's file after the screens).
 * 8. The bypass acceptance or the theme are written with it: never.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { markOnboardingDone } from '../../../electron/services/claude-accounts/onboarding';

let home: string;
const file = () => path.join(home, '.claude.json');
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tars-onboarding-')));
});

describe('Claude Code onboarding for account 1', () => {
  it('1. writes nothing while Claude Code is signed out or has not answered', () => {
    expect(markOnboardingDone(false, home)).toBe('signed-out');
    expect(markOnboardingDone(null, home)).toBe('signed-out');
    expect(fs.existsSync(file())).toBe(false);
    fs.writeFileSync(file(), JSON.stringify({ theme: 'dark' }));
    expect(markOnboardingDone(false, home)).toBe('signed-out');
    expect(read()).toEqual({ theme: 'dark' });
  });

  it('2, 8. adds the one key and keeps every other as it was', () => {
    const before = {
      numStartups: 41,
      oauthAccount: { emailAddress: 'someone@example.com' },
      mcpServers: { x: { command: 'x' } },
      projects: { '/work/a': { hasTrustDialogAccepted: true, allowedTools: ['Bash'] } },
      customApiKeyResponses: { approved: [], rejected: ['abc'] },
    };
    fs.writeFileSync(file(), JSON.stringify(before, null, 2), { mode: 0o600 });
    expect(markOnboardingDone(true, home)).toBe('written');
    const after = read();
    expect(after).toEqual({ ...before, hasCompletedOnboarding: true });
    expect(after).not.toHaveProperty('bypassPermissionsModeAccepted');
    expect(after).not.toHaveProperty('theme');
  });

  it('3. leaves a file that already says true untouched', () => {
    fs.writeFileSync(file(), JSON.stringify({ hasCompletedOnboarding: true, a: 1 }));
    const before = fs.statSync(file());
    expect(markOnboardingDone(true, home)).toBe('already');
    const after = fs.statSync(file());
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it('4. leaves a file that does not parse untouched', () => {
    fs.writeFileSync(file(), '{ "projects": ');
    expect(markOnboardingDone(true, home)).toBe('unreadable');
    expect(fs.readFileSync(file(), 'utf8')).toBe('{ "projects": ');
  });

  it.skipIf(process.platform === 'win32')('5. makes the file when there is none, owner-only', () => {
    expect(markOnboardingDone(true, home)).toBe('written');
    expect(read()).toEqual({ hasCompletedOnboarding: true });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('6. writes the home\'s file, never the folder CLAUDE_CONFIG_DIR names', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-onboarding-config-dir-'));
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = elsewhere;
    try {
      expect(markOnboardingDone(true, home)).toBe('written');
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    }
    expect(read()).toEqual({ hasCompletedOnboarding: true });
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('7. makes a false true once signed in', () => {
    fs.writeFileSync(file(), JSON.stringify({ hasCompletedOnboarding: false }));
    expect(markOnboardingDone(true, home)).toBe('written');
    expect(read()).toEqual({ hasCompletedOnboarding: true });
  });
});
