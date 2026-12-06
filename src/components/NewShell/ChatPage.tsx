'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUp, Eye, MoreHorizontal, Pencil, Search, Send, Square, SquareTerminal, Wrench } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BrandMark } from '@/components/Brand';
import AgentTerminalDialog from '@/components/AgentWorld/AgentTerminalDialog';
import { RichText } from '@/components/Overseer/RichText';
import { AgentMark, Button, ComposerCard, StatusSquare, useMenuKeys } from '@/components/ui';
import type { StatusTone } from '@/components/ui';
import { useElectronAgents } from '@/hooks/useElectron';
import { useChatFeed } from '@/hooks/useChatFeed';
import { changeChat, isChatError, projectNameOf, refreshChats, useChats } from '@/hooks/useChats';
import { forgetSentOutcome, sendComposer, useChatComposer, writeComposer } from '@/hooks/useChatComposer';
import { stripOf, type SendOutcome } from '@/lib/chat-send';
import { chatHead, durationWord, stepOf, stepTime, whoLine, type StepIcon } from '@/lib/chat-thread';
import type { AgentStatus, ChatItem, ChatView } from '@/types/electron';
import { ChatAsk } from './ChatAsk';
import { clockOf } from './chat-bits';

/**
 * A chat's page, its conversation read from its runner's transcripts and followed live (src/hooks/useChatFeed.ts),
 * in direction B: `B · Chats, a thread at work`, `· a new chat`, `· every slot working` and `· earlier lines`, in
 * design/modern-a.pen. The runner heads the page, the chat's title under its name; the thread is a reading column of
 * 760, each speaker's lines under one head, a tool call a step in words with the time it took; the runner's held
 * question is a block at the thread's end, answered there (Allow once, Decline). Above the composer, the runner's
 * working line; beside the thread, who is in the chat and what it delegated. The composer sends through chat:send
 * (PR D): a runner that runs has the words typed into it, one that does not is started with them, and a new chat's
 * first message makes its runner and names it. A refusal is said in the page and the words stay; a full limit names
 * who works, with a Stop for each (src/lib/chat-send.ts). The field and its send are kept per chat for the window
 * (src/hooks/useChatComposer.ts): a page left during a launch finds them again.
 */

/** Within this many pixels of the end, the thread follows what arrives. */
const FOLLOW_PX = 24;

type Speaker = { key: string; name: string; mark: 'you' | 'tars' | 'agent'; orchestrator: boolean };

function speakerOf(item: ChatItem, runner: { name: string; orchestrator: boolean }): Speaker | null {
  switch (item.kind) {
    case 'user': return { key: 'you', name: 'You', mark: 'you', orchestrator: false };
    case 'text':
    case 'tool': return { key: 'runner', name: runner.name, mark: 'agent', orchestrator: runner.orchestrator };
    case 'message': return { key: `message:${item.from ?? ''}`, name: item.from ?? 'An agent', mark: 'agent', orchestrator: false };
    case 'note': {
      const from = item.from ?? 'Tars';
      return { key: `note:${from}`, name: from, mark: from === 'Tars' ? 'tars' : 'agent', orchestrator: false };
    }
    default: return null;
  }
}

type Block = { speaker: Speaker; items: ChatItem[] } | { speaker: null; item: ChatItem };

/** The lines of one speaker in a row share a head; a divider or a raw line stands alone. */
function blocksOf(items: ChatItem[], runner: { name: string; orchestrator: boolean }): Block[] {
  const blocks: Block[] = [];
  for (const item of items) {
    const speaker = speakerOf(item, runner);
    const last = blocks[blocks.length - 1];
    if (!speaker) blocks.push({ speaker: null, item });
    else if (last?.speaker && last.speaker.key === speaker.key) last.items.push(item);
    else blocks.push({ speaker, items: [item] });
  }
  return blocks;
}

/** Where a line of the thread sits under the thread's top, in pixels; null when it is not drawn. */
function topOf(el: HTMLElement, id: string): number | null {
  const line = el.querySelector(`[data-chat-item="${CSS.escape(id)}"]`);
  return line ? line.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
}

const STEP_ICONS: Record<StepIcon, LucideIcon> = { run: SquareTerminal, read: Eye, edit: Pencil, search: Search, delegate: Send, other: Wrench };

const TONES: Partial<Record<AgentStatus['status'], StatusTone>> = { running: 'running', waiting: 'waiting', error: 'error' };

function Mark({ speaker }: { speaker: Speaker }) {
  if (speaker.mark === 'you') return null;
  if (speaker.mark === 'tars') return <span className="w-4 h-4 shrink-0 flex items-center justify-center"><BrandMark className="w-2.5 h-2.5" /></span>;
  return <AgentMark name={speaker.name} orchestrator={speaker.orchestrator} />;
}

function Line({ item, next }: { item: ChatItem; next: ChatItem | undefined }) {
  if (item.kind === 'tool') {
    const step = stepOf(item.text);
    const Icon = STEP_ICONS[step.icon];
    const took = stepTime(item, next);
    return (
      <div data-chat-item={item.id} data-kind="tool" title={item.text} className="flex items-center gap-2.5 min-w-0">
        <Icon aria-hidden className="w-[15px] h-[15px] shrink-0 text-text-muted" />
        <span className="flex-1 min-w-0 text-[14.5px] leading-[1.45] text-text-secondary truncate">{step.text}</span>
        {took && <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted shrink-0">{took}</span>}
      </div>
    );
  }
  if (item.kind === 'note') {
    const text = item.from === 'Tars' ? item.text.replace(/^\[Tars\]\s*/, '') : item.text;
    return (
      <div data-chat-item={item.id} data-kind="note">
        <p className="text-[14.5px] leading-[1.5] text-text-secondary whitespace-pre-wrap break-words">{text}</p>
      </div>
    );
  }
  return (
    <div data-chat-item={item.id} data-kind={item.kind}>
      <div className="text-[16px] leading-[1.5] text-foreground break-words">
        {item.kind === 'user' ? <p className="whitespace-pre-wrap">{item.text}</p> : <RichText text={item.text} />}
      </div>
    </div>
  );
}

function Alone({ item }: { item: ChatItem }) {
  if (item.kind === 'divider') {
    return (
      <div data-chat-item={item.id} data-kind="divider" className="flex items-center gap-2.5">
        <span className="flex-1 h-px bg-border" />
        <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted">{item.text === 'session' ? 'new session' : item.text}</span>
        <span className="flex-1 h-px bg-border" />
      </div>
    );
  }
  return (
    <p data-chat-item={item.id} data-kind={item.kind} className="font-mono text-[11.5px] leading-[1.45] text-text-muted truncate" title={item.text}>
      {item.text}
    </p>
  );
}

/**
 * A send the limit refused (`B · Chats, every slot working`): its sentence, each chat working with a way to it and
 * its Stop, and the words kept.
 */
function LimitBlock({ outcome, chats }: { outcome: Extract<SendOutcome, { kind: 'limit' }>; chats: ChatView[] }) {
  const [stopping, setStopping] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const stop = async (runnerId: string) => {
    setStopping(runnerId);
    setRefused(null);
    try {
      const answer = await window.electronAPI?.agent?.stop(runnerId);
      if (!answer?.success) setRefused('Tars did not stop it.');
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
    }
    setStopping(null);
    void refreshChats();
  };
  return (
    <div data-chat-limit role="alert" className="flex flex-col bg-card">
      <div className="flex items-start gap-2.5 px-5 pt-[18px] pb-3.5">
        <StatusSquare tone="error" className="mt-[7px]" />
        <p className="text-[14.5px] leading-[1.45] text-foreground">{outcome.reason}</p>
      </div>
      {outcome.working.map(work => {
        const listed = chats.find(c => c.id === work.chatId);
        const runnerId = listed?.runnerId ?? null;
        const since = clockOf(work.since);
        return (
          <div key={work.chatId} data-chat-limit-row={work.chatId} className="flex items-center gap-2.5 h-12 px-5 border-t border-border min-w-0">
            <StatusSquare tone="running" />
            <Link href={`/chats?chat=${encodeURIComponent(work.chatId)}`} className="text-[14.5px] leading-[1.45] font-medium text-accent-ink hover:underline truncate">
              {work.title}
            </Link>
            {listed && <span className="font-mono text-[11.5px] text-text-muted shrink-0">{projectNameOf(listed.projectPath)} #{listed.number}</span>}
            {since && <span className="font-mono text-[11.5px] text-text-muted shrink-0">since {since}</span>}
            <span className="flex-1" />
            <Button size="sm" disabled={!runnerId || stopping !== null} onClick={() => runnerId && void stop(runnerId)}>
              <Square className="w-[13px] h-[13px]" />
              Stop
            </Button>
          </div>
        );
      })}
      {refused && <p role="alert" className="px-5 pb-1.5 text-[13px] text-status-waiting">Not stopped: {refused}</p>}
      <p className="px-5 pt-2.5 pb-3.5 border-t border-border font-mono text-[11.5px] text-text-muted">Your message stays in the composer.</p>
    </div>
  );
}

const MENU_ITEM = 'w-full flex items-center h-8 px-3 text-left text-[13px] text-text-secondary transition-colors hover:bg-card hover:text-foreground';

/** The head's `…`: pin, settle, and the room. Rename, snooze and delete stay on the chat's row in the sidebar. */
export function HeadMenu({ chat }: { chat: ChatView }) {
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Its keys (ui/menu-keys): the focus in, the arrows, Escape and a pick back to the `…`.
  const onKeyDown = useMenuKeys({ open, menu, anchor: trigger, onClose: () => setOpen(false) });
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!area.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  const run = async (change: Parameters<typeof changeChat>[0]) => {
    setOpen(false);
    setRefused(null);
    const answer = await changeChat(change);
    if (isChatError(answer)) setRefused(answer.reason);
  };
  return (
    <div ref={area} className="relative">
      <Button ref={trigger} aria-label={`More for ${chat.title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <MoreHorizontal className="w-[15px] h-[15px]" />
      </Button>
      {open && (
        <div ref={menu} role="menu" aria-label={`More for ${chat.title}`} onKeyDown={onKeyDown} className="absolute right-0 top-full mt-1 z-30 w-[200px] p-1 bg-secondary border border-border-accent flex flex-col gap-px">
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void run(api => api.pin({ chatId: chat.id, pinned: !chat.pinned }))}>
            {chat.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void run(api => api.settle({ chatId: chat.id, settled: !chat.settledAt }))}>
            {chat.settledAt ? 'Unsettle' : 'Settle'}
          </button>
          <Link role="menuitem" href="/chat" className={MENU_ITEM}>Open the room</Link>
        </div>
      )}
      {refused && <p role="alert" className="absolute right-0 top-full mt-1 w-[260px] text-[12px] text-status-waiting">{refused}</p>}
    </div>
  );
}

export function ChatPage({ chat }: { chat: ChatView }) {
  const { agents, startAgent, stopAgent } = useElectronAgents();
  const { chats } = useChats();
  const { feed, problem, showEarlier, readingEarlier } = useChatFeed(chat.id);

  // The record as its last event told it; the runner as the fleet has it now.
  const record = feed.chat ?? chat;
  const runnerId = feed.runner !== undefined ? feed.runner?.id ?? null : record.runnerId;
  const runner = agents.find(agent => agent.id === runnerId);
  const listed = record.runner?.id === runnerId ? record.runner : null;
  const runnerName = runner?.name ?? listed?.name ?? 'The orchestrator';
  const status = runner?.status ?? listed?.status;
  const ask = runner?.status === 'waiting' ? runner.permissionAsk : undefined;
  const working = status === 'running';
  const earlier = feed.hasEarlier ? feed.items[0]?.n ?? 0 : 0;
  // A chat whose runner is not made yet, or not running, is started by the send.
  const launching = !(listed?.live ?? false);
  const firstMessage = !runnerId && feed.items.length === 0 && !problem;
  const head = chatHead(record, runnerId ? { name: runnerName, provider: runner?.provider, model: runner?.model, branchName: runner?.branchName } : null);
  const orchestrator = runner?.role === 'orchestrator';
  const [terminalOpen, setTerminalOpen] = useState(false);

  // How long the runner has worked, a second at a time while it does.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [working]);
  const since = runner?.statusSince ? Date.parse(runner.statusSince) : Number.NaN;
  const workedFor = working && !Number.isNaN(since) ? durationWord(Math.max(0, now - since)) : '';

  // The field, and what the last send came to, this chat's for the window (src/hooks/useChatComposer.ts).
  const { text, sending, outcome, nameProblem } = useChatComposer(chat.id);
  // A held message goes in once the orchestrator takes a turn: the strip has said what it had to.
  useEffect(() => {
    if (working) forgetSentOutcome(chat.id);
  }, [working, chat.id]);
  // Its first message names a chat nobody named.
  const submit = () => void sendComposer(chat.id, { nameIt: record.titleSource === 'auto' });
  const strip = stripOf({ outcome, sending, launching, working });

  // At the end, the thread follows what arrives; scrolled up, it stays. Show
  // earlier keeps the line that was first where it was.
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const kept = useRef<{ id: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const was = kept.current;
    if (was && feed.items[0]?.id !== was.id) {
      kept.current = null;
      const top = topOf(el, was.id);
      if (top !== null) el.scrollTop += top - was.top;
      return;
    }
    if (following.current) el.scrollTop = el.scrollHeight;
  }, [feed.items, working, ask?.askedAt]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_PX;
  };
  const readEarlier = () => {
    const el = scroller.current;
    const first = feed.items[0];
    const top = el && first ? topOf(el, first.id) : null;
    kept.current = first && top !== null ? { id: first.id, top } : null;
    showEarlier();
  };

  const next = new Map(feed.items.map((item, i) => [item.id, feed.items[i + 1]]));

  return (
    <div className="h-[calc(100vh-92px)] flex flex-col gap-7">
      <header data-chat-head className="flex items-end gap-4 shrink-0">
        <div className="min-w-0 flex flex-col gap-2.5">
          <p className="font-mono text-[12px] leading-[1.45] text-text-muted truncate">{head.meta}</p>
          <h1 className="text-[36px] font-semibold leading-[1.1] tracking-[-1.08px] text-foreground truncate">{head.title}</h1>
          {head.subtitle && <p className="text-[17px] leading-[1.4] text-text-secondary truncate">{head.subtitle}</p>}
        </div>
        <span className="flex-1" />
        {runner && (
          <Button aria-label={`Open ${runnerName}'s terminal`} title={`Open ${runnerName}'s terminal`} onClick={() => setTerminalOpen(true)}>
            <SquareTerminal className="w-[15px] h-[15px]" />
          </Button>
        )}
        <HeadMenu chat={record} />
      </header>

      <div className="flex-1 min-h-0 flex gap-12">
        <div className="w-[760px] max-w-full min-w-0 flex flex-col gap-[22px]">
          <div ref={scroller} onScroll={onScroll} role="log" aria-label="Conversation" className="flex-1 min-h-0 overflow-y-auto [overflow-anchor:none]">
            <div className="flex flex-col gap-[22px] pb-2">
              {firstMessage && (
                <div className="flex flex-col gap-2.5 pt-2">
                  <h2 className="text-[22px] font-semibold leading-[1.25] text-foreground">Its conversation starts with your first message</h2>
                  <p className="max-w-[600px] text-[16px] leading-[1.5] text-text-secondary">
                    Your first message starts this chat&apos;s orchestrator: a conversation of its own, in a worktree of its own, served by the project&apos;s team.
                  </p>
                </div>
              )}
              {earlier > 0 && (
                <div className="flex items-center gap-3">
                  <Button size="sm" onClick={readEarlier} disabled={readingEarlier}>
                    <ArrowUp className="w-[13px] h-[13px]" />
                    Show earlier
                  </Button>
                  <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted">
                    {earlier} earlier {earlier === 1 ? 'line' : 'lines'}
                  </span>
                </div>
              )}
              {blocksOf(feed.items, { name: runnerName, orchestrator }).map(block => block.speaker ? (
                <div key={block.items[0].id} className="flex flex-col gap-2.5">
                  <div data-chat-speaker className="flex items-center gap-2.5 min-w-0">
                    <Mark speaker={block.speaker} />
                    <span className="text-[14.5px] leading-[1.45] font-semibold text-foreground truncate">{block.speaker.name}</span>
                    <span className="font-mono text-[11.5px] leading-[1.45] text-text-muted shrink-0">{clockOf(block.items[0].at)}</span>
                  </div>
                  {block.items.map(item => <Line key={item.id} item={item} next={next.get(item.id)} />)}
                </div>
              ) : <Alone key={block.item.id} item={block.item} />)}
              {problem && <p role="alert" className="text-[13px] text-status-waiting">{problem}</p>}
              {runner && ask && <ChatAsk agent={runner} />}
            </div>
          </div>

          <div className="shrink-0 flex flex-col gap-3">
            {working && (
              <p data-chat-working className="flex items-center gap-2.5 min-w-0 font-mono text-[12px] leading-[1.45] text-text-muted">
                <AgentMark name={runnerName} orchestrator={orchestrator} />
                <span className="truncate">{[`${runnerName} is working`, workedFor].filter(Boolean).join(' · ')}</span>
              </p>
            )}
            {outcome?.kind === 'limit' && <LimitBlock outcome={outcome} chats={chats ?? []} />}
            {nameProblem && <p role="alert" className="text-[13px] text-status-waiting">{nameProblem}</p>}
            <ComposerCard
              variant="row"
              value={text}
              onChange={value => writeComposer(chat.id, value)}
              onSubmit={submit}
              placeholder={runnerId ? `Write to ${runnerName}` : 'Write to the orchestrator'}
              canSubmit={!sending && text.trim().length > 0}
              submitLabel="Send"
              disabled={sending && launching}
              attachLabel="A message to a chat is text: files cannot be attached here"
              notice={strip}
            />
          </div>
        </div>

        <aside aria-label="In this chat" className="flex-1 min-w-0 flex flex-col gap-3.5 pt-1.5 overflow-y-auto">
          <h2 className="text-[13px] font-medium leading-[1.45] text-text-muted">In this chat</h2>
          {runnerId ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <AgentMark name={runnerName} orchestrator={orchestrator} />
                <span className="flex-1 min-w-0 text-[14.5px] leading-[1.45] text-foreground truncate">{runnerName}</span>
                <StatusSquare tone={(status && TONES[status]) ?? 'idle'} />
              </div>
              {runner && whoLine(runner) && <p className="font-mono text-[11.5px] leading-[1.45] text-text-muted">{whoLine(runner)}</p>}
            </div>
          ) : (
            <p className="text-[13.5px] leading-[1.45] text-text-secondary">Nobody yet. Your first message starts the project&apos;s orchestrator here.</p>
          )}
          <span aria-hidden className="h-2.5" />
          <h2 className="text-[13px] font-medium leading-[1.45] text-text-muted">It delegated</h2>
          <p className="py-3 border-t border-border text-[13.5px] leading-[1.45] text-text-muted">What this chat delegates shows here.</p>
        </aside>
      </div>

      {runner && (
        <AgentTerminalDialog
          agent={terminalOpen ? runner : null}
          open={terminalOpen}
          onClose={() => setTerminalOpen(false)}
          onStart={(id, prompt) => { void startAgent(id, prompt || ''); }}
          onStop={stopAgent}
          agents={agents}
        />
      )}
    </div>
  );
}
