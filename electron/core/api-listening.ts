/**
 * Whether an agent's CLI may start: true once this Tars listens on its port, false once it gave the port up, and
 * waited for while it tries (the Audit's H1 on #541). Claude's MCP calls to Tars's shared servers carry the agent's
 * token to whatever holds the port, with no proof it is this Tars (services/mcp-shared.ts): an agent started while
 * Tars retried its port, about 90 s at launch, handed its token to the process holding it. Every agent's CLI is
 * spawned after this answers true (the five calls of spawnAgentPty's callers). A process that never started an API (a
 * unit test) is not held.
 *
 * The API server tells it its phase (services/api-server.ts): a module of its own, so the core can wait on it without
 * importing the server and everything the server imports.
 *
 * And the process holding the port, once the server found it (services/port-holder.ts): a refusal names it, so the
 * agent's card and the window say who to quit (the Audit's sign-off of the design review's chapter 1). Its failures:
 * __tests__/electron/core/port-held-refusal.test.ts.
 */
import { API_PORT } from '../constants';
import { holderSentence, type PortHolder } from '../services/port-holder';

type Phase = 'stopped' | 'starting' | 'retrying' | 'listening' | 'failed';

let phase: Phase = 'stopped';
let holder: PortHolder | null = null;
const waiters = new Set<() => void>();

const decided = (p: Phase): boolean | undefined => (p === 'listening' || p === 'stopped' ? true : p === 'failed' ? false : undefined);

export function noteApiPhase(next: Phase, heldBy?: PortHolder | null): void {
  phase = next;
  // Forgotten once Tars listens; kept across a phase change that does not say (undefined).
  if (next === 'listening') holder = null;
  else if (heldBy !== undefined) holder = heldBy;
  if (decided(phase) === undefined) return;
  for (const w of [...waiters]) w();
}

export function apiListening(): Promise<boolean> {
  const now = decided(phase);
  if (now !== undefined) return Promise.resolve(now);
  return new Promise(resolve => {
    const w = () => {
      const v = decided(phase);
      if (v === undefined) return;
      waiters.delete(w);
      resolve(v);
    };
    waiters.add(w);
  });
}

/** How a refusal's words begin: what tells this reason from any other on an agent (core/no-terminal.ts). */
export const PORT_HELD_HEAD = 'Tars cannot use its port';

/** A start refused because Tars gave its port up: its agents could not call it back anyway, and their token would go
 * to the process holding it. Its words name that process. */
export class PortNotOurs extends Error {
  readonly code = 'port_held' as const;
  constructor(readonly holder: PortHolder | null) {
    super(holderSentence(holder, API_PORT));
    this.name = 'PortNotOurs';
  }
}

/** The refusal for a start now, naming the holder last found. */
export function notListening(): PortNotOurs {
  return new PortNotOurs(holder);
}
