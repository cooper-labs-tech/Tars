import type { Draft } from '../core/input-draft';

/**
 * A line typed in an agent's terminal and not sent survives a restart to install an update (BAC-679, U3 of
 * e2e/update-restart-keeps-work.spec.ts). At the quit, the drafts Tars's model of the field vouches for are kept in
 * the run record (services/run-state.ts, ~/.tars-private); at the next launch they are held here, and each goes back
 * into its agent's field when that agent's next session registers (hooks-routes.ts), as a paste, never sent.
 *
 * Only what the model is sure of: a field it cannot read is never typed into, as everywhere else in Tars
 * (writeProgrammaticInput). Nor a draft Claude Code would show back as `[Pasted text #N]` (more than 800 characters,
 * or four lines: input-draft.ts's measures): it would not be the text the person had typed.
 */

export interface KeptDraft { agentId: string; text: string }

/** Bracketed paste, as xterm sends a paste: the CLI takes the text as typed, newlines included, and submits nothing. */
export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';
const PASTE_MAX_CHARS = 800;
const PASTE_MAX_LINES = 3;

/** At a quit for an update: the drafts worth putting back. */
export function collectDrafts(agentIds: Iterable<string>, fieldOf: (agentId: string) => Draft | undefined): KeptDraft[] {
  const kept: KeptDraft[] = [];
  for (const agentId of agentIds) {
    const draft = fieldOf(agentId);
    if (!draft || draft.state !== 'known' || !draft.text.trim()) continue;
    if (draft.text.length > PASTE_MAX_CHARS || draft.text.split('\n').length > PASTE_MAX_LINES) continue;
    kept.push({ agentId, text: draft.text });
  }
  return kept;
}

let held = new Map<string, string>();

/** At launch: the drafts the last run kept, for this launch only. */
export function holdDrafts(drafts: KeptDraft[]): void {
  held = new Map(drafts.map((d) => [d.agentId, d.text]));
}

/** The drafts not yet put back. */
export function heldDrafts(): KeptDraft[] {
  return [...held].map(([agentId, text]) => ({ agentId, text }));
}

export interface PutBackDeps {
  /** The agent's field as the model has it now. */
  field: (agentId: string) => Draft | undefined;
  /** Writes into the agent's terminal as the person's own keys (pty-manager.ts writeHumanInput), so the model follows. */
  type: (agentId: string, data: string) => void;
  /** A line in the agent's output, where the person reads it. */
  note: (agentId: string, text: string) => void;
}

/**
 * When an agent's session registers: its kept draft, typed back into an empty field, or shown when the field holds
 * something already or cannot be read. Once: the draft is let go either way.
 */
export function putBackDraft(agentId: string, deps: PutBackDeps): 'typed' | 'shown' | 'none' {
  const text = held.get(agentId);
  if (text === undefined) return 'none';
  held.delete(agentId);
  const field = deps.field(agentId);
  if (field && field.state === 'known' && field.text === '') {
    deps.type(agentId, `${PASTE_START}${text}${PASTE_END}`);
    return 'typed';
  }
  deps.note(agentId, `[Tars] Your unsent draft from before the update, not put back because the field was not empty: ${text}`);
  return 'shown';
}
