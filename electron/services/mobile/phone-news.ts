/**
 * What changed that a paired phone reads (reports/mobile/PLAN.md, PR 3): told by the modules that hold it (the held
 * asks, the owner's questions; from the next steps the fleet, the threads and the inbox), heard by the phones' event
 * streams (mobile-events.ts, through mobile-service.ts). A module of its own with nothing in it, so the holders tell it
 * without loading the phones' side, its sealed store included; and with no phone listening, telling it does nothing.
 */

type Listener = (what: string) => void;
const listeners = new Set<Listener>();

/** `what` changed: `state`, `asks`, `questions`, `inbox` or `thread <id>` (the names mobile-events.ts writes). */
export function tellPhones(what: string): void {
  for (const listener of [...listeners]) listener(what);
}

export function onPhoneNews(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
