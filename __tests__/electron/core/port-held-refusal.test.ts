import { describe, it, expect, vi, beforeEach } from 'vitest';
import { noteApiPhase, apiListening, notListening, PortNotOurs, PORT_HELD_HEAD } from '../../../electron/core/api-listening';
import { clearNoTerminal, markNoTerminal, noTerminalAnswer } from '../../../electron/core/no-terminal';
import type { AgentStatus } from '../../../electron/types';

/**
 * A start refused because another process holds Tars's port says so on the agent, naming that process (the Audit's
 * sign-off of the design review's chapter 1: "start no agent until the API is Tars's own, and name the process
 * holding the port"). The gate itself is #541's (apiListening, G1 to G4 in api-server-port-retry.test.ts); before
 * this, its refusal was a bare Error with a fixed sentence: the window's start rejected, the agent was left as it was,
 * and nothing named the holder.
 *
 * How it can fail, written before the code:
 * R1. The refusal is not a PortNotOurs (code 'port_held'), or its words do not name the holder the API server last
 *     found (name and pid), or do not say no agent starts or resumes.
 * R2. The agent is left as it was: not 'error', no `error`, nothing saved, the window not told; asleep, it is set
 *     'error' and loses its asleep mark (as N2 for no terminal).
 * R3. The window's start rejects instead of answering { success: false, error, code: 'port_held' }.
 * R4. Once Tars holds its port and a terminal opened, the reason stays on the agent; or an error of another cause
 *     is cleared with it.
 * R5. The holder is kept after Tars listens: a later refusal (there is none while listening, but a stop and a new
 *     failure) names a process that no longer holds anything. Listening forgets it, whatever the caller passes
 *     (sharpened after the mutation bench: M4 survived while the test passed null itself).
 */

const agentAt = (status: AgentStatus['status']): AgentStatus => ({ id: 'a1', name: 'Harbor Worker', status, projectPath: '/p' } as AgentStatus);

beforeEach(() => { noteApiPhase('stopped', null); });

describe('a start refused because another process holds the port', () => {
  it('R1. is a PortNotOurs naming the holder, and says no agent starts or resumes', async () => {
    noteApiPhase('failed', { pid: 4242, name: 'node', user: null });
    expect(await apiListening()).toBe(false);
    const err = notListening();
    expect(err).toBeInstanceOf(PortNotOurs);
    expect(err.code).toBe('port_held');
    expect(err.message.startsWith(PORT_HELD_HEAD)).toBe(true);
    expect(err.message).toContain('node (pid 4242)');
    expect(err.message).toMatch(/no agent starts or resumes/);
  });

  it('R2. marks the agent error with the reason, saved and told; asleep, it stays asleep', () => {
    noteApiPhase('failed', { pid: 4242, name: 'node', user: null });
    const err = notListening();
    const agent = agentAt('idle');
    const save = vi.fn();
    const announce = vi.fn();
    expect(markNoTerminal(agent, err, save, announce)).toBe(true);
    expect(agent.status).toBe('error');
    expect(agent.error).toBe(err.message);
    expect(save).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(agent);

    const asleep = { ...agentAt('asleep'), asleepSince: '2026-12-08T10:00:00.000Z' };
    expect(markNoTerminal(asleep, err, vi.fn(), vi.fn())).toBe(true);
    expect(asleep.status).toBe('asleep');
    expect(asleep.asleepSince).toBe('2026-12-08T10:00:00.000Z');
    expect(asleep.error).toBe(err.message);
  });

  it('R3. the window\'s start is answered with the reason and port_held', () => {
    noteApiPhase('failed', { pid: 4242, name: 'node', user: null });
    const err = notListening();
    expect(noTerminalAnswer(err)).toEqual({ success: false, error: err.message, code: 'port_held' });
  });

  it('R4. a terminal opened clears this reason, and no other', () => {
    noteApiPhase('failed', null);
    const agent = { ...agentAt('idle'), error: notListening().message };
    clearNoTerminal(agent);
    expect(agent.error).toBeUndefined();
    const other = { ...agentAt('idle'), error: 'The folder is gone' };
    clearNoTerminal(other);
    expect(other.error).toBe('The folder is gone');
  });

  it('R5. once Tars listens the holder is forgotten', () => {
    noteApiPhase('failed', { pid: 4242, name: 'node', user: null });
    noteApiPhase('listening');
    noteApiPhase('failed');
    expect(notListening().message).not.toContain('4242');
  });
});
