'use client';

import { useState } from 'react';
import { AgentMark, Button } from '@/components/ui';
import { permissionAskLine } from '@/lib/permission-ask';
import type { AgentStatus } from '@/types/electron';

type Phase = 'answers' | 'sending' | 'late';

/**
 * The question waiting longest, on top of Home (`Ask` in `B · Home`): who asks and
 * what, whole, line by line, and the two answers, 44 high. Allow once runs the
 * call, Decline refuses it, through the state mod's question (agent:answerPermission),
 * as the agent window's notice does. A file tool's content withheld from Tars is
 * never allowed from here: only declined, or answered in the terminal. Once
 * answered, the agent's next state takes the banner away; a question Tars no
 * longer holds says so.
 */
export function HomeAsk({ agent }: { agent: AgentStatus }) {
  const askedAt = agent.permissionAsk?.askedAt;
  const [state, setState] = useState<{ of: string | undefined; phase: Phase }>({ of: askedAt, phase: 'answers' });
  const phase = state.of === askedAt ? state.phase : 'answers';
  const line = permissionAskLine(agent);
  if (!line || !agent.permissionAsk) return null;

  const tool = agent.permissionAsk.tool;
  const withheld = agent.permissionAsk.withheld === true;
  const name = agent.name || agent.id;
  const heading = tool === 'Bash' ? `${name} asks to run a command` : `${name} asks to use ${tool}`;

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
    // Taken: the buttons stay off until the agent's next state takes the banner away.
    if (!taken) setState({ of: askedAt, phase: 'late' });
  };

  return (
    <section
      aria-label={heading}
      data-home-ask={agent.id}
      title={line.title}
      className="flex items-center gap-6 py-6 px-7 bg-accent-dim shrink-0"
    >
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        <h2 className="flex items-center gap-2.5 text-[18px] font-semibold leading-[1.45] tracking-[-0.3px] text-accent-ink">
          <AgentMark name={name} orchestrator={agent.role === 'orchestrator'} />
          {heading}
        </h2>
        {line.lines.length > 0 && (
          <div className="font-mono text-[13.5px] leading-[1.45] text-foreground break-all">
            {line.lines.map((text, i) => <p key={i} className="whitespace-pre-wrap">{text}</p>)}
          </div>
        )}
        {withheld && agent.permissionAsk.withheldWhy && (
          <p className="font-mono text-[11.5px] text-text-muted">{agent.permissionAsk.withheldWhy}</p>
        )}
        {phase === 'late' && (
          <p className="text-[13.5px] text-text-secondary">Tars no longer holds this question: if its terminal asks, answer there.</p>
        )}
      </div>
      <Button variant="secondary" size="lg" disabled={phase !== 'answers'} onClick={() => { void answer('deny'); }}>
        Decline
      </Button>
      {!withheld && (
        <Button variant="primary" size="lg" disabled={phase !== 'answers'} onClick={() => { void answer('allow'); }}>
          Allow once
        </Button>
      )}
    </section>
  );
}
