'use client';

import { useState } from 'react';
import type { AgentStatus } from '@/types/electron';

export type AskPhase = 'answers' | 'sending' | 'late';

/**
 * Answering an agent's held question from the window (Home's ask, a chat's ask): Allow once or Decline, through the
 * state mod's question (agent:answerPermission). Each question starts at `answers`; while one answer is on its way
 * the other is off; taken, the buttons stay off until the agent's next state takes the question away; not taken,
 * the phase is `late`, Tars no longer holding it.
 */
export function useAskAnswer(agent: AgentStatus): { phase: AskPhase; answer: (decision: 'allow' | 'deny') => Promise<void> } {
  const askedAt = agent.permissionAsk?.askedAt;
  const [state, setState] = useState<{ of: string | undefined; phase: AskPhase }>({ of: askedAt, phase: 'answers' });
  const phase = state.of === askedAt ? state.phase : 'answers';

  const answer = async (decision: 'allow' | 'deny') => {
    if (phase !== 'answers') return;
    setState({ of: askedAt, phase: 'sending' });
    let taken = false;
    try {
      const result = await window.electronAPI?.agent?.answerPermission?.(agent.id, decision);
      taken = result?.success === true;
    } catch {
      taken = false;
    }
    if (!taken) setState({ of: askedAt, phase: 'late' });
  };

  return { phase, answer };
}
