'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, DialogShell, Label, StatusSquare } from '@/components/ui';
import type { GhStatus } from '@/types/electron';
import { connectLoginTerminal } from '@/components/Settings/ClaudeAccountLoginModal';
import { createXtermOptions, TERMINAL_SURFACE_CLASS, useTerminalTheme } from '@/lib/terminal-theme';
import { disposeTerminalSafely, stopWheelTyping } from '@/lib/terminal';

/**
 * Signing in to GitHub without a shell (2.0.8, FRO-870; frame `First run (2.0.8) · states`, its row `github sign-in`):
 * gh's own `gh auth login --web`, run by main in a terminal of Tars (electronAPI.github), the user's keys typed into it,
 * as Claude's sign-in runs (connectLoginTerminal). What gh asks, it asks there; its end says what `gh auth status` says.
 */
export function GitHubSignInModal({ onClose }: { onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const theme = useTerminalTheme();
  const themeRef = useRef(theme);
  const xterm = useRef<import('xterm').Terminal | null>(null);
  const [end, setEnd] = useState<{ exitCode: number; gh: GhStatus | null } | null>(null);

  useEffect(() => {
    const github = window.electronAPI?.github;
    if (!container.current || !github) return;
    let cancelled = false;
    let wiring: ReturnType<typeof connectLoginTerminal> | null = null;
    let observer: ResizeObserver | null = null;
    let gh: GhStatus | null = null;
    const offGh = github.onLoginExit(e => { gh = e.gh; });
    // gh's channels take no account id: the bridge Claude's sign-in uses, with the id dropped.
    const bridge = {
      loginStart: ({ cols, rows }: { id: string; cols?: number; rows?: number }) => github.loginStart({ cols, rows }),
      loginWrite: github.loginWrite,
      loginResize: github.loginResize,
      loginKill: github.loginKill,
      onLoginData: github.onLoginData,
      onLoginExit: github.onLoginExit,
    } as unknown as Parameters<typeof connectLoginTerminal>[0];
    void (async () => {
      const { Terminal } = await import('xterm');
      const { FitAddon } = await import('xterm-addon-fit');
      if (cancelled || !container.current) return;
      const term = new Terminal({ ...createXtermOptions(), theme: themeRef.current, fontSize: 13, cursorBlink: true, cursorStyle: 'bar', scrollback: 2000 });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(container.current);
      stopWheelTyping(term);
      fit.fit();
      xterm.current = term;
      wiring = connectLoginTerminal(bridge, 'github', term, exitCode => setEnd({ exitCode, gh }));
      observer = new ResizeObserver(() => { fit.fit(); wiring?.resize(term.cols, term.rows); });
      observer.observe(container.current);
    })();
    return () => {
      cancelled = true;
      offGh();
      observer?.disconnect();
      wiring?.dispose();
      if (xterm.current) {
        disposeTerminalSafely(xterm.current);
        xterm.current = null;
      }
    };
  }, []);

  // Follows the app between dark and light, like every other terminal.
  useEffect(() => {
    themeRef.current = theme;
    if (xterm.current) xterm.current.options.theme = theme;
  }, [theme]);

  const signedIn = end?.gh?.signedIn === true;
  const status = signedIn
    ? { tone: 'running' as const, text: end?.gh?.account ? `Signed in to GitHub as ${end.gh.account}.` : 'Signed in to GitHub.' }
    : end
      ? { tone: 'error' as const, text: end.gh?.error ?? `gh's sign-in ended without signing in (exit ${end.exitCode}).` }
      : { tone: 'waiting' as const, text: 'Waiting for gh\'s sign-in in your browser.' };

  return (
    <DialogShell
      onClose={onClose}
      width={620}
      title="Sign in to GitHub"
      subtitle="gh signs you in through your browser. Your code goes nowhere until you deploy with its repository ticked."
      footerLeft={(
        <span data-github-sign-in={signedIn ? 'signed-in' : end ? 'ended' : 'waiting'} className="flex items-center gap-2 text-[11.5px] text-text-secondary">
          <StatusSquare tone={status.tone} />
          {status.text}
        </span>
      )}
      footerRight={signedIn
        ? <Button variant="primary" onClick={onClose}>Done</Button>
        : <Button variant="secondary" onClick={onClose}>{end ? 'Close' : 'Cancel'}</Button>}
    >
      <div className="flex flex-col gap-1">
        <Label>gh auth login</Label>
        <div ref={container} className={`h-[300px] p-2 border border-border ${TERMINAL_SURFACE_CLASS}`} />
      </div>
    </DialogShell>
  );
}
