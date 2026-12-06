'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowDownToLine, CalendarClock, Ellipsis, FolderPlus, House, LayoutGrid, Search, Settings, SquareKanban, SquarePen, X,
} from 'lucide-react';
import { ChatList } from './ChatList';
import { BrandGrid } from '@/components/Brand';
import { useMenuKeys, useUnavailable } from '@/components/ui';
import { useWhatsNewBadge } from '@/hooks/useWhatsNewBadge';
import { useAppPathname } from '@/hooks/useAppPathname';
import { useElectronAgents, useElectronFS } from '@/hooks/useElectron';
import { settingsButtonAria, shellPlaceFor, slashGoesToSearch, type ShellPlace } from '@/lib/new-shell';
import { ADD_PROJECT_REQUEST, addProject } from '@/lib/add-project';
import { useStore } from '@/store';
import { MORE_PAGES, type MorePageId } from './more-pages';
import { hoverEnd, hoverStart } from '@/lib/prefetch-on-hover';

/** The route each page of More shows, for what prefetch-on-hover starts reading while the pointer rests on it. */
const ROUTE_OF: Record<MorePageId, string> = {
  agents: '/agents', review: '/review', logs: '/logs', vault: '/vault', extensions: '/skills', usage: '/usage',
  resources: '/resources', brain: '/memory', settings: '/settings', 'whats-new': '/whats-new',
};

/** The four pages at the foot that open in the main column, in the order of `B · …`'s sidebar; More and Settings follow. */
const PAGES: Array<{ place: ShellPlace; href: string; label: string; icon: typeof House }> = [
  { place: 'home', href: '/home', label: 'Home', icon: House },
  { place: 'workspace', href: '/', label: 'Workspace', icon: LayoutGrid },
  { place: 'kanban', href: '/kanban', label: 'Kanban', icon: SquareKanban },
  { place: 'schedules', href: '/crons', label: 'Schedules', icon: CalendarClock },
];

/** A page icon of the foot: 36 square, the tint with its ink when it is the page on screen (a box, never a rule). */
const iconBox = (current: boolean) =>
  `group relative w-9 h-9 flex items-center justify-center transition-colors ${
    current ? 'bg-accent-dim text-accent-ink' : 'text-text-muted hover:bg-secondary hover:text-foreground'
  }`;

/** Its name, on hover or focus, above it (`tooltip Workspace` in `B · pieces`). */
function Tip({ label }: { label: string }) {
  return (
    <span
      role="tooltip"
      className="hidden group-hover:flex group-focus-visible:flex absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 h-7 px-2.5 items-center whitespace-nowrap bg-secondary border border-border-accent text-[13px] text-foreground pointer-events-none z-10"
    >
      {label}
    </span>
  );
}

/** The chat list, with the chat the page shows as its current row. */
function ListOfChats({ query, tarsCurrent }: { query: string; tarsCurrent: boolean }) {
  const selectedId = useSearchParams().get('chat');
  return <ChatList query={query} selectedId={selectedId} tarsCurrent={tarsCurrent} />;
}

/**
 * The sidebar, #719's (JeanBrasse's choice of 2026-12-04), in direction B: the
 * `Sidebar` of every `B · …` frame in design/modern-a.pen. The brand with Add a
 * project and New chat; a search of the chats; the chats themselves, Pinned
 * with Tars first, then by project, Snoozed and Settled folded at the foot;
 * then six page icons, each named on hover: Home, Workspace (the terminals
 * grid), Kanban, Schedules, More and Settings. Projects and the other pages open
 * from More; More's pages and Settings open as a card above the app.
 */
export default function NewSidebar({ onOpenPage, openPage }: { onOpenPage: (id: MorePageId) => void; openPage: MorePageId | null }) {
  const place = shellPlaceFor(useAppPathname());
  const whatsNewHasNew = useWhatsNewBadge();
  const { vaultUnreadCount, pendingUpdateVersion, setUpdateBannerDismissed } = useStore();
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Why Tars refused the last folder picked with Add a project, until closed or the next one.
  const [refusal, setRefusal] = useState<string | null>(null);
  const moreArea = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  // Its keys: the focus in on open, the arrows, Escape and a pick back to More.
  const onMoreKeyDown = useMenuKeys({ open: moreOpen, menu: moreMenu, anchor: moreButton, onClose: () => setMoreOpen(false) });
  const searchField = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { openFolderDialog } = useElectronFS();
  // A chat is with a project's orchestrator: with none in any project, New chat has nothing to make.
  const { agents } = useElectronAgents();
  const canMakeChat = agents.some(agent => agent.role === 'orchestrator' && !!agent.projectPath);
  // Without one it stays in the Tab order and says why (ui/unavailable), its tooltip as before.
  const newChat = useUnavailable<HTMLButtonElement>({
    disabled: !canMakeChat,
    reason: 'A chat is with the orchestrator of a project, and no project has one yet.',
    title: canMakeChat ? 'New chat' : undefined,
    onClick: () => router.push('/chats?new=1'),
  });

  // A click anywhere else, or Escape, puts the menu away.
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!moreArea.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  // "/" goes to the search, as the field's hint says, unless the person is typing somewhere already
  // or a card covers the app, the search behind it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target instanceof HTMLElement ? event.target : null;
      const target = el && { tagName: el.tagName, isContentEditable: el.isContentEditable, inTerminal: !!el.closest('.xterm') };
      if (!slashGoesToSearch(event, target, openPage !== null)) return;
      event.preventDefault();
      searchField.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openPage]);

  // A folder Tars adds opens Projects, which reads its list again; one it refuses is said here, in its words.
  const onAddProject = async () => {
    setRefusal(null);
    const outcome = await addProject(() => openFolderDialog(), window.electronAPI?.fs?.addCustomProject);
    if (outcome.kind === 'refused') setRefusal(outcome.reason);
    else if (outcome.kind === 'added') router.push('/projects');
  };

  // Home's own Add a project asks for this one, so its refusal shows here too.
  useEffect(() => {
    const onRequest = () => { void onAddProject(); };
    window.addEventListener(ADD_PROJECT_REQUEST, onRequest);
    return () => window.removeEventListener(ADD_PROJECT_REQUEST, onRequest);
  });

  const moreCurrent = place === 'more' || (openPage !== null && openPage !== 'settings');
  const settings = settingsButtonAria(place, openPage);

  return (
    <aside aria-label="Sidebar" className="fixed left-0 top-0 h-screen w-[264px] bg-background flex flex-col gap-4 pt-6 px-3 z-50">
      <div className="window-drag flex items-center gap-3 h-9 pl-3 pr-1 shrink-0">
        <BrandGrid />
        <span className="font-serif text-[28px] leading-none text-foreground">Tars</span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Add a project"
          title="Add a project"
          onClick={() => { void onAddProject(); }}
          className="window-no-drag w-8 h-8 flex items-center justify-center text-text-muted hover:text-foreground hover:bg-secondary transition-colors"
        >
          <FolderPlus className="w-[18px] h-[18px]" />
        </button>
        <button
          type="button"
          aria-label="New chat"
          {...newChat.props}
          className="window-no-drag w-8 h-8 flex items-center justify-center text-text-muted hover:text-foreground hover:bg-secondary transition-colors aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent"
        >
          <SquarePen className="w-[18px] h-[18px]" />
        </button>
        {newChat.reason}
      </div>

      {refusal && (
        <div role="alert" className="flex items-start gap-2.5 py-3 pl-3 pr-1.5 bg-card shrink-0">
          <span aria-hidden className="mt-[6px] w-[7px] h-[7px] shrink-0 bg-status-error" />
          <div className="flex-1 min-w-0 flex flex-col gap-0.5 text-[13.5px] leading-[1.45]">
            <p className="font-medium text-status-error">Not added.</p>
            <p className="text-text-secondary break-words">{refusal}</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setRefusal(null)}
            className="-mt-1.5 w-8 h-8 shrink-0 flex items-center justify-center text-text-muted hover:text-foreground transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* A field's focus, the 1px accent border (DESIGN.md, Fields), drawn on the label: the field inside
          has none, and the focus was invisible (board 2 of the design review, piece 2; WCAG 2.4.7). Transparent
          at rest, the padding a pixel less, so nothing moves. */}
      <label className="flex items-center gap-2.5 h-10 px-[11px] bg-card border border-transparent focus-within:border-primary transition-colors shrink-0 cursor-text">
        <Search className="w-4 h-4 text-text-muted shrink-0" />
        <input
          ref={searchField}
          type="search"
          aria-label="Search chats"
          aria-keyshortcuts="/"
          placeholder="Search chats"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') { setQuery(''); event.currentTarget.blur(); } }}
          className="flex-1 min-w-0 h-full p-0 bg-transparent border-0 text-[14.5px] text-foreground placeholder:text-text-muted focus:border-0"
        />
        {!query && <span aria-hidden className="font-mono text-[11.5px] text-text-muted">/</span>}
      </label>

      {/* The chats take the height left, and scroll in it. */}
      <div className="flex-1 min-h-0 flex flex-col">
        <Suspense fallback={null}>
          <ListOfChats query={query} tarsCurrent={place === 'tars' && openPage === null} />
        </Suspense>
      </div>

      {/* Only while there is one to install. */}
      {pendingUpdateVersion && (
        <button
          onClick={() => setUpdateBannerDismissed(false)}
          title={`Update to ${pendingUpdateVersion}`}
          className="flex items-center gap-2.5 h-8 px-3 bg-accent-dim text-accent-ink shrink-0"
        >
          <ArrowDownToLine className="w-[15px] h-[15px] shrink-0" />
          <span className="text-[13.5px] truncate">Update to {pendingUpdateVersion}</span>
        </button>
      )}

      <nav aria-label="Main menu" className="flex items-center gap-0.5 h-[60px] border-t border-border shrink-0">
        {PAGES.map(item => {
          const current = place === item.place && openPage === null;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              aria-current={current ? 'page' : undefined}
              className={iconBox(current)}
              onPointerEnter={() => hoverStart(item.href)}
              onPointerLeave={hoverEnd}
            >
              <item.icon className="w-[18px] h-[18px]" />
              <Tip label={item.label} />
            </Link>
          );
        })}

        <div ref={moreArea} className="relative">
          <button
            ref={moreButton}
            type="button"
            // The dot says it to the eye; the name says it to a screen reader (board 2, piece 6; Audit #758 N3).
            aria-label={whatsNewHasNew ? "More, What's New has something new" : 'More'}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-current={place === 'more' && openPage === null ? 'page' : undefined}
            onClick={() => setMoreOpen(open => !open)}
            className={iconBox(moreCurrent || moreOpen)}
          >
            <Ellipsis className="w-[18px] h-[18px]" />
            {/* Something new came in: What's New has an entry not yet read. */}
            {whatsNewHasNew && <span aria-hidden className="absolute top-[5px] right-1 w-1.5 h-1.5 bg-primary" />}
            {!moreOpen && <Tip label="More" />}
          </button>
          {/* After its button, where the document reads it next (board 2, piece 7): drawn above it all the same. */}
          {moreOpen && (
            <div
              ref={moreMenu}
              role="menu"
              aria-label="More"
              onKeyDown={onMoreKeyDown}
              className="absolute left-0 bottom-full mb-2 w-[232px] p-1 bg-card border border-border-accent flex flex-col gap-px z-20"
            >
              <button
                type="button"
                role="menuitem"
                onPointerEnter={() => hoverStart('/projects')}
                onPointerLeave={hoverEnd}
                onClick={() => { setMoreOpen(false); router.push('/projects'); }}
                className="flex items-center gap-2.5 h-9 px-3 text-[14.5px] text-text-secondary hover:bg-secondary hover:text-foreground transition-colors"
              >
                Projects
              </button>
              {MORE_PAGES.filter(page => page.id !== 'settings').map(page => (
                <button
                  key={page.id}
                  type="button"
                  role="menuitem"
                  aria-label={page.id === 'whats-new' && whatsNewHasNew ? "What's New, something new" : undefined}
                  onPointerEnter={() => hoverStart(ROUTE_OF[page.id])}
                  onPointerLeave={hoverEnd}
                  onClick={() => { setMoreOpen(false); onOpenPage(page.id); }}
                  className="flex items-center gap-2.5 h-9 px-3 text-[14.5px] text-text-secondary hover:bg-secondary hover:text-foreground transition-colors"
                >
                  <span className="flex-1 text-left">{page.label}</span>
                  {page.id === 'vault' && vaultUnreadCount > 0 && (
                    <span className="font-mono text-[11.5px] text-text-muted">{vaultUnreadCount}</span>
                  )}
                  {page.id === 'whats-new' && whatsNewHasNew && <span aria-hidden className="w-1.5 h-1.5 bg-primary shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <span className="flex-1" />

        <button
          type="button"
          aria-label="Settings"
          aria-haspopup="dialog"
          aria-expanded={settings.expanded}
          aria-current={settings.current}
          onPointerEnter={() => hoverStart(ROUTE_OF.settings)}
          onPointerLeave={hoverEnd}
          onClick={() => onOpenPage('settings')}
          className={iconBox(settings.lit)}
        >
          <Settings className="w-[18px] h-[18px]" />
          <Tip label="Settings" />
        </button>
      </nav>
    </aside>
  );
}
