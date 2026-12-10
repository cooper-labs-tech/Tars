import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn) },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '/tmp', isPackaged: false },
}));

import { agents } from '../../../electron/core/agent-manager';
import { createLessons, type Lessons } from '../../../electron/services/lessons';
import { resetLessonsStore } from '../../../electron/services/lessons-runtime';
import { registerLessonsHandlers } from '../../../electron/handlers/lessons-handlers';
import type { AgentStatus } from '../../../electron/types';

/**
 * The window's lessons IPCs (SECURITY.md §11).
 *
 * Every way it can fail, written before the code:
 * W1. A withdrawn lesson is not named to the running agents that were given it; or is named to an agent of
 *     another project (a project lesson), to an agent with no terminal, or to a corrector never given it.
 * W2. Promoting does not make the lesson every project's; a withdrawn lesson can be promoted back.
 * W3. The correctors are not set for that project alone, or an id that is no agent of the project is kept.
 * W4. The listing hands the window the tripwire, or a refusal's unmasked text; or a refusal's text or reason holding a
 *     name put on the private list after it was kept (masked when it was kept, with that day's names only); or a
 *     lesson accepted before its name was listed, whole (its text, the corrector's quote, what the correction was
 *     about), or without saying it is no longer given for it (`allowed`).
 * W5. An unknown id is reported done.
 * W6. A project's thread (the notices and weekly summaries the window shows in its inbox chat) holds another project's,
 *     or a refusal the owner was not told of; or answers anything but an empty thread for a project that is no string.
 * W7. Naming as corrector an agent that is not one of the project answers true, or keeps the rest of the list: the
 *     window could never say "Not named: ... Nothing changed." (#796). A corrector named before its agent left the
 *     project cannot be kept or removed; or, once removed, is named again.
 * W8. The listing hides that the lessons file could not be read, showing no lesson as if there were none; or says it
 *     with any of the file's content; or Retry (the listing asked again) does not read the file again; or the copy is
 *     not named as agents.json's are (the ISO time).
 * W9. While the correctors file cannot be read, naming correctors answers true or writes over it (every other
 *     project's correctors lost); or the correctors and the listing show no corrector without saying why.
 * W11. lessons:correctors does not answer the project's suggestions beside its correctors (default-correctors.ts):
 *     none in these cases, where the one name that is a reviewer's, AUDIT, is a corrector, or its agent is gone.
 * W10. A shape edited by hand that the load lets through makes the listing or the thread throw: a refusal without its
 *     text or reason, a summary's entries without their text, a correction's "about" that is not a string, a phone's
 *     record without its text.
 */

const A = '/projects/alpha';
const B = '/projects/beta';
let dir: string;
let store: Lessons;
let typed: Array<{ agentId: string; text: string }>;
const invoke = (channel: string, ...args: unknown[]) => ipc.handlers.get(channel)!({}, ...args);

function agent(id: string, projectPath: string, live = true): void {
  agents.set(id, { id, name: id.toUpperCase(), projectPath, role: 'worker', status: 'idle', ptyId: live ? `pty-${id}` : undefined } as unknown as AgentStatus);
}
function seed(over: Record<string, unknown> = {}) {
  const r = store.record({
    text: 'Before pushing to a pull request, check that it is still open.', projectPath: A, source: 'reviewer',
    learnedBy: { agentId: 'w', agentName: 'W', role: 'worker' }, correctedBy: { kind: 'agent', agentId: 'audit', agentName: 'AUDIT', via: 'message' },
    correction: { ref: `in-${Math.random()}`, quote: 'Check that the PR is still open first.', deliveredAt: new Date().toISOString() }, ...over,
  });
  if (!r.ok) throw new Error(r.code);
  return r.lesson;
}

let privateNames: string[];
const open = () => createLessons({
  file: path.join(dir, 'lessons.json'), correctorsFile: path.join(dir, 'lesson-correctors.json'),
  tripwireKey: () => Buffer.alloc(32, 5), names: () => ({ privateNames, fleetNames: [] }), writeDelayMs: 0,
});

beforeEach(() => {
  privateNames = ['Zorvana'];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-lessons-ipc-'));
  store = open();
  resetLessonsStore(store);
  agents.clear();
  agent('w', A);
  agent('w2', A);
  agent('asleep', A, false);
  agent('audit', A);
  agent('beta', B);
  typed = [];
  ipc.handlers.clear();
  registerLessonsHandlers({ typeNote: (agentId, text) => { typed.push({ agentId, text }); return true; } });
});
afterEach(() => {
  resetLessonsStore(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('W1. withdrawing names it to the running agents given it', () => {
  it('a project lesson: its project\'s live agents, not a corrector, not another project, not one without a terminal', async () => {
    store.setCorrectors(A, ['audit']);
    const l = seed();
    expect(await invoke('lessons:withdraw', l.id)).toBe(true);
    expect(typed.map(t => t.agentId).sort()).toEqual(['w', 'w2']);
    expect(typed[0].text).toBe('The lesson "Before pushing to a pull request, check that it is still open." was withdrawn by the owner: do not follow it.');
  });

  it('a promoted lesson: every project\'s live agents', async () => {
    const l = seed();
    await invoke('lessons:promote', l.id);
    await invoke('lessons:withdraw', l.id);
    expect(typed.map(t => t.agentId).sort()).toEqual(['audit', 'beta', 'w', 'w2']);
  });
});

describe('W2, W5. promote', () => {
  it('makes it every project\'s; an unknown id or a withdrawn lesson is not promoted', async () => {
    const l = seed();
    expect(await invoke('lessons:promote', 'ls-nope')).toBe(false);
    expect(await invoke('lessons:promote', l.id)).toBe(true);
    expect(store.list()[0].scope).toBe('global');
    const m = seed({ text: 'Run the tests before you report that a fix works.' });
    await invoke('lessons:withdraw', m.id);
    await invoke('lessons:promote', m.id);
    expect(store.list().find(x => x.id === m.id)?.scope).toBe('project');
    expect(await invoke('lessons:withdraw', 'ls-nope')).toBe(false);
  });
});

describe('W3, W7. correctors', () => {
  it('W3: set for one project, agents of that project only', async () => {
    expect(await invoke('lessons:correctors:set', A, ['audit'])).toBe(true);
    expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: ['audit'] });
    expect(await invoke('lessons:correctors', B)).toEqual({ suggested: [], correctors: [] });
  });

  it('W7: an agent not of the project answers false and changes nothing; one named before it left can be kept or removed', async () => {
    expect(await invoke('lessons:correctors:set', A, ['audit'])).toBe(true);
    for (const ids of [['audit', 'beta'], ['audit', 'nobody'], ['w', 42], 'audit']) {
      expect(await invoke('lessons:correctors:set', A, ids), JSON.stringify(ids)).toBe(false);
      expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: ['audit'] });
    }
    agents.delete('audit');
    expect(await invoke('lessons:correctors:set', A, ['audit', 'w'])).toBe(true);
    expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: ['audit', 'w'] });
    expect(await invoke('lessons:correctors:set', A, ['w'])).toBe(true);
    expect(await invoke('lessons:correctors:set', A, ['audit', 'w'])).toBe(false);
    expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: ['w'] });
  });
});

describe('W4. the listing', () => {
  it("W4: a lesson accepted before its name was listed is shown masked with today's names, and said not to be given", async () => {
    const named = seed({
      text: 'Before the Quillon release, read the whole checklist twice and note each gap.',
      correction: { ref: 'in-q', quote: 'Quillon wants the whole checklist read first.', deliveredAt: new Date().toISOString(), about: 'the Quillon release' },
    });
    const plain = seed();
    privateNames.push('Quillon');
    const out = await invoke('lessons:list') as { lessons: Array<{ id: string; text: string; allowed: boolean; correction: { quote: string; about?: string } }> };
    expect(JSON.stringify(out.lessons)).not.toMatch(/quillon/i);
    const shown = out.lessons.find(l => l.id === named.id)!;
    expect([shown.text, shown.correction.quote, shown.correction.about, shown.allowed]).toEqual([
      'Before the [masked] release, read the whole checklist twice and note each gap.',
      '[masked] wants the whole checklist read first.', 'the [masked] release', false,
    ]);
    expect(out.lessons.find(l => l.id === plain.id)?.allowed).toBe(true);
    // Shown masked, kept as it was.
    expect(store.list().find(l => l.id === named.id)?.text).toContain('Quillon');
  });

  it("W4: a refusal kept before a name was listed is shown masked with today's names", async () => {
    store.refuse({ agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'code: ask Quillon', text: 'Ask Quillon-api first.' });
    privateNames.push('Quillon');
    const out = await invoke('lessons:list') as { refusals: Array<{ text: string; detail: string }> };
    expect(out.refusals.map(r => [r.text, r.detail])).toEqual([['Ask [masked]-api first.', 'code: ask [masked]']]);
  });

  it('no tripwire, the refusals masked, the untrusted count', async () => {
    seed();
    store.refuse({ agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'name', text: 'Ask [masked] first.' });
    const out = await invoke('lessons:list') as { lessons: Array<Record<string, unknown>>; refusals: Array<{ text: string }>; untrusted: number };
    expect(out.lessons).toHaveLength(1);
    expect(out.lessons[0]).not.toHaveProperty('tripwire');
    expect(JSON.stringify(out)).not.toContain('Zorvana');
    expect(out.untrusted).toBe(0);
  });
});

describe("W6. a project's thread", () => {
  it("its notices only, that project's; empty for anything but a string", async () => {
    const at = '2026-12-07T09:00:00.000Z';
    store.refuse({ id: 'lr-a', agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', detail: 'code: x', text: 'Run it first.' });
    store.refuse({ id: 'lr-quiet', agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_stale', detail: 'stale', text: 'Run it first.' });
    store.refuse({ id: 'lr-b', agentId: 'beta', agentName: 'BETA', projectPath: B, code: 'lesson_refused', detail: 'code: x', text: 'Run it first.' });
    expect(store.noteRefusal('lr-a', { notifiedAt: at })).toBe(true);
    expect(store.noteRefusal('lr-b', { notifiedAt: at })).toBe(true);
    expect(store.noteRefusal('lr-none', { notifiedAt: at })).toBe(false);
    const out = await invoke('lessons:thread', A) as { notices: Array<{ id: string; notifiedAt: string }>; summaries: unknown[] };
    expect(out.notices.map(n => [n.id, n.notifiedAt])).toEqual([['lr-a', at]]);
    expect(out.summaries).toEqual([]);
    for (const bad of [42, undefined, null, { projectPath: A }]) expect(await invoke('lessons:thread', bad)).toEqual({ notices: [], summaries: [] });
  });
});

describe('W8. the listing when the lessons file could not be read', () => {
  it("says so by the copy's name and none of the file; asked again once the file reads, it lists it", async () => {
    const file = path.join(dir, 'lessons.json');
    expect((await invoke('lessons:list') as { loadFailure?: unknown }).loadFailure).toBeUndefined();
    fs.writeFileSync(file, '{"version":1,"lessons":[{"text":"Ask Zorvana');
    store = open();
    resetLessonsStore(store);
    const out = await invoke('lessons:list') as { lessons: unknown[]; loadFailure?: { reason: string; setAside?: string } };
    expect(out.lessons).toEqual([]);
    expect(out.loadFailure).toEqual({ reason: 'unparsable', setAside: expect.stringMatching(/^lessons\.json\.unreadable-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/) });
    expect(JSON.stringify(out)).not.toContain('Zorvana');
    fs.writeFileSync(file, `${JSON.stringify({ version: 1, lessons: [], refusals: [{ id: 'lr-a', at: '2026-12-07T09:00:00.000Z', agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_stale', detail: 'stale', text: 'Run it.' }] })}\n`);
    const again = await invoke('lessons:list') as { refusals: Array<{ id: string }>; loadFailure?: unknown };
    expect(again.loadFailure).toBeUndefined();
    expect(again.refusals.map(r => r.id)).toEqual(['lr-a']);
  });
});

describe('W9. the correctors when their file could not be read', () => {
  it('naming answers false and writes nothing; the correctors and the listing say why, by the copy\'s name', async () => {
    const file = path.join(dir, 'lesson-correctors.json');
    const text = '{"version":1,"projects":{"/projects/beta":["b1"],"/projects/alpha":["audit"';
    fs.writeFileSync(file, text);
    expect(await invoke('lessons:correctors:set', A, ['audit'])).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    const failure = { reason: 'unparsable', setAside: expect.stringMatching(/^lesson-correctors\.json\.unreadable-/) };
    expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: [], loadFailure: failure });
    const out = await invoke('lessons:list') as { correctorsLoadFailure?: unknown; loadFailure?: unknown };
    expect(out.correctorsLoadFailure).toEqual(failure);
    expect(out.loadFailure).toBeUndefined();
    fs.writeFileSync(file, '{"version":1,"projects":{"/projects/beta":["b1"]}}');
    expect(await invoke('lessons:correctors:set', A, ['audit'])).toBe(true);
    expect(await invoke('lessons:correctors', A)).toEqual({ suggested: [], correctors: ['audit'] });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).projects['/projects/beta']).toEqual(['b1']);
  });
});

describe('W10. a shape edited by hand that the load lets through', () => {
  it('the listing and the thread show a missing or non-string text as empty, and never throw', async () => {
    const lesson = seed();
    store.flush();
    const file = path.join(dir, 'lessons.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.lessons[0].correction.about = 42;
    const at = '2026-12-07T09:00:00.000Z';
    saved.refusals = [{ id: 'lr-a', at, agentId: 'w', agentName: 'W', projectPath: A, code: 'lesson_refused', notifiedAt: at, phone: { text: 7, leftOut: false, state: 'sent', at } }];
    saved.summaries = [{
      id: 'lsum-a', projectPath: A, from: at, to: at, sentAt: at,
      learned: [{ id: lesson.id, about: ['x'] }], drawnAgain: [{ id: lesson.id }], refusals: [{ id: 'lr-a' }], phone: { leftOut: true, state: 'sent', at },
    }];
    fs.writeFileSync(file, JSON.stringify(saved));
    store = open();
    resetLessonsStore(store);
    expect(store.loadFailure()).toBeUndefined();
    type Listed = { lessons: Array<{ correction: { about?: unknown } }>; refusals: Array<{ text: unknown; detail: unknown }> };
    const list = await invoke('lessons:list') as Listed;
    expect(list.lessons[0].correction.about).toBe('');
    expect(list.refusals.map(r => [r.text, r.detail])).toEqual([['', '']]);
    type Shown = { text: unknown; detail?: unknown; quote?: unknown; about?: unknown; phone?: { text: unknown } };
    const thread = await invoke('lessons:thread', A) as {
      notices: Shown[]; summaries: Array<{ learned: Shown[]; drawnAgain: Shown[]; refusals: Shown[]; phone?: { text: unknown } }>;
    };
    const [n] = thread.notices;
    expect([n.text, n.detail, n.phone?.text]).toEqual(['', '', '']);
    const [s] = thread.summaries;
    expect([s.learned[0].text, s.learned[0].quote, s.learned[0].about, s.drawnAgain[0].text]).toEqual(['', '', '', '']);
    expect([s.refusals[0].text, s.refusals[0].detail, s.phone?.text]).toEqual(['', '', '']);
  });
});
