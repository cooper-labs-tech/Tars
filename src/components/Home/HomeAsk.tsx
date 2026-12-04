'use client';

import { useEffect, useState } from 'react';
import { AgentMark, Button } from '@/components/ui';
import { permissionAskLine } from '@/lib/permission-ask';
import { callCaption, withheldLines } from '@/lib/home';
import type { AgentStatus } from '@/types/electron';

type Phase = 'answers' | 'sending' | 'late';

/**
 * The question waiting longest, on top of Home (`Ask` in `B · Home`): who asks and
 * what, whole, line by line, and the two answers, 44 high. Allow once runs the
 * call, Decline refuses it, through the state mod's question (agent:answerPermission),
 * as the agent window's notice does. A long call scrolls inside its block, with
 * how many lines it holds (`B · Home, a long call`). A file tool's content withheld
 * from Tars is never allowed from here: only declined, or answered in the
 * terminal, and the banner says why (`B · Home, a call withheld`). Once
 * answered, the agent's next state takes the banner away; a question Tars no
 * longer holds says so.
 */
/**
 * Whether a block shows less than it holds, measured: on the block and on what it holds, so a change of width, of
 * call, or of font is read again. A call of one line wraps past the block as surely as forty do (the Audit's S2).
 */
function useOverflows(): [boolean, (el: HTMLDivElement | null) => void] {
  const [block, setBlock] = useState<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    if (!block) { setOverflows(false); return; }
    const measure = () => setOverflows(block.scrollHeight > block.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(block);
    if (block.firstElementChild) observer.observe(block.firstElementChild);
    return () => observer.disconnect();
  }, [block]);
  return [overflows, setBlock];
}

export function HomeAsk({ agent }: { agent: AgentStatus }) {
  const askedAt = agent.permissionAsk?.askedAt;
  const [state, setState] = useState<{ of: string | undefined; phase: Phase }>({ of: askedAt, phase: 'answers' });
  const phase = state.of === askedAt ? state.phase : 'answers';
  const [overflows, callBlock] = useOverflows();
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
          // At most 8 lines, 160 high, then it scrolls inside the block: the answers and the terminal
          // in front keep their place whatever the call's length (`B · Home, a long call`).
          <div
            ref={callBlock}
            data-home-call
            tabIndex={0}
            aria-label="The call"
            className="max-h-[160px] overflow-y-auto font-mono text-[13.5px] leading-[1.45] text-foreground break-all"
          >
            <div>{line.lines.map((text, i) => <p key={i} className="whitespace-pre-wrap">{text}</p>)}</div>
          </div>
        )}
        {overflows && line.lines.length > 0 && (
          <p className="font-mono text-[11.5px] leading-[1.45] text-text-muted">{callCaption(line.lines.length, true)}</p>
        )}
        {withheldLines(agent.permissionAsk).map((text, i) => (
          <p key={i} className={i === 0 ? 'font-mono text-[11.5px] leading-[1.45] text-text-muted' : 'max-w-[640px] text-[13.5px] leading-[1.45] text-text-secondary'}>
            {text}
          </p>
        ))}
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
