'use client';

import { useEffect } from 'react';
import { Bot } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import type { OwnerInboxItem } from '@/types/electron';
import { markInboxSeen, useOwnerInbox } from '@/hooks/useOwnerInbox';
import { inboxParts, inboxWhen } from '@/lib/owner-inbox';

/**
 * The owner's inbox (the mobile plan's S12; `Shell · chats · Inbox card` and `Inbox · states`): what Tars and the
 * projects' orchestrators send the owner, newest first, the list a paired phone reads. A page of the new shell's More.
 * Each item's sender is Tars's own record (`from`), written in the head the window draws, apart from its text, so words
 * of an agent's that begin "Tars:" stay in its text, under its name. The text is shown as text, line by line, never as
 * markup; a question's choices, the lines Tars writes under its own "Choices:", as rows. Nothing here sends or answers.
 */

const KIND: Record<OwnerInboxItem['kind'], string> = { report: 'message', question: 'question', sentry: 'error report' };
const TONE: Partial<Record<OwnerInboxItem['kind'], { square: string; text: string }>> = {
  question: { square: 'bg-status-waiting', text: 'text-status-waiting' },
  sentry: { square: 'bg-status-error', text: 'text-status-error' },
};

/** The list without the channel: one array, so the effect below does not run at every render. */
const NONE: OwnerInboxItem[] = [];

const senderName = (item: OwnerInboxItem) => (item.from.kind === 'agent' ? item.from.name : 'Tars');

function Item({ item }: { item: OwnerInboxItem }) {
  const name = senderName(item);
  const tone = TONE[item.kind];
  return (
    <article aria-label={`${name}, ${KIND[item.kind]}`} className="bg-card border border-border">
      <div className="flex items-center gap-[10px] px-3 py-2 border-b border-border">
        <div className="flex items-center gap-[7px] min-w-0">
          {item.from.kind === 'agent'
            ? <Bot aria-hidden className="w-[13px] h-[13px] shrink-0 text-status-idle" />
            : <span aria-hidden className="w-2 h-2 shrink-0 bg-primary" />}
          <h3 className="text-[12.5px] leading-[1.4] font-medium text-foreground truncate">{name}</h3>
          {item.from.kind === 'agent' && <span className="font-mono text-[10.5px] text-status-idle">agent</span>}
        </div>
        {item.project && <span className="font-mono text-[10.5px] text-text-secondary truncate">{item.project}</span>}
        <span className={`flex items-center gap-[5px] px-1.5 py-0.5 bg-secondary font-mono text-[10.5px] shrink-0 ${tone?.text ?? 'text-text-secondary'}`}>
          {tone && <span aria-hidden className={`w-1.5 h-1.5 ${tone.square}`} />}
          {KIND[item.kind]}
        </span>
        <time dateTime={item.at} className="ml-auto font-mono text-[10.5px] text-status-idle shrink-0">{inboxWhen(item.at)}</time>
      </div>
      <div className="flex flex-col gap-1.5 px-3 py-2.5">
        {inboxParts(item.kind, item.text).map((part, i) => part.type === 'line'
          ? (
            <p key={i} className="min-h-[1.5em] font-mono text-[11.5px] leading-[1.5] text-text-secondary whitespace-pre-wrap break-words">
              {part.text}
            </p>
          )
          : (
            <ol key={i} aria-label="Choices" className="flex flex-col gap-1 py-0.5">
              {part.choices.map(choice => (
                <li key={choice.n} className="flex items-start gap-[10px] px-2.5 py-1.5 bg-secondary border border-border">
                  <span className="font-mono text-[11.5px] leading-[1.4] text-foreground">{choice.n}</span>
                  <span className="flex flex-col gap-px min-w-0">
                    <span className="text-[12.5px] leading-[1.4] text-foreground break-words">{choice.label}</span>
                    {choice.line !== undefined && (
                      <span className="text-[11.5px] leading-[1.4] text-status-idle break-words">{choice.line}</span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          ))}
        {item.cut && <p className="font-mono text-[10.5px] text-status-waiting">cut at 4,096 characters</p>}
      </div>
    </article>
  );
}

export default function InboxPage() {
  const inbox = useOwnerInbox();
  // Without the channel (a Tars before it) there is nothing to read: an empty inbox, never a read that never ends.
  // Until the window has looked (`has` null, the server's render and the window's first), the page is reading.
  const items = inbox.has === false ? NONE : inbox.items;
  const error = inbox.error;

  // What the owner sees is seen: More's count starts after it.
  useEffect(() => {
    if (items?.length) markInboxSeen(items);
  }, [items]);

  const count = error ? '' : items === null ? 'reading' : items.length === 0 ? 'none yet' : `${items.length} ${items.length === 1 ? 'message' : 'messages'}`;
  return (
    <div className="flex-1 overflow-y-auto w-full">
      <PageHeader title="Inbox" />
      <div className="flex flex-col gap-2">
        <div className="flex items-end justify-between gap-4 pb-1">
          <p className="max-w-[620px] text-[11.5px] leading-[1.45] text-status-idle">
            What Tars and your orchestrators send you, newest first. Who sent each one is Tars&apos;s own record, written above its text.
          </p>
          <span className="font-mono text-[10.5px] text-status-idle shrink-0">{count}</span>
        </div>
        {error && <p className="text-[12.5px] text-status-error">The inbox could not be read: {error}</p>}
        {items?.length === 0 && (
          <div className="flex flex-col items-center gap-1 py-10">
            <p className="text-[12.5px] text-foreground">Nothing for you yet</p>
            <p className="text-[11.5px] text-status-idle">What Tars and your orchestrators send you lands here, as on your phone, for 30 days.</p>
          </div>
        )}
        {items?.map(item => <Item key={item.id} item={item} />)}
      </div>
    </div>
  );
}
