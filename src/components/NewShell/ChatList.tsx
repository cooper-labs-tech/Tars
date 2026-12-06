'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import Link from 'next/link';
import {
  CalendarClock, Check, ChevronDown, ChevronRight, Ellipsis, Folder, Inbox, Pencil, Pin, Trash2,
} from 'lucide-react';
import { Button, StatusSquare, useMenuKeys } from '@/components/ui';
import { useElectronAgents } from '@/hooks/useElectron';
import type { ChatError, ChatView, ChatWorkItem } from '@/types/electron';
import { chatSections, chatStateWord, sectionOf, type ChatSectionName } from '@/lib/chat-sections';
import { snoozeLabel, snoozeUntil, type SnoozeChoice } from '@/lib/chat-snooze';
import { workingLine } from '@/lib/chat-send';
import { deletedNotice, type DeletedNotice } from '@/lib/chat-deleted';
import { changeChat, isChatError, projectNameOf, useChats } from '@/hooks/useChats';

/**
 * The chat list of the new shell, read from the chats' records (#361).
 * Frames: `Shell · chats · list, a chat open` and `Shell · chats · a chat's
 * actions · states`. Each row is its title, its project and number, and its
 * runner's state; its actions sit behind the dots on the row. Delete asks
 * first, and a refusal is shown in the store's own words, the work out named.
 * A deletion that leaves its runner's worktree on disk, or its uncommitted work
 * on a wip/ branch, says what stays and where above the list, until ok puts it
 * away (src/lib/chat-deleted.ts). What a chat says is on its page.
 */

const STATE_WORDS = {
  working: { word: 'working', ink: 'text-status-running', mark: 'bg-status-running' },
  waiting: { word: 'waiting on you', ink: 'text-status-waiting', mark: 'bg-status-waiting' },
  error: { word: 'error', ink: 'text-status-error', mark: 'bg-status-error' },
} as const;

const FOLDED_FIRST: ChatSectionName[] = ['Snoozed', 'Settled'];

const SNOOZES: Array<{ choice: SnoozeChoice; label: string }> = [
  { choice: 'hour', label: 'For an hour' },
  { choice: 'tomorrow', label: 'Until tomorrow, 9:00' },
  { choice: 'monday', label: 'Until Monday, 9:00' },
];

function workLine(item: ChatWorkItem): string {
  const who = item.workerName ?? item.workerId;
  if (item.state === 'queued' && item.queuedAt) {
    const at = new Date(item.queuedAt);
    if (!Number.isNaN(at.getTime())) return `${who}, queued since ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
  }
  return `${who}, ${item.state}`;
}

const menuItemClass = (danger = false) =>
  `w-full flex items-center gap-2 h-7 px-2.5 text-left text-xs transition-colors hover:bg-card ${danger ? 'text-status-error' : 'text-text-secondary'}`;

function ChatMenu({ chat, at, anchor, onClose, onRename, onAskDelete, onRefused }: {
  chat: ChatView;
  /** When the listing was read (useChats). */
  at: number;
  /** The row's dots, which the focus goes back to. */
  anchor: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onRename: () => void;
  onAskDelete: () => void;
  onRefused: (error: ChatError) => void;
}) {
  const [snoozing, setSnoozing] = useState(false);
  // Its keys (ui/menu-keys): the focus in, the arrows, Escape and a pick back to the dots. Snooze until
  // takes the place of the actions, and the focus goes to its first choice.
  const menu = useRef<HTMLDivElement>(null);
  const onKeyDown = useMenuKeys({ open: snoozing ? 'snooze' : 'actions', menu, anchor, onClose });
  const run = async (change: Parameters<typeof changeChat>[0]) => {
    onClose();
    const answer = await changeChat(change);
    if (isChatError(answer)) onRefused(answer);
  };
  const snoozed = sectionOf(chat, at) === 'Snoozed';

  if (snoozing) {
    return (
      <div ref={menu} role="menu" aria-label="Snooze until" onKeyDown={onKeyDown} className="absolute right-0 top-full mt-1 z-30 w-[180px] p-1 bg-secondary border border-border-accent flex flex-col gap-px">
        {SNOOZES.map(({ choice, label }) => (
          <button
            key={choice}
            type="button"
            role="menuitem"
            className={menuItemClass()}
            onClick={() => void run(api => api.snooze({ chatId: chat.id, until: snoozeUntil(choice, new Date()).toISOString() }))}
          >
            <CalendarClock className="w-3 h-3 text-status-idle" />
            {label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div ref={menu} role="menu" aria-label={`Actions for ${chat.title}`} onKeyDown={onKeyDown} className="absolute right-0 top-full mt-1 z-30 w-[196px] p-1 bg-secondary border border-border-accent flex flex-col gap-px">
      <button type="button" role="menuitem" className={menuItemClass()} onClick={() => void run(api => api.pin({ chatId: chat.id, pinned: !chat.pinned }))}>
        <Pin className="w-3 h-3 text-status-idle" />
        {chat.pinned ? 'Unpin' : 'Pin'}
      </button>
      <button type="button" role="menuitem" className={menuItemClass()} onClick={() => { onClose(); onRename(); }}>
        <Pencil className="w-3 h-3 text-status-idle" />
        Rename
      </button>
      {snoozed ? (
        <button type="button" role="menuitem" className={menuItemClass()} onClick={() => void run(api => api.snooze({ chatId: chat.id, until: null }))}>
          <CalendarClock className="w-3 h-3 text-status-idle" />
          Unsnooze
        </button>
      ) : (
        <button type="button" role="menuitem" className={menuItemClass()} onClick={() => setSnoozing(true)}>
          <CalendarClock className="w-3 h-3 text-status-idle" />
          <span className="flex-1">Snooze</span>
          <ChevronRight className="w-3 h-3 text-status-idle" />
        </button>
      )}
      <button type="button" role="menuitem" className={menuItemClass()} onClick={() => void run(api => api.settle({ chatId: chat.id, settled: !chat.settledAt }))}>
        <Check className="w-3 h-3 text-status-idle" />
        {chat.settledAt ? 'Unsettle' : 'Settle'}
      </button>
      {!chat.inbox && (
        <button type="button" role="menuitem" className={menuItemClass()} onClick={() => void run(api => api.setInbox({ chatId: chat.id }))}>
          <Inbox className="w-3 h-3 text-status-idle" />
          Make it the inbox
        </button>
      )}
      <div aria-hidden className="px-2.5 py-1">
        <div className="h-px bg-border" />
      </div>
      <button type="button" role="menuitem" className={menuItemClass(true)} onClick={() => { onClose(); onAskDelete(); }}>
        <Trash2 className="w-3 h-3" />
        Delete
      </button>
    </div>
  );
}

/** How long ago, as the sidebar of `B · …` writes it at a row's right: now, 12m, 2h, 1d. */
function ageOf(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

function ChatRow({ chat, line, current, at, onDeleted }: { chat: ChatView; line: string; current: boolean; at: number; onDeleted: (notice: DeletedNotice) => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(chat.title);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<ChatError | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLButtonElement>(null);
  const state = chatStateWord(chat);
  const words = state ? STATE_WORDS[state] : null;
  const snooze = snoozeLabel(chat.snoozedUntil, new Date(at));
  const name = projectNameOf(chat.projectPath);

  // A click elsewhere, or Escape, puts away the menu and a refusal: a refusal answers the last action, and trying it again shows it again.
  // On the click, not the press: a refusal gone at the press moves the rows under the pointer, and the click lands on another.
  // Inside or not is read from the click's path, fixed when it started: Snooze swaps the menu, and its button has left the page when the click gets here.
  const showing = menuOpen || refused !== null;
  useEffect(() => {
    if (!showing) return;
    const away = () => {
      setMenuOpen(false);
      setRefused(null);
    };
    const onClick = (event: MouseEvent) => {
      if (area.current && !event.composedPath().includes(area.current)) away();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') away();
    };
    window.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [showing]);

  const keepTitle = async () => {
    const title = draft.trim();
    setRenaming(false);
    if (!title || title === chat.title) return;
    const answer = await changeChat(api => api.rename({ chatId: chat.id, title }));
    if (isChatError(answer)) setRefused(answer);
  };

  const remove = async () => {
    setAsking(false);
    const answer = await changeChat(api => api.delete({ chatId: chat.id }));
    if (isChatError(answer)) {
      setRefused(answer);
      return;
    }
    // The row goes with the chat: what stays of its runner is said by the list.
    const notice = deletedNotice(answer, { project: name, number: chat.number, title: chat.title });
    if (notice) onDeleted(notice);
  };

  return (
    <div ref={area} data-chat-row className="group relative">
      {renaming ? (
        <div className="px-3 py-2 bg-secondary">
          <input
            autoFocus
            aria-label={`Title of ${chat.title}`}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') void keepTitle();
              if (event.key === 'Escape') {
                setDraft(chat.title);
                setRenaming(false);
              }
            }}
            onBlur={() => {
              setDraft(chat.title);
              setRenaming(false);
            }}
            className="w-full h-8 px-2.5 bg-background border border-primary text-[14.5px] text-foreground outline-none"
          />
          <p className="mt-1 font-mono text-[11.5px] text-text-muted">{name} #{chat.number}</p>
        </div>
      ) : (
        <Link
          href={`/chats?chat=${encodeURIComponent(chat.id)}`}
          aria-current={current ? 'page' : undefined}
          className={`h-[54px] px-3 flex flex-col justify-center gap-[3px] transition-colors ${current ? 'bg-accent-dim' : 'hover:bg-secondary'}`}
        >
          {/* A row of `B · …`'s sidebar: its state as a square, its title, its state or its age at the right, and its
              line (CLI, model, branch) under it. The spaces between the parts are not drawn but keep the link's name readable. */}
          <span className="flex items-center gap-2.5 min-w-0 pr-8">
            <span aria-hidden className={`w-[7px] h-[7px] shrink-0 ${words ? words.mark : 'bg-text-muted'}`} />
            <span data-chat-title className={`flex-1 min-w-0 truncate text-[14.5px] leading-[1.3] ${current ? 'text-accent-ink font-medium' : 'text-foreground'}`}>{chat.title}</span>{' '}
            <span className={`font-mono text-[11.5px] shrink-0 ${words ? words.ink : 'text-text-muted'}`}>{words ? words.word : snooze ?? ageOf(chat.lastActivityAt, at)}</span>
          </span>{' '}
          <span className="block pl-[17px] pr-8 font-mono text-[11.5px] leading-[1.3] text-text-muted truncate">{line}</span>
        </Link>
      )}

      {!renaming && (
        <button
          ref={dots}
          type="button"
          aria-label={`Actions for ${chat.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => {
            setRefused(null);
            setMenuOpen(open => !open);
          }}
          className={`absolute right-1.5 top-[11px] w-8 h-8 flex items-center justify-center bg-card text-text-secondary transition-opacity ${
            menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          }`}
        >
          <Ellipsis className="w-4 h-4" />
        </button>
      )}

      {menuOpen && (
        <ChatMenu
          chat={chat}
          at={at}
          anchor={dots}
          onClose={() => setMenuOpen(false)}
          onRename={() => {
            setDraft(chat.title);
            setRenaming(true);
          }}
          onAskDelete={() => setAsking(true)}
          onRefused={setRefused}
        />
      )}

      {asking && (
        <div role="alertdialog" aria-label={`Delete ${name} #${chat.number}, ${chat.title}?`} className="mt-1 px-2.5 py-2 bg-secondary border border-border flex flex-col gap-2">
          <p className="flex gap-2 text-[11.5px] leading-[1.45] text-foreground">
            <span className="mt-[5px] w-1.5 h-1.5 shrink-0 bg-status-idle" />
            <span>Delete {name} #{chat.number}, {chat.title}? Its record goes and its number is not used again; its transcripts stay on disk.</span>
          </p>
          <div className="flex justify-end gap-1.5">
            <Button size="sm" onClick={() => setAsking(false)}>cancel</Button>
            <Button size="sm" onClick={() => void remove()}>delete</Button>
          </div>
        </div>
      )}

      {refused && (
        <div role="alert" className="mt-1 px-2.5 py-2 bg-secondary border border-border flex flex-col gap-1.5">
          <p className="flex gap-2 text-[11.5px] leading-[1.45] text-foreground">
            <span className="mt-[5px] w-1.5 h-1.5 shrink-0 bg-status-waiting" />
            <span>{refused.reason}</span>
          </p>
          {refused.tasks?.map(item => (
            <p key={`${item.workerId}-${item.ref ?? 'link'}`} className="font-mono text-[10.5px] text-text-secondary">{workLine(item)}</p>
          ))}
        </div>
      )}
    </div>
  );
}

function SectionHead({ name, count, folded, onToggle }: { name: string; count: number; folded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={!folded}
      onClick={onToggle}
      className="w-full flex items-center gap-2 h-8 px-3 text-left hover:bg-secondary transition-colors"
    >
      <span className="text-[14px] text-text-secondary">{name}</span>
      <span className="font-mono text-[11.5px] text-text-muted">{count}</span>
      <span className="flex-1" />
      {folded ? <ChevronRight className="w-[15px] h-[15px] text-text-muted" /> : <ChevronDown className="w-[15px] h-[15px] text-text-muted" />}
    </button>
  );
}

/** A group's head: the project, its page a click away, and how many of its chats show (`project` in `B · …`'s sidebar). */
function ProjectHead({ path, count }: { path: string; count: number }) {
  const name = projectNameOf(path);
  return (
    <div className="flex items-center gap-2.5 h-9 pt-2 px-3">
      <Folder aria-hidden className="w-[15px] h-[15px] text-text-muted shrink-0" />
      <Link
        href={`/project?path=${encodeURIComponent(path)}`}
        aria-label={name}
        className="flex-1 min-w-0 truncate text-[13.5px] font-semibold text-text-secondary hover:text-foreground transition-colors"
      >
        {name}
      </Link>
      <span className="font-mono text-[11.5px] text-text-muted">{count}</span>
    </div>
  );
}

export function ChatList({ query, selectedId, tarsCurrent }: {
  /** What the search holds: the chats whose title has it, whatever its case. */
  query: string;
  selectedId: string | null;
  /** Today's room, /chat, is the page on screen: Tars's row is the current one. */
  tarsCurrent: boolean;
}) {
  const { chats, problem, at, limit } = useChats();
  const { agents } = useElectronAgents();
  const working = workingLine(limit);
  const [folded, setFolded] = useState<Set<ChatSectionName>>(() => new Set(FOLDED_FIRST));
  const [deleted, setDeleted] = useState<DeletedNotice | null>(null);

  const sections = useMemo(() => chatSections(chats ?? [], { now: at, project: null }), [chats, at]);
  const wanted = query.trim().toLowerCase();
  const shown = (chat: ChatView) => !wanted || chat.title.toLowerCase().includes(wanted);
  const chatsOf = (name: ChatSectionName) => (sections.find(section => section.name === name)?.chats ?? []).filter(shown);

  // The chats that are neither pinned nor put away, by project, the project worked in last first; in each, the
  // order of their sections (working, then the rest, each the more recent first).
  const groups = useMemo(() => {
    const byProject = new Map<string, ChatView[]>();
    for (const name of ['Working', 'Active'] as ChatSectionName[]) {
      for (const chat of sections.find(section => section.name === name)?.chats ?? []) {
        if (wanted && !chat.title.toLowerCase().includes(wanted)) continue;
        byProject.set(chat.projectPath, [...(byProject.get(chat.projectPath) ?? []), chat]);
      }
    }
    const latest = (list: ChatView[]) => Math.max(...list.map(chat => Date.parse(chat.lastActivityAt) || 0));
    return Array.from(byProject.entries()).sort((a, b) => latest(b[1]) - latest(a[1]));
  }, [sections, wanted]);

  /** A row's line: the CLI, model and branch of the agent it runs on, or "chat" before it has one. */
  const lineOf = (chat: ChatView) => {
    const runner = chat.runner ? agents.find(agent => agent.id === chat.runner?.id) : undefined;
    if (!runner) return chat.runner ? chat.runner.name : 'chat';
    return [runner.provider ?? 'claude', runner.model, runner.branchName].filter(Boolean).join(' · ');
  };

  const toggle = (name: ChatSectionName) => setFolded(previous => {
    const next = new Set(previous);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    return next;
  });

  const row = (chat: ChatView) => (
    <ChatRow key={chat.id} chat={chat} line={lineOf(chat)} current={chat.id === selectedId} at={at} onDeleted={setDeleted} />
  );
  const none = chats !== null && chats.length === 0;
  const pinned = chatsOf('Pinned');
  const later = (['Snoozed', 'Settled'] as ChatSectionName[]).map(name => ({ name, chats: chatsOf(name) })).filter(section => section.chats.length > 0);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* chats.json could not be read as it was (useChats' problem): the list then looks empty or short, and
          said nothing. Read out, in the main process's own sentence; how it shows in the sidebar is the
          owner's to draw (board 2 of the design review, piece 5). */}
      {problem && <p role="alert" className="sr-only">{problem.detail}</p>}

      {/* How many chats work of the most this Mac runs (system:chatLimit). */}
      {!none && working && (
        <div data-chats-working className="flex items-center gap-2 px-3 pb-1 shrink-0 font-mono text-[11.5px] text-text-secondary">
          <StatusSquare tone={working.tone} />
          {working.text}
        </div>
      )}

      {/* A chat deleted whose runner's worktree or work stays: what, and where, until ok. */}
      {deleted && (
        <div className="pb-2 shrink-0">
          <div data-chat-deleted role="status" className="px-3 py-2.5 bg-card border border-border flex flex-col gap-2">
            <div className="flex gap-2 text-[13px] leading-[1.45] text-foreground">
              <span className="mt-[6px] w-[7px] h-[7px] shrink-0 bg-status-waiting" />
              <div className="min-w-0 flex flex-col gap-1">
                <p className="break-words">{deleted.text}</p>
                {deleted.saved && <p className="break-words">{deleted.saved}</p>}
              </div>
            </div>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => setDeleted(null)}>ok</Button>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-0.5">
        <section aria-label="Pinned" className="flex flex-col gap-0.5">
          <h2 className="pt-1.5 pb-1 px-3 text-[13px] font-medium text-text-muted">Pinned</h2>
          <Link
            href="/chat"
            aria-label="Tars, all projects"
            aria-current={tarsCurrent ? 'page' : undefined}
            className={`h-[54px] px-3 flex flex-col justify-center gap-[3px] transition-colors ${tarsCurrent ? 'bg-accent-dim' : 'hover:bg-secondary'}`}
          >
            <span className="flex items-center gap-2.5">
              {/* A state square, as every chat row has (`chat Tars` in the `B · …` sidebars): Tars, all projects, is never at work on its own. */}
              <span aria-hidden className="w-[7px] h-[7px] shrink-0 bg-text-muted" />
              <span className={`text-[14.5px] leading-[1.3] ${tarsCurrent ? 'text-accent-ink font-medium' : 'text-foreground'}`}>Tars</span>
            </span>
            <span className="pl-[17px] font-mono text-[11.5px] leading-[1.3] text-text-muted">all projects</span>
          </Link>
          {pinned.map(row)}
        </section>

        {none ? (
          <div className="px-3 pt-3">
            <p className="text-[14.5px] text-text-secondary">No chats yet</p>
            <p className="mt-1 text-[13px] leading-[1.45] text-text-muted">
              A project gets its chat Main once it has an orchestrator. Talk to Tars, all projects meanwhile.
            </p>
          </div>
        ) : (
          groups.map(([path, list]) => (
            <section key={path} aria-label={projectNameOf(path)} className="flex flex-col gap-0.5">
              <ProjectHead path={path} count={list.length} />
              {list.map(row)}
            </section>
          ))
        )}

        {chats !== null && wanted && pinned.length === 0 && groups.length === 0 && later.length === 0 && (
          <p className="px-3 pt-3 text-[13px] text-text-muted">No chat has {query.trim()} in its title.</p>
        )}

        {/* Snoozed and Settled, folded at the foot of the list. */}
        {later.length > 0 && <div className="flex-1 min-h-3" />}
        {later.map(section => {
          const isFolded = folded.has(section.name);
          return (
            <section key={section.name} aria-label={section.name} className="flex flex-col gap-0.5">
              <SectionHead name={section.name} count={section.chats.length} folded={isFolded} onToggle={() => toggle(section.name)} />
              {!isFolded && section.chats.map(row)}
            </section>
          );
        })}
      </div>
    </div>
  );
}
