/**
 * Whether an agent's terminal is a load arrival's, and so opens in its sandbox or not at all (the load-window sandbox
 * plan's C5). Asked by spawnAgentPty, the one function that starts an agent's terminal, whoever calls it: a launch, a
 * restart, a wake, the recovery at Tars's start, the bots, the API.
 *
 * The resolver is registered by the load window's handlers (handlers/load-handlers.ts), which have the fleet: a load
 * agent's record gives its arrival's wrap (services/load-sandbox.ts), or a refusal when it has no arrival prepared or
 * the machine no sandbox. It fails closed both ways: the record says `load`, whatever environment its caller built; or
 * the environment says it is a load session's (LOAD_SESSION_MARK, set by loadTerminalEnv, which builds every load
 * terminal's), and with no resolver, or one that does not know it as a load agent, the terminal is refused.
 *
 * Its own module with no import but the refusal's class, as account-env.ts, so that agent-pty.ts can reach it without
 * pulling the fleet in.
 */

import { LoadSandboxRefused } from '../services/load-sandbox';

/** Set in a load terminal's environment by loadTerminalEnv (services/load-session.ts). */
export const LOAD_SESSION_MARK = 'TARS_LOAD_SESSION';

/** What runs instead of `file args`: the same, in the arrival's sandbox. */
export type SandboxWrap = (file: string, args: string[]) => { file: string; args: string[] };

/** A load terminal: what it runs in, and the address it reaches Tars at, its arrival's gate (services/load-gate.ts). */
export interface LoadTerminal {
  wrap: SandboxWrap;
  apiUrl: string;
}

/** A load agent's terminal, null for any other agent; a throw is a refusal. */
export type LoadSandboxResolver = (agentId: string, env: Record<string, string | undefined>) => LoadTerminal | null;

let resolver: LoadSandboxResolver | undefined;

export function setLoadSandboxResolver(fn: LoadSandboxResolver | undefined): void {
  resolver = fn;
}

/** This terminal as a load arrival's, null when it is none; throws LoadSandboxRefused when it must not open. */
export function loadSandboxWrap(agentId: string | undefined, env: Record<string, string | undefined>): LoadTerminal | null {
  const marked = env[LOAD_SESSION_MARK] === '1';
  const wrap = agentId && resolver ? resolver(agentId, env) : null;
  if (wrap) return wrap;
  if (marked) throw new LoadSandboxRefused(`a load session's terminal opens in its arrival's sandbox, and ${agentId ? `${agentId} has none` : 'it names no agent'}`);
  return null;
}
