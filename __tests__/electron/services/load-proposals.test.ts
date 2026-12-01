import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { checkProposal, LOAD_REFUSAL_CODES, type ProposalContext } from '../../../electron/services/load-proposals';
import type { StandingApproval } from '../../../electron/services/load-standing';

/**
 * A window proposed through the back office (trace feature C3, part 4; the owner's decision of 01/12; the back
 * office's proposal resource, backoffice API.md § 9): Tars takes it only within the owner's standing approval and the
 * machine's limits, every field checked here, never trusted. A refusal carries a code, posted back to the back office.
 *
 * How it fails, written before the code:
 *  Q1. A malformed proposal is taken: a field missing, a number not whole or out of its bound, an id, install, model,
 *      endpoint or hash not of its shape, notAfter not after notBefore or more than 24 hours after it; or one carrying
 *      what a proposal never decides (a project, a task, a command, a prompt, a harness, a token): refused `invalid`.
 *      A feed's own fields (its state, reason and times) are not decisions and do not refuse it.
 *  Q2. One addressed to another install is taken: it is no proposal this install can read as its own (`invalid`).
 *  Q3. One is taken with no approval (`no_approval`) or after the owner withdrew it (`withdrawn`).
 *  Q4. One names another pool than the approved one, or the pool changed on disk since the approval (`pool_changed`).
 *  Q5. One runs on an endpoint or a model no approved project's grant runs (`endpoint_not_allowed`,
 *      `model_not_allowed`), or in an approved project that is no longer allowed (its repository private, its traces
 *      off, its endpoint no longer approved: `project_not_ready`); or it runs in a project whose grant runs another
 *      endpoint or model ("endpoint agents only": the proposal's endpoint and model choose the projects).
 *  Q6. One past a limit is taken: its rate (`rate_over`), its concurrency (`concurrent_over`), its length
 *      (`window_too_long`), or one window more than the day allows (`windows_per_day`); or one at a limit is refused.
 *  Q7. One is taken after its notAfter (`too_late`); or one before its notBefore is refused instead of waited for.
 *  Q8. One is taken while a window runs (`window_running`), or with the free disk under the floor or unknown
 *      (`disk_floor`).
 *  Q9. A taken one does not say the window it runs (its seed the same for the same proposal, so a window can be run
 *      again) and the projects it runs in.
 *  Q10. A refusal has no code from the closed list, or no detail saying why.
 * (The contract as the back office implements it, API.md § 9.5, 01/12, written before the code.)
 *  Q11. A model holding a control or bidi character (C0, DEL, C1, U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to
 *      U+2069) is taken: Tars shows the model to its owner, so it holds no line break, no terminal escape and nothing
 *      that reorders the text around it, as the back office refuses it (`invalid`). (The orchestrator's note of 01/12,
 *      from the Audit's #700 read, written before the code:) nor U+2028 or U+2029, the line and paragraph separators,
 *      which both sides let through and which break a line in the notification and the banner.
 *  Q12. A code outside the back office's closed list is posted (`wrong_install`, `approval_withdrawn`, `owner_stopped`,
 *      `endpoint_not_granted`, `model_not_granted`): the back office answers 422 and the answer is lost.
 * (The Audit's #700 I-1 as the orchestrator passed it on, 01/12: never show raw text. Written before the code.)
 *  Q13. A refusal's detail, which the window shows and the log keeps, echoes a field's name as sent: a key holding a
 *      control or bidi character, or one of any length, reaches the owner raw.
 */

const SHA = 'a'.repeat(64);
const INSTALL = '0b6f4c2e-8f3a-4d7b-9c1e-2a5d6e7f8a9b';
const NOW = Date.parse('2026-12-01T10:00:00Z');
const standing = (over: Partial<StandingApproval> = {}): StandingApproval => ({
  version: 1, projects: ['/work/pub', '/work/fresh', '/work/other'], limits: { maxRatePerHour: 6, maxConcurrent: 2, maxWindowsPerDay: 3, maxWindowMin: 120 },
  pool: { name: 'nightly', sha256: SHA }, approvedAt: Date.parse('2026-12-01T08:00:00Z'), ...over,
});
const ctx = (over: Partial<ProposalContext> = {}): ProposalContext => ({
  installId: INSTALL, now: NOW, standing: standing(), poolSha256Now: SHA,
  projects: [
    { path: '/work/pub', allowed: true, endpointId: 'ep-1', model: 'open-model-a' },
    { path: '/work/fresh', allowed: true, endpointId: 'ep-1', model: 'open-model-a' },
    { path: '/work/other', allowed: true, endpointId: 'ep-2', model: 'open-model-b' },
  ],
  windowRunning: false, windowsInLastDay: 0, freeDiskGb: 120, diskFloorGb: 15, ...over,
});
const proposal = (over: Record<string, unknown> = {}) => ({
  proposalId: 'w-1', install: INSTALL, model: 'open-model-a', endpointId: 'ep-1', ratePerHour: 4, maxConcurrent: 2, lengthMinutes: 60,
  poolSha256: SHA, notBefore: NOW - 60_000, notAfter: NOW + 3_600_000, ...over,
});
const outcome = (r: ReturnType<typeof checkProposal>) => (r.ok === true ? 'taken' : r.ok === 'later' ? 'later' : r.code);

describe('a proposed window', () => {
  it('Q1. malformed, or carrying what a proposal never decides: invalid; the feed\'s own fields are not decisions', () => {
    const bad: unknown[] = [null, 'x', [], 7, {}];
    for (const k of Object.keys(proposal())) {
      const rest: Record<string, unknown> = proposal();
      delete rest[k];
      bad.push(rest);
    }
    for (const k of ['ratePerHour', 'maxConcurrent', 'lengthMinutes', 'notBefore', 'notAfter']) {
      for (const v of [1.5, '6', true, null, Number.NaN, Number.POSITIVE_INFINITY]) bad.push(proposal({ [k]: v }));
    }
    bad.push(
      proposal({ ratePerHour: 0 }), proposal({ ratePerHour: 3601 }), proposal({ maxConcurrent: 0 }), proposal({ maxConcurrent: 17 }),
      proposal({ lengthMinutes: 0 }), proposal({ lengthMinutes: 1441 }), proposal({ notBefore: -1 }),
      proposal({ notAfter: NOW - 60_000 }), proposal({ notBefore: NOW, notAfter: NOW + 86_400_001 }),
      proposal({ proposalId: '' }), proposal({ proposalId: 'w/1' }), proposal({ proposalId: 'x'.repeat(129) }),
      proposal({ install: 'not-a-uuid' }), proposal({ install: INSTALL.toUpperCase() }),
      proposal({ model: '' }), proposal({ model: 'm'.repeat(201) }), proposal({ endpointId: 'ep/1' }), proposal({ poolSha256: 'A'.repeat(64) }),
    );
    for (const b of bad) expect(outcome(checkProposal(b, ctx())), JSON.stringify(b)).toBe('invalid');
    for (const field of ['project', 'projects', 'tasks', 'setup', 'test_cmd', 'command', 'prompt', 'harnesses', 'token', 'seed']) {
      const r = checkProposal(proposal({ [field]: 'anything' }), ctx());
      expect(outcome(r), field).toBe('invalid');
      expect(r.ok === false ? r.detail : '', field).toContain(field);
    }
    const fromFeed = proposal({ state: 'proposed', reason: null, proposedAt: NOW - 1000, decidedAt: null, endedAt: null });
    expect(outcome(checkProposal(fromFeed, ctx()))).toBe('taken');
    // #715's feed adds startedAt to every proposal, null until it is taken (found by the E2E at 36a914db5a: every
    // proposal was refused invalid). It decides nothing either.
    expect(outcome(checkProposal({ ...fromFeed, startedAt: null }, ctx()))).toBe('taken');
    // #724's feed adds the window's report to every proposal, null until the install sends one (API.md § 9.6; written
    // before the code): it decides nothing either, and a proposal carrying it is not refused for it.
    expect(outcome(checkProposal({ ...fromFeed, startedAt: null, report: null }, ctx()))).toBe('taken');
  });

  it('Q2. addressed to another install, or with no install of this Tars: invalid, saying so', () => {
    const other = checkProposal(proposal({ install: '00000000-0000-4000-8000-000000000000' }), ctx());
    expect(outcome(other)).toBe('invalid');
    expect(other.ok === false ? other.detail : '').toContain('another install');
    expect(outcome(checkProposal(proposal(), ctx({ installId: undefined })))).toBe('invalid');
  });

  it('Q3. with no approval, or one withdrawn: no_approval, withdrawn', () => {
    expect(outcome(checkProposal(proposal(), ctx({ standing: undefined })))).toBe('no_approval');
    expect(outcome(checkProposal(proposal(), ctx({ standing: standing({ withdrawnAt: NOW - 1 }) })))).toBe('withdrawn');
  });

  it('Q4. another pool, or the approved pool changed since: pool_changed', () => {
    expect(outcome(checkProposal(proposal({ poolSha256: 'b'.repeat(64) }), ctx()))).toBe('pool_changed');
    expect(outcome(checkProposal(proposal(), ctx({ poolSha256Now: 'c'.repeat(64) })))).toBe('pool_changed');
    expect(outcome(checkProposal(proposal(), ctx({ poolSha256Now: undefined })))).toBe('pool_changed');
  });

  it('Q5. an endpoint or model no grant runs; a project no longer allowed; only the projects of its endpoint and model', () => {
    expect(outcome(checkProposal(proposal({ endpointId: 'ep-9' }), ctx()))).toBe('endpoint_not_allowed');
    expect(outcome(checkProposal(proposal({ model: 'open-model-b' }), ctx()))).toBe('model_not_allowed');
    // A grant outside the approval is no grant here.
    expect(outcome(checkProposal(proposal({ endpointId: 'ep-2', model: 'open-model-b' }), ctx({ standing: standing({ projects: ['/work/pub'] }) })))).toBe('endpoint_not_allowed');
    const notReady = ctx({ projects: [{ path: '/work/pub', allowed: false, reason: 'its repository is private', endpointId: 'ep-1', model: 'open-model-a' }, ...ctx().projects.slice(1)] });
    const r = checkProposal(proposal(), notReady);
    expect(outcome(r)).toBe('project_not_ready');
    expect(r.ok === false ? r.detail : '').toContain('private');
    // The other endpoint's projects are not the window's: one of them not ready refuses nothing.
    const otherNotReady = ctx({ projects: [...ctx().projects.slice(0, 2), { path: '/work/other', allowed: false, reason: 'traces off', endpointId: 'ep-2', model: 'open-model-b' }] });
    const taken = checkProposal(proposal(), otherNotReady);
    expect(taken.ok === true && taken.projects).toEqual(['/work/pub', '/work/fresh']);
  });

  it('Q6. past a limit: rate_over, concurrent_over, window_too_long, windows_per_day; at a limit, taken', () => {
    expect(outcome(checkProposal(proposal({ ratePerHour: 7 }), ctx()))).toBe('rate_over');
    expect(outcome(checkProposal(proposal({ maxConcurrent: 3 }), ctx()))).toBe('concurrent_over');
    expect(outcome(checkProposal(proposal({ lengthMinutes: 121 }), ctx()))).toBe('window_too_long');
    expect(outcome(checkProposal(proposal(), ctx({ windowsInLastDay: 3 })))).toBe('windows_per_day');
    expect(outcome(checkProposal(proposal({ ratePerHour: 6, maxConcurrent: 2, lengthMinutes: 120 }), ctx({ windowsInLastDay: 2 })))).toBe('taken');
  });

  it('Q7. after its notAfter: too_late; before its notBefore: waited for, never refused', () => {
    expect(outcome(checkProposal(proposal({ notBefore: NOW - 7_200_000, notAfter: NOW }), ctx()))).toBe('too_late');
    const early = checkProposal(proposal({ notBefore: NOW + 600_000, notAfter: NOW + 3_600_000 }), ctx());
    expect(early).toEqual({ ok: 'later', id: 'w-1', at: NOW + 600_000 });
    // What refuses it whenever it starts refuses it at once.
    expect(outcome(checkProposal(proposal({ notBefore: NOW + 600_000, notAfter: NOW + 3_600_000, ratePerHour: 7 }), ctx()))).toBe('rate_over');
  });

  it('Q8. while a window runs: window_running; the disk under the floor, or unknown: disk_floor', () => {
    expect(outcome(checkProposal(proposal(), ctx({ windowRunning: true })))).toBe('window_running');
    const r = checkProposal(proposal(), ctx({ freeDiskGb: 14.2 }));
    expect(outcome(r)).toBe('disk_floor');
    expect(r.ok === false ? r.detail : '').toContain('14.2 GB free, under the 15 GB floor');
    const unknown = checkProposal(proposal(), ctx({ freeDiskGb: null }));
    expect(outcome(unknown)).toBe('disk_floor');
    // Said as unknown, never as "null GB free" (a mutant that lived: null < 15 holds in JavaScript).
    expect(unknown.ok === false ? unknown.detail : '').toBe('the free disk could not be read');
  });

  it('Q9. taken: its window, its seed from its id, and the projects of its endpoint and model', () => {
    const r = checkProposal(proposal(), ctx());
    const seed = createHash('sha256').update('w-1').digest().readUInt32BE(0);
    expect(r).toEqual({
      ok: true, id: 'w-1', projects: ['/work/pub', '/work/fresh'],
      window: expect.objectContaining({ rate_per_hour: 4, max_concurrent: 2, window_min: 60, seed, initial_sessions: 0, distribution: 'poisson' }),
    });
    const again = checkProposal(proposal(), ctx({ now: NOW + 1000 }));
    expect(again.ok === true && again.window.seed).toBe(seed);
  });

  it('Q10. every refusal has a code from the closed list and a detail', () => {
    const cases: Array<[unknown, ProposalContext]> = [
      [null, ctx()], [proposal(), ctx({ standing: undefined })], [proposal({ poolSha256: 'b'.repeat(64) }), ctx()],
      [proposal({ lengthMinutes: 500 }), ctx()], [proposal(), ctx({ windowRunning: true })], [proposal({ endpointId: 'ep-9' }), ctx()],
    ];
    for (const [p, c] of cases) {
      const r = checkProposal(p, c);
      expect(r.ok).toBe(false);
      if (r.ok !== false) continue;
      expect(LOAD_REFUSAL_CODES).toContain(r.code);
      expect(r.detail.length).toBeGreaterThan(0);
    }
  });

  it('Q11. a model with a control or bidi character: invalid', () => {
    for (const c of [0x00, 0x0a, 0x1b, 0x7f, 0x85, 0x9f, 0x61c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069].map(n => String.fromCodePoint(n))) {
      expect(outcome(checkProposal(proposal({ model: `open${c}model-a` }), ctx())), JSON.stringify(c)).toBe('invalid');
    }
    // Other characters a model's name may hold.
    expect(outcome(checkProposal(proposal({ model: 'open-model-a' }), ctx()))).toBe('taken');
    expect(outcome(checkProposal(proposal({ model: 'modèle/ünï:7b' }), ctx({ projects: [{ path: '/work/pub', allowed: true, endpointId: 'ep-1', model: 'modèle/ünï:7b' }] })))).toBe('taken');
  });

  it('Q13. an unknown field is refused without its name shown raw; a plain one is still named', () => {
    const raw = (s: string) => [...s].some((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x61c || (c >= 0x200e && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    });
    const hostile = `ask${String.fromCodePoint(0x202e)}gnp.exe${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x2028)}`;
    const long = 'k'.repeat(500);
    for (const key of [hostile, long]) {
      const r = checkProposal({ ...proposal(), [key]: 'x' }, ctx());
      expect(outcome(r)).toBe('invalid');
      const detail = r.ok === false ? r.detail : '';
      expect(raw(detail), JSON.stringify(detail)).toBe(false);
      expect(detail).not.toContain(key);
      expect(detail.length).toBeLessThan(300);
    }
    const plain = checkProposal({ ...proposal(), project: 'x' }, ctx());
    expect(plain.ok === false ? plain.detail : '').toContain('project');
  });

  it('Q12. every code the check gives on each of its paths is one the back office takes (API.md § 9.5)', () => {
    // backoffice/src/proposals.ts REFUSE_REASONS, as API.md § 9.5 lists them.
    const BACK_OFFICE = ['invalid', 'no_approval', 'withdrawn', 'stopped', 'pool_changed', 'project_not_allowed', 'project_not_ready',
      'model_not_allowed', 'endpoint_not_allowed', 'rate_over', 'concurrent_over', 'window_too_long', 'windows_per_day',
      'window_running', 'disk_floor', 'too_late'];
    const paths: Array<[unknown, ProposalContext]> = [
      [null, ctx()], [proposal({ install: '00000000-0000-4000-8000-000000000000' }), ctx()], [proposal({ notBefore: NOW - 7_200_000, notAfter: NOW }), ctx()],
      [proposal(), ctx({ standing: undefined })], [proposal(), ctx({ standing: standing({ withdrawnAt: NOW - 1 }) })], [proposal({ poolSha256: 'b'.repeat(64) }), ctx()],
      [proposal({ endpointId: 'ep-9' }), ctx()], [proposal({ model: 'open-model-b' }), ctx()],
      [proposal(), ctx({ projects: [{ path: '/work/pub', allowed: false, endpointId: 'ep-1', model: 'open-model-a' }] })],
      [proposal({ ratePerHour: 7 }), ctx()], [proposal({ maxConcurrent: 3 }), ctx()], [proposal({ lengthMinutes: 121 }), ctx()],
      [proposal(), ctx({ windowsInLastDay: 3 })], [proposal(), ctx({ windowRunning: true })], [proposal(), ctx({ freeDiskGb: 1 })],
    ];
    const given = paths.map(([p, c]) => outcome(checkProposal(p, c)));
    expect(given.filter(code => !BACK_OFFICE.includes(code))).toEqual([]);
    expect(new Set(given).size).toBe(paths.length - 1);
  });
});
