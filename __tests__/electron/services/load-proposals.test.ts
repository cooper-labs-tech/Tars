import { describe, it, expect } from 'vitest';
import { checkProposal, LOAD_REFUSAL_CODES, type ProposalContext } from '../../../electron/services/load-proposals';
import type { StandingApproval } from '../../../electron/services/load-standing';

/**
 * A window proposed by the back office (trace feature C3, part 4; the owner's decision of 01/12): Tars takes it only
 * within the owner's standing approval and the machine's limits, every field checked here, never trusted. A refusal
 * carries a code, posted back to the back office.
 *
 * How it fails, written before the code:
 *  Q1. A malformed proposal is taken, or one carrying what a proposal never decides (a task, a setup or test command,
 *      a prompt, a project's path on this machine, an endpoint or a harness): a proposal only says when and how hard,
 *      within the approval. Refused `invalid`.
 *  Q2. One is taken with no approval (`no_approval`) or after the owner withdrew it (`withdrawn`).
 *  Q3. One names another pool than the approved one, or the pool changed on disk since the approval (`pool_changed`):
 *      a changed pool needs a new approval.
 *  Q4. One names a repository the approval does not hold (`project_not_allowed`), or an approved project that is no
 *      longer allowed (its repository private, its traces off, its endpoint gone: `project_not_ready`).
 *  Q5. One past a limit is taken: its rate (`rate_over`), its concurrency (`concurrent_over`), its length
 *      (`window_too_long`), or one window more than the day allows (`windows_per_day`); or one at a limit is refused.
 *  Q6. One is taken while a window runs (`window_running`), or with the free disk under the floor or unknown
 *      (`disk_floor`).
 *  Q7. A taken one does not say the window it runs and the projects it runs in.
 *  Q8. A refusal has no code from the closed list, or no detail saying why.
 */

const SHA = 'a'.repeat(64);
const standing = (over: Partial<StandingApproval> = {}): StandingApproval => ({
  version: 1, projects: ['/work/pub', '/work/fresh'], limits: { maxRatePerHour: 6, maxConcurrent: 2, maxWindowsPerDay: 3, maxWindowMin: 120 },
  pool: { name: 'nightly', sha256: SHA }, approvedAt: Date.parse('2026-12-01T08:00:00Z'), ...over,
});
const ctx = (over: Partial<ProposalContext> = {}): ProposalContext => ({
  standing: standing(), poolSha256Now: SHA,
  projects: [{ path: '/work/pub', repo: 'example-org/pub', allowed: true }, { path: '/work/fresh', repo: 'example-org/fresh', allowed: true }],
  windowRunning: false, windowsInLastDay: 0, freeDiskGb: 120, diskFloorGb: 15, ...over,
});
const proposal = (over: Record<string, unknown> = {}, window: Record<string, unknown> = {}) => ({
  id: 'prop-1', pool_sha256: SHA, window: { rate_per_hour: 4, max_concurrent: 2, window_min: 60, initial_sessions: 1, seed: 7, ...window }, ...over,
});
const refused = (r: ReturnType<typeof checkProposal>) => (r.ok ? 'taken' : r.code);

describe('a proposed window', () => {
  it('Q1. malformed, or carrying what a proposal never decides: invalid', () => {
    for (const bad of [null, 'x', [], {}, proposal({ id: '' }), proposal({ id: 'x'.repeat(200) }), proposal({ pool_sha256: 'nope' }), proposal({}, { window_min: 0 }),
      proposal({}, { rate_per_hour: 'fast' }), proposal({ window: undefined }), proposal({ repos: 'example-org/pub' }), proposal({ repos: [7] })]) {
      expect(refused(checkProposal(bad, ctx())), JSON.stringify(bad)).toBe('invalid');
    }
    for (const field of ['tasks', 'setup', 'test_cmd', 'prompt', 'project', 'projects', 'endpointId', 'model', 'harnesses']) {
      const r = checkProposal(proposal({ [field]: field === 'tasks' ? [{ task_id: 'x' }] : 'anything' }), ctx());
      expect(refused(r), field).toBe('invalid');
      expect(r.ok ? '' : r.detail, field).toContain(field);
    }
    expect(refused(checkProposal(proposal({}, { setup: ['rm -rf /'] }), ctx()))).toBe('invalid');
  });

  it('Q2. with no approval, or one withdrawn: no_approval, withdrawn', () => {
    expect(refused(checkProposal(proposal(), ctx({ standing: undefined })))).toBe('no_approval');
    expect(refused(checkProposal(proposal(), ctx({ standing: standing({ withdrawnAt: Date.parse('2026-12-01T09:00:00Z') }) })))).toBe('withdrawn');
  });

  it('Q3. another pool, or the approved pool changed since: pool_changed', () => {
    expect(refused(checkProposal(proposal({ pool_sha256: 'b'.repeat(64) }), ctx()))).toBe('pool_changed');
    expect(refused(checkProposal(proposal(), ctx({ poolSha256Now: 'c'.repeat(64) })))).toBe('pool_changed');
    expect(refused(checkProposal(proposal(), ctx({ poolSha256Now: undefined })))).toBe('pool_changed');
  });

  it('Q4. a repository not approved: project_not_allowed; an approved one no longer allowed: project_not_ready', () => {
    expect(refused(checkProposal(proposal({ repos: ['example-org/private-stuff'] }), ctx()))).toBe('project_not_allowed');
    const notReady = ctx({ projects: [{ path: '/work/pub', repo: 'example-org/pub', allowed: false, reason: 'its repository is private' }, { path: '/work/fresh', repo: 'example-org/fresh', allowed: true }] });
    const r = checkProposal(proposal({ repos: ['example-org/pub'] }), notReady);
    expect(refused(r)).toBe('project_not_ready');
    expect(r.ok ? '' : r.detail).toContain('private');
    // Without a choice of repositories, every approved one is meant: one not ready refuses the window too.
    expect(refused(checkProposal(proposal(), notReady))).toBe('project_not_ready');
  });

  it('Q5. past a limit: rate_over, concurrent_over, window_too_long, windows_per_day; at a limit, taken', () => {
    expect(refused(checkProposal(proposal({}, { rate_per_hour: 6.5 }), ctx()))).toBe('rate_over');
    expect(refused(checkProposal(proposal({}, { max_concurrent: 3, initial_sessions: 1 }), ctx()))).toBe('concurrent_over');
    expect(refused(checkProposal(proposal({}, { window_min: 121 }), ctx()))).toBe('window_too_long');
    expect(refused(checkProposal(proposal(), ctx({ windowsInLastDay: 3 })))).toBe('windows_per_day');
    expect(refused(checkProposal(proposal({}, { rate_per_hour: 6, max_concurrent: 2, window_min: 120 }), ctx({ windowsInLastDay: 2 })))).toBe('taken');
  });

  it('Q6. while a window runs: window_running; the disk under the floor, or unknown: disk_floor', () => {
    expect(refused(checkProposal(proposal(), ctx({ windowRunning: true })))).toBe('window_running');
    const r = checkProposal(proposal(), ctx({ freeDiskGb: 14.2 }));
    expect(refused(r)).toBe('disk_floor');
    expect(r.ok ? '' : r.detail).toContain('14.2 GB free, under the 15 GB floor');
    expect(refused(checkProposal(proposal(), ctx({ freeDiskGb: null })))).toBe('disk_floor');
  });

  it('Q7. taken: the window it runs and the projects it runs in', () => {
    const r = checkProposal(proposal({ repos: ['example-org/fresh'] }), ctx());
    expect(r).toEqual({ ok: true, id: 'prop-1', window: { rate_per_hour: 4, max_concurrent: 2, window_min: 60, initial_sessions: 1, seed: 7 }, projects: ['/work/fresh'] });
    const all = checkProposal(proposal(), ctx());
    expect(all.ok && all.projects).toEqual(['/work/pub', '/work/fresh']);
  });

  it('Q8. every refusal has a code from the closed list and a detail', () => {
    const cases: Array<[unknown, ProposalContext]> = [
      [null, ctx()], [proposal(), ctx({ standing: undefined })], [proposal({ pool_sha256: 'b'.repeat(64) }), ctx()],
      [proposal({}, { window_min: 500 }), ctx()], [proposal(), ctx({ windowRunning: true })],
    ];
    for (const [p, c] of cases) {
      const r = checkProposal(p, c);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(LOAD_REFUSAL_CODES).toContain(r.code);
      expect(r.detail.length).toBeGreaterThan(0);
    }
  });
});
