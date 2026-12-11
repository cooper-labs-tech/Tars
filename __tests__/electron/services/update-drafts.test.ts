import { describe, it, expect, beforeEach } from 'vitest';
import { collectDrafts, holdDrafts, putBackDraft, heldDrafts, PASTE_START, PASTE_END } from '../../../electron/services/update-drafts';
import type { Draft } from '../../../electron/core/input-draft';

/**
 * U3 of e2e/update-restart-keeps-work.spec.ts (BAC-679): a line typed in an agent's terminal and not sent survives a
 * restart to install an update. At the quit, Tars keeps each draft its model of the field vouches for
 * (core/input-draft.ts); when that agent's next session registers, it puts the draft back in the field, as a paste,
 * never submitted.
 *
 * Every way it can fail, written before the code:
 * D1. A draft Tars is not sure of (`pending`, `unknown`) is kept and typed back wrong; an empty one is typed; one long
 *     enough to show as `[Pasted text #N]` (more than 800 characters, or four lines) comes back as that placeholder.
 * D2. A draft goes back into another agent's terminal, twice, or with a carriage return that sends it.
 * D3. A field the person has typed in since the new session started is written over: the draft is then shown in the
 *     agent's output instead, never typed.
 * D4. A draft is kept for longer than the one launch after the update: a later session gets it again.
 */

const known = (text: string): Draft => ({ text, cursor: text.length, state: 'known' });

describe('which drafts are kept at a quit for an update', () => {
  it('D1. only drafts Tars is sure of, not empty, that will not come back as [Pasted text]', () => {
    const drafts = new Map<string, Draft>([
      ['a', known('fix the login test')],
      ['empty', known('   ')],
      ['pending', { text: 'half', cursor: 4, state: 'pending' }],
      ['unknown', { text: '', cursor: 0, state: 'unknown' }],
      ['long', known('x'.repeat(801))],
      ['lines', known('one\ntwo\nthree\nfour')],
      ['three', known('one\ntwo\nthree')],
    ]);
    expect(collectDrafts([...drafts.keys()], (id) => drafts.get(id))).toEqual([
      { agentId: 'a', text: 'fix the login test' },
      { agentId: 'three', text: 'one\ntwo\nthree' },
    ]);
  });
});

describe('putting a draft back', () => {
  let writes: Array<{ id: string; data: string }>;
  let notes: Array<{ id: string; text: string }>;
  let fields: Map<string, Draft>;
  const deps = () => ({
    field: (id: string) => fields.get(id),
    type: (id: string, data: string) => { writes.push({ id, data }); },
    note: (id: string, text: string) => { notes.push({ id, text }); },
  });

  beforeEach(() => {
    writes = []; notes = []; fields = new Map();
    holdDrafts([{ agentId: 'a', text: 'fix the login test' }, { agentId: 'b', text: 'second' }]);
  });

  it('D2. into its own agent\'s field, once, as a paste, never sent', () => {
    fields.set('a', known(''));
    expect(putBackDraft('a', deps())).toBe('typed');
    expect(writes).toEqual([{ id: 'a', data: `${PASTE_START}fix the login test${PASTE_END}` }]);
    expect(writes[0].data).not.toMatch(/\r/);
    expect(putBackDraft('a', deps())).toBe('none');
    expect(writes).toHaveLength(1);
    expect(heldDrafts().map((d) => d.agentId)).toEqual(['b']);
  });

  it('D3. a field the person typed in since is left alone, and the draft is shown instead', () => {
    fields.set('b', known('typed already'));
    expect(putBackDraft('b', deps())).toBe('shown');
    expect(writes).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toContain('second');
    expect(notes[0].text).toMatch(/^\[Tars\]/);
  });

  it('D3. a field Tars cannot read is left alone too', () => {
    fields.set('a', { text: '', cursor: 0, state: 'unknown' });
    expect(putBackDraft('a', deps())).toBe('shown');
    expect(writes).toEqual([]);
  });

  it('D4. holding the drafts of a later launch drops those of the one before', () => {
    holdDrafts([]);
    fields.set('a', known(''));
    expect(putBackDraft('a', deps())).toBe('none');
  });
});
