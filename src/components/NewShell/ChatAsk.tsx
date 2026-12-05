'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { permissionAskLine } from '@/lib/permission-ask';
import { callCaption, withheldLines } from '@/lib/home';
import { openFor } from '@/lib/chat-thread';
import { useAskAnswer } from '@/hooks/useAskAnswer';
import { useOverflows } from '@/hooks/useOverflows';
import type { AgentStatus } from '@/types/electron';

/**
 * The runner's held question, at the end of its chat's thread (`Ask` in `B · Chats, a thread at work`): what it asks,
 * how long it has been open, the call whole, and Allow once and Decline, 44 high. It answers as Home's ask does
 * (src/hooks/useAskAnswer.ts); a long call scrolls in its block and says so; a file tool's content Tars was not given
 * is never allowed from here, only declined or answered in the terminal. The thread speaks for the runner, so the
 * heading does not name it.
 */
export function ChatAsk({ agent }: { agent: AgentStatus }) {
  const { phase, answer } = useAskAnswer(agent);
  const [overflows, callBlock] = useOverflows();
  const askedAt = agent.permissionAsk?.askedAt;
  // How long it has been open, a second at a time while it is.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!askedAt) return;
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [askedAt]);

  const line = permissionAskLine(agent);
  if (!line || !agent.permissionAsk) return null;
  const tool = agent.permissionAsk.tool;
  const withheld = agent.permissionAsk.withheld === true;
  const heading = tool === 'Bash' ? 'Asks to run a command' : `Asks to use ${tool}`;
  const open = openFor(askedAt, now);

  return (
    <section aria-label={heading} data-chat-ask={agent.id} title={line.title} className="flex flex-col gap-3.5 py-[22px] px-6 bg-accent-dim">
      <div className="flex items-center gap-4">
        <h2 className="flex-1 min-w-0 text-[17px] font-semibold leading-[1.45] text-accent-ink">{heading}</h2>
        {open && <span className="font-mono text-[11.5px] leading-[1.45] text-accent-ink shrink-0">open {open}</span>}
      </div>
      {line.lines.length > 0 && (
        <div
          ref={callBlock}
          data-chat-call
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
        <p key={i} className={i === 0 ? 'font-mono text-[11.5px] leading-[1.45] text-text-muted' : 'text-[13.5px] leading-[1.45] text-text-secondary'}>
          {text}
        </p>
      ))}
      {phase === 'late' && (
        <p className="text-[13.5px] text-text-secondary">Tars no longer holds this question: if its terminal asks, answer there.</p>
      )}
      <div className="flex gap-2.5">
        {!withheld && (
          <Button variant="primary" size="lg" disabled={phase !== 'answers'} onClick={() => { void answer('allow'); }}>
            Allow once
          </Button>
        )}
        <Button variant="secondary" size="lg" disabled={phase !== 'answers'} onClick={() => { void answer('deny'); }}>
          Decline
        </Button>
      </div>
    </section>
  );
}
