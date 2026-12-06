/**
 * What the keep awake row of Settings, General, Preferences says it does now, under its hint (frame `Keep awake
 * (2.0.5) · states`), from main's keepAwake:state.
 *
 * While working, the line follows whether agents work, which main counts at each read, and not whether main holds
 * the blocker yet: main takes it, or gives it back, at its next sync, up to 30 s after a status set by a path that
 * tells nobody (electron/services/keep-awake.ts), and the line said "no agent is working" while some were.
 */
export function keepAwakeLine(
  mode: 'while-working' | 'always' | 'never',
  state: { active: boolean; working: number; refused?: true },
): string {
  // Wanted, but the system would not hold its sleep off (#511's `refused`): the setting stays as chosen.
  if (state.refused) return 'cannot keep this computer awake here: the system refused';
  const working = `awake now · ${state.working} ${state.working === 1 ? 'agent' : 'agents'} working`;
  if (mode === 'while-working') return state.working > 0 ? working : 'sleeps as usual · no agent is working';
  if (state.active) return mode === 'always' ? 'awake while Tars is open' : working;
  return mode === 'never' ? 'sleeps as usual, even during a turn' : 'sleeps as usual · no agent is working';
}
