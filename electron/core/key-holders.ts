import { SECRET_FIELDS, loadSettingsWithSecrets } from '../services/settings-secrets';
import type { AppSettings } from '../types';

/**
 * Which agents hold a key of Tars's settings: those whose terminal, open now, was handed one in its environment. A
 * load window waits until none runs, and ends when one starts (the owner's decision of 07/12, services/load-window.ts).
 *
 * Decided as the terminal opens (spawnAgentPty, the one function that opens an agent's terminal), on the environment
 * it got (an endpoint proxy's token in place of a key is no key) against the settings' secrets then: a key changed or
 * cleared since is still in that terminal's environment. By value, never by a variable's name, which the user names
 * for some CLIs, and anywhere in a value (a CLI's whole config in one variable). Forgotten when the terminal exits.
 * In memory: a terminal does not outlive Tars.
 */

/** Shorter than this, a secret is no key: "1" or "true" would name every terminal (the flags each one gets). */
const MIN_KEY = 8;

/** Every secret of the settings that can be a key: each string of their secret fields, nested ones included. */
export function secretValuesOf(settings: Partial<AppSettings>): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (v.trim().length >= MIN_KEY) out.add(v.trim());
    } else if (v && typeof v === 'object') {
      for (const x of Object.values(v)) walk(x);
    }
  };
  for (const f of SECRET_FIELDS) walk((settings as Record<string, unknown>)[f]);
  return [...out];
}

/** The open terminals that hold a key, with their agent's id, in the order they opened. */
const holders = new Map<object, string>();

/** Told as each terminal holding a key opens, with its agent's id: a window running then ends (load-handlers.ts). */
const listeners = new Set<(agentId: string) => void>();

/** Tells `fn` of each terminal holding a key as it opens; returns the way to stop. */
export function onKeyHolderStarted(fn: (agentId: string) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * A terminal of an agent just opened, with the environment it got. Never throws: spawnAgentPty registers the
 * terminal's exit handler after it, and a terminal without one would be named for good.
 */
export function noteTerminalKeys(terminal: object, agentId: string, env: Record<string, string | undefined>): void {
  const secrets = secretValuesOf(loadSettingsWithSecrets());
  if (secrets.length === 0) return;
  const values = Object.values(env).filter((v): v is string => typeof v === 'string' && v.length >= MIN_KEY);
  if (!values.some(v => secrets.some(s => v.includes(s)))) return;
  holders.set(terminal, agentId);
  for (const fn of [...listeners]) {
    try {
      fn(agentId);
    } catch (err) {
      console.error(`[keys] a listener of an agent holding a key failed: ${(err as Error).message}`);
    }
  }
}

/** A terminal exited. */
export function forgetTerminalKeys(terminal: object): void {
  holders.delete(terminal);
}

/** The agents with a terminal open that holds a key, each once. */
export function agentsHoldingKeys(): string[] {
  return [...new Set(holders.values())];
}
