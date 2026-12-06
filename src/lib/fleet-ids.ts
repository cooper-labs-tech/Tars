/**
 * The fleet's ids, for a card that asks whether its agent is still in it, or null while that is not known: while the
 * first read is out, and after a read that failed with nothing read. An empty set there would be a claim, every
 * pending Hermes approval saying its agent left the fleet and offering only dismiss (the Audit's M2 on #795). Agents
 * read before a later failure are still known; a read that succeeded with none is an empty fleet.
 */
export function knownFleetIds(agents: { id: string }[], loading: boolean, readFailed: boolean): Set<string> | null {
  if (loading || (readFailed && agents.length === 0)) return null;
  return new Set(agents.map(a => a.id));
}
