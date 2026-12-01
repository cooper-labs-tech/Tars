import { describe, it, expect, vi } from 'vitest';

/**
 * Review and a load agent's worktree (the load-window sandbox plan's I-8, written before the code). Review runs git in
 * any folder it may review, and an agent's own folder is one of them (review-handlers.ts reviewablePaths). A load
 * agent's worktree is a session's: its `.git` is in it and the session can rewrite it, so Tars's git there must take
 * the engine's checked path (load-engine.ts, C2) or none.
 *
 * How it fails:
 *  V1. A load agent's worktree is reviewable, so the window can have Tars run git in it.
 *  V2. Its project stops being reviewable, or another agent's worktree does.
 */

const agents = new Map<string, Record<string, unknown>>([
  ['load-1', { id: 'load-1', name: 'Load 1', load: true, projectPath: '/work/atlas', worktreePath: '/work/atlas/.worktrees/load/r1/t-1' }],
  ['work-1', { id: 'work-1', name: 'Worker', projectPath: '/work/atlas', worktreePath: '/work/atlas/.worktrees/feat-x' }],
]);
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock('../../../electron/core/agent-manager', () => ({ agents }));

describe('Review and a load agent\'s worktree (I-8)', () => {
  it('V1, V2: a load agent\'s worktree is not reviewable; its project and another agent\'s worktree are', async () => {
    const { reviewablePaths, refuseUnknownRepository } = await import('../../../electron/handlers/review-handlers');
    const paths = reviewablePaths();
    expect(paths.has('/work/atlas/.worktrees/load/r1/t-1')).toBe(false);
    expect(refuseUnknownRepository('/work/atlas/.worktrees/load/r1/t-1')).toMatchObject({ success: false });
    expect(paths.has('/work/atlas')).toBe(true);
    expect(paths.has('/work/atlas/.worktrees/feat-x')).toBe(true);
  });
});
