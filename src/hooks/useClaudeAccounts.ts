'use client';

import { useEffect, useState } from 'react';
import type { ClaudeAccountsResult, ClaudeAccountsView, ClaudeAccountId } from '@/types/electron';
import { moveLine } from '@/lib/claude-accounts';
import { failureSentence } from '@/lib/error-sentence';
import { ipcReason } from '@/lib/ipc-error';

/**
 * The Claude accounts as main sees them (#263, DESIGN-COMPTES-CLAUDE.md B6),
 * one copy for the whole window: Settings and every agent's account control
 * read the same view. Main is asked once, then says what changes through
 * `claude-accounts:changed`, so the cards of a large fleet do not each ask.
 */
interface Snapshot {
  view: ClaudeAccountsView | null;
  /** The sentence of the last channel that failed, cleared by the next that works. */
  error: string | null;
  loading: boolean;
}

let snapshot: Snapshot = { view: null, error: null, loading: true };
const listeners = new Set<() => void>();

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

type Bridge = NonNullable<NonNullable<Window['electronAPI']>['claudeAccounts']>;
const api = (): Bridge | undefined => (typeof window === 'undefined' ? undefined : window.electronAPI?.claudeAccounts);
// An account's error as main stored it: `claude auth status`'s err.message, or main's own sentence naming the
// account's folder (ipcReason keeps it, #417). In words once for each error, not at every view main broadcasts.
const accountErrors = new Map<string, string>();
const accountError = (raw: string): string => {
  let line = accountErrors.get(raw);
  if (line === undefined) {
    line = ipcReason(raw, 'Tars could not check this account\'s sign-in.');
    accountErrors.set(raw, line);
  }
  return line;
};
const asView = (r: ClaudeAccountsView): ClaudeAccountsView => ({
  settings: r.settings,
  accounts: r.accounts.map(a => (a.error ? { ...a, error: accountError(a.error) } : a)),
  registryError: r.registryError ?? null,
});

// The bridge the store was started on. Another one (a reloaded page, a test's
// stand-in) starts it over: nothing said by the old one is kept.
let bound: { bridge: Bridge | undefined; unsubscribe: (() => void) | null } | null = null;

function start() {
  const bridge = api();
  if (bound && bound.bridge === bridge) return;
  bound?.unsubscribe?.();
  const mine = { bridge, unsubscribe: null as (() => void) | null };
  bound = mine;
  snapshot = { view: null, error: null, loading: true };
  if (!bridge) {
    publish({ loading: false });
    return;
  }
  mine.unsubscribe = bridge.onChanged(view => { if (bound === mine) publish({ view: asView(view), loading: false }); });
  bridge.list().then(
    r => { if (bound === mine) publish(r.success ? { view: asView(r), error: null, loading: false } : { error: ipcReason(r.error, 'Tars could not read the Claude accounts.'), loading: false }); },
    e => { if (bound === mine) publish({ error: failureSentence(e, 'Tars could not read the Claude accounts.'), loading: false }); },
  );
}

/** Runs one channel: its view replaces the one shown, its failure is said. */
async function run<T extends object>(call: (bridge: Bridge) => Promise<ClaudeAccountsResult<T>>): Promise<ClaudeAccountsResult<T>> {
  const bridge = api();
  if (!bridge) return { success: false, error: 'Tars is not running this page.' };
  try {
    const r = await call(bridge);
    if (!r.success) publish({ error: ipcReason(r.error, 'Tars could not change the Claude accounts.') });
    else if ('settings' in r && 'accounts' in r) publish({ view: asView(r as unknown as ClaudeAccountsView), error: null });
    else publish({ error: null });
    return r;
  } catch (e) {
    const error = failureSentence(e, 'Tars could not change the Claude accounts.');
    publish({ error });
    return { success: false, error };
  }
}

export const claudeAccountActions = {
  setEnabled: (enabled: boolean) => run(b => b.setEnabled(enabled)),
  setThresholds: (p: { fiveHour: number; weekly: number }) => run(b => b.setThresholds(p)),
  add: (p: { label: string }) => run(b => b.add(p)),
  rename: (p: { id: ClaudeAccountId; label: string }) => run(b => b.rename(p)),
  setAccountEnabled: (p: { id: ClaudeAccountId; enabled: boolean }) => run(b => b.setAccountEnabled(p)),
  reorder: (ids: ClaudeAccountId[]) => run(b => b.reorder(ids)),
  remove: (id: ClaudeAccountId) => run(b => b.remove(id)),
  refresh: (id?: ClaudeAccountId) => run(b => b.refresh(id)),
  // The agent lists hear the pin from main, which says it to every window.
  setAgentAccount: (p: { agentId: string; accountId: ClaudeAccountId | null }) => run(b => b.setAgentAccount(p)),
  clearError: () => publish({ error: null }),
};

/**
 * Hands `write` the grey line of each move Tars makes (#269's
 * claude-accounts:agent-moved), for the agent it names, in the words of the
 * view this window holds; nothing while it holds none, since the line names
 * the accounts. Each terminal that shows agents passes its own writer: the
 * Dashboard's panels and the agent's window. Returns the unsubscribe.
 */
export function onAgentMoveLine(write: (agentId: string, line: string) => void): () => void {
  start();
  const unsubscribe = api()?.onAgentMoved?.(move => {
    if (snapshot.view) write(move.agentId, moveLine(snapshot.view, move));
  });
  return unsubscribe ?? (() => {});
}

export function useClaudeAccounts(): Snapshot & { actions: typeof claudeAccountActions } {
  const [current, setCurrent] = useState(snapshot);
  useEffect(() => {
    const listener = () => setCurrent(snapshot);
    listeners.add(listener);
    start();
    listener();
    return () => { listeners.delete(listener); };
  }, []);
  return { ...current, actions: claudeAccountActions };
}
