import { create } from 'zustand';

/**
 * The first run held on screen while its one-click deploy runs and until the user has read what it did (2.0.8,
 * FRO-869; frame `First run (2.0.8) · states`, its row `deployed`). Its hosts show the first run while no project has
 * an agent; a deploy makes agents, so without this the panel and the sentences of each step would go before they are
 * read. Released by Continue, or when a deploy made nothing.
 */
export const useFirstRunHold = create<{ held: boolean; hold: (held: boolean) => void }>(set => ({
  held: false,
  hold: held => set({ held }),
}));
