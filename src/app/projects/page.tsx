'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { lastPathPart, pathsNest, rendererPlatform, splitPath } from '@/lib/display-path';
import dynamic from 'next/dynamic';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown } from 'lucide-react';
import { useClaude, useSessionMessages } from '@/hooks/useClaude';
import { useElectronAgents, useElectronFS, useElectronSkills, isElectron } from '@/hooks/useElectron';
import type { ClaudeProject } from '@/lib/claude-code';
import type { AgentStatus, AgentCharacter } from '@/types/electron';
import NewChatModal from '@/components/NewChatModal';
import { BrandSpinner, Button, DialogShell, ErrorState, LoadingState, MetaChip, PageHeader, Panel, PanelCaption, StatusSquare } from '@/components/ui';
import { STATUS_COLORS, statusTone, statusWord } from '@/app/agents/constants';
import { wakingLine } from '@/lib/asleep-line';
import { lastActiveLabel } from '@/lib/last-active';
import { openPtyHeard, type PtyBacklog } from '@/lib/pty-backlog';
import { ipcReason } from '@/lib/ipc-error';
import { ADD_PROJECT_REQUEST, PROJECTS_CHANGED, moveLegacyProjects, refusalWords } from '@/lib/add-project';
import { currentOpener, openLayer } from '@/lib/layer-stack';
import type { AgentPermissionMode } from '@/types/agent';

// xterm touches `window` at import time, so the terminal only ever loads in the
// browser - same reason Dashboard loads TerminalsView this way.
const Terminal = dynamic(() => import('@/components/Terminal'), { ssr: false });

// Row actions are words, not glyphs (R7): one 26px bordered lowercase-mono
// button each.
const ROW_ACTION = 'font-mono lowercase';

/** The file manager's own name for showing a folder, as its system says it. */
function showFolderLabel(platform: string): string {
  if (platform === 'darwin') return 'Show in Finder';
  if (platform === 'win32') return 'Show in Explorer';
  return 'Show in folder';
}

// Storage key (custom projects still use localStorage, hidden/default use app settings)
const CUSTOM_PROJECTS_KEY = 'dorothy-custom-projects';

interface CustomProject {
  path: string;
  name: string;
  addedAt: string;
}

// Strip ANSI codes from git output
const stripAnsi = (str: string): string => {
   
  return str.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
};

export default function ProjectsPage() {
  const { data, loading, error, refresh } = useClaude();
  const { agents, createAgent, startAgent, wakeAgent, isElectron: hasElectron } = useElectronAgents();
  const { projects: electronProjects, openFolderDialog, refresh: refreshFolders } = useElectronFS();
  const { installedSkills, refresh: refreshSkills } = useElectronSkills();
  const [selectedProject, setSelectedProject] = useState<ClaudeProject | null>(null);
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const [hiddenProjects, setHiddenProjects] = useState<string[]>([]);
  const [customProjects, setCustomProjects] = useState<CustomProject[]>([]);

  /** The custom projects as the main process keeps them (~/.tars/projects.json), unless the reader has gone. */
  const readCustomProjects = useCallback(async (gone: () => boolean) => {
    const list = await window.electronAPI?.fs?.listProjects().catch(() => []);
    if (gone() || !list) return;
    setCustomProjects(list.filter(p => p.custom).map(p => ({
      path: p.path, name: p.name, addedAt: p.lastModified ?? '',
    })));
  }, []);
  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [defaultProjectPath, setDefaultProjectPath] = useState<string>('');

  // Agent dialog state
  const [showAgentDialog, setShowAgentDialog] = useState(false);
  // Default project confirmation dialog
  const [pendingDefaultPath, setPendingDefaultPath] = useState<string | null>(null);
  // The folder Remove asks about, before it goes.
  const [pendingRemove, setPendingRemove] = useState<{ path: string; name: string } | null>(null);
  // Main's words when it refused the remove pendingRemove asks about ('' for none), and while it is asked.
  const [removeRefusal, setRemoveRefusal] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const closeRemove = () => {
    setPendingRemove(null);
    setRemoveRefusal(null);
  };
  // Where focus goes once a removed project's card, and the panel or question
  // that had it, are gone: the card still there if Tars found the folder too,
  // else the next card's Open, the one before, or "+ Project". Never the body.
  const [refocus, setRefocus] = useState<{ paths: string[] } | null>(null);
  const addProject = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus) return;
    const cards = [...document.querySelectorAll<HTMLElement>('[data-project-card]')];
    const target = refocus.paths
      .map(p => cards.find(c => c.dataset.projectCard === p)?.querySelector<HTMLElement>('[data-project-open]'))
      .find(Boolean) ?? addProject.current;
    target?.focus({ preventScroll: false });
    setRefocus(null);
  }, [refocus]);

  // A project's panel slides over the page on a scrim, so it is a dialog and a
  // layer (lib/layer-stack), as every dialog is: Escape closes the top layer (a
  // dialog opened from the panel before the panel), Tab and Shift+Tab stay in
  // it, and focus goes back to what opened it (board 10, gap 1).
  const panel = useRef<HTMLDivElement>(null);
  const panelFor = selectedProject?.id ?? null;
  useEffect(() => {
    if (!panelFor) return;
    const el = panel.current;
    const shut = openLayer({ element: () => panel.current, onClose: () => setSelectedProject(null), opener: currentOpener(el) });
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return shut;
  }, [panelFor]);
  // Project terminal dialog: the id of the live PTY, plus the folder it opened in
  const [terminalPty, setTerminalPty] = useState<{ id: string; cwd: string; backlog: PtyBacklog } | null>(null);
  const [terminalOpening, setTerminalOpening] = useState(false);

  // Load git branch for selected project
  const loadGitBranch = useCallback(async (projectPath: string) => {
    if (!projectPath || typeof window === 'undefined' || !window.electronAPI?.shell?.branch) {
      setGitBranch(null);
      return;
    }

    setGitLoading(true);
    try {
      const result = await window.electronAPI.shell.branch(projectPath);

      if (result.success && result.output) {
        const branch = stripAnsi(result.output).replace(/\r/g, '').trim();
        setGitBranch(branch || null);
      } else {
        setGitBranch(null);
      }
    } catch (err) {
      console.error('Failed to get git branch:', err);
      setGitBranch(null);
    } finally {
      setGitLoading(false);
    }
  }, []);

  // Load git branch when project is selected
  useEffect(() => {
    if (selectedProject) {
      loadGitBranch(selectedProject.path);
    } else {
      setGitBranch(null);
    }
  }, [selectedProject, loadGitBranch]);

  // Open a shell in the project folder.
  //
  // This button used to call `window.electronAPI.shell.openTerminal(...)`. That
  // method was deleted from the preload bridge when shell.exec and friends were
  // removed, but the call site and its `electron.d.ts` declaration stayed - so
  // the optional chain stopped at `shell` (which exists), `.openTerminal` was
  // `undefined`, and every click threw a TypeError inside the handler. The
  // button was dead in every shipped build, silently.
  //
  // It now runs on `pty:create`, which the bridge really does expose, and the
  // shell appears in-app instead of in Terminal.app.
  //
  // The page listens to the PTY before it asks for one: the shell writes its
  // banner and first prompt while <Terminal> is still on its way, a dynamic
  // import away, and the terminal hears the PTY only once mounted. It takes
  // what came then (lib/pty-backlog). A page left before pty:create answers
  // lets go of both, the listening and the shell.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const openProjectTerminal = useCallback(async (projectPath: string) => {
    const pty = window.electronAPI?.pty;
    if (!pty?.create) return;
    setTerminalOpening(true);
    try {
      const opened = await openPtyHeard(pty, { cwd: projectPath }, () => mounted.current);
      if (opened) setTerminalPty({ id: opened.id, cwd: projectPath, backlog: opened.backlog });
    } catch (err) {
      console.error('Failed to open terminal:', err);
    } finally {
      setTerminalOpening(false);
    }
  }, []);

  const closeProjectTerminal = useCallback(() => setTerminalPty(null), []);

  // One effect owns the PTY's lifetime. It subscribes so a shell that exits on
  // its own (`exit`, Ctrl-D) takes the dialog with it, and its cleanup kills the
  // process - which covers closing the dialog and navigating away from the page
  // alike. Without that kill an orphaned login shell would sit in the main
  // process with nothing attached to read it. Killing an id that already exited
  // is a no-op in the handler.
  useEffect(() => {
    if (!terminalPty) return;
    const ptyId = terminalPty.id;
    const unsubscribe = window.electronAPI?.pty?.onExit(({ id }) => {
      if (id === ptyId) setTerminalPty(null);
    });
    return () => {
      unsubscribe?.();
      // Closed before its terminal came to take what the page heard for it.
      terminalPty.backlog.drop();
      window.electronAPI?.pty?.kill({ id: ptyId }).catch(() => {});
    };
  }, [terminalPty]);

  // Custom projects live in ~/.tars/projects.json (main process): they
  // survive app updates and every surface sees them (agent creation, team
  // deployment, Brain). Anything left in localStorage is migrated once.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const legacyRaw = localStorage.getItem(CUSTOM_PROJECTS_KEY);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw) as CustomProject[];
          // What main refused stays here for the next visit, rather than being lost with the old list.
          const kept = await moveLegacyProjects(legacy, window.electronAPI?.fs?.addCustomProject);
          if (kept.length) localStorage.setItem(CUSTOM_PROJECTS_KEY, JSON.stringify(kept));
          else localStorage.removeItem(CUSTOM_PROJECTS_KEY);
        }
      } catch (err) {
        console.error('Failed to migrate custom projects:', err);
      }
      await readCustomProjects(() => cancelled);
    })();
    return () => { cancelled = true; };
  }, [readCustomProjects]);

  // A folder added from the sidebar while this page is on screen: the route does
  // not change, so the page is not mounted again, and it reads its list again here.
  useEffect(() => {
    let cancelled = false;
    const reread = () => {
      void readCustomProjects(() => cancelled);
      void refreshFolders();
    };
    window.addEventListener(PROJECTS_CHANGED, reread);
    return () => {
      cancelled = true;
      window.removeEventListener(PROJECTS_CHANGED, reread);
    };
  }, [readCustomProjects, refreshFolders]);

  // Add a new project: the sidebar's own add, as Home's, so a folder main refuses is said where B draws it (frame
  // `B · Home, a folder refused`) and one it adds reaches this page through PROJECTS_CHANGED. The card used to be
  // added here whatever main answered.
  const handleAddProject = () => {
    window.dispatchEvent(new Event(ADD_PROJECT_REQUEST));
  };

  // Asks main to remove a custom project, once asked (pendingRemove): main's words when it refuses, which the
  // question then says, keeping the card; null when it is done, and the card goes (dropProject).
  const askRemove = async (projectPath: string, name: string): Promise<string | null> => {
    try {
      const answer = await window.electronAPI?.fs?.removeCustomProject(projectPath);
      const refused = refusalWords(answer, '');
      if (refused !== null) console.error(`Main did not remove ${name}:`, answer);
      return refused;
    } catch (err) {
      // What Electron wraps a throw in stays here: the question says only that it was not removed.
      console.error(`Tars could not ask main to remove ${name}:`, err);
      return '';
    }
  };

  // The card of a project main removed goes, and focus moves to the next card (refocus, above).
  const dropProject = (projectPath: string) => {
    const at = projects.findIndex(p => p.path === projectPath);
    setRefocus({ paths: [projectPath, ...(at >= 0 ? [projects[at + 1], projects[at - 1]] : [])].flatMap(p => (typeof p === 'string' ? [p] : p ? [p.path] : [])) });
    setCustomProjects(customProjects.filter(p => p.path !== projectPath));
    if (selectedProject?.path === projectPath) {
      setSelectedProject(null);
    }
  };

  // Check if a project is custom
  const isCustomProject = (projectPath: string) => {
    return customProjects.some(p => p.path === projectPath);
  };

  // Load hidden & default from app settings (file-based, persists across restarts)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI?.appSettings?.get) return;
    window.electronAPI.appSettings.get().then((settings: Record<string, unknown>) => {
      if (Array.isArray(settings?.hiddenProjects)) setHiddenProjects(settings.hiddenProjects as string[]);
      if (typeof settings?.defaultProjectPath === 'string') setDefaultProjectPath(settings.defaultProjectPath);
      // Favourites are no longer shown on this page, but the setting is still
      // read by NewChatModal - fold any legacy localStorage list into it once
      // so nothing is stranded.
      try {
        const stored = localStorage.getItem('dorothy-favorite-projects');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const existing = Array.isArray(settings?.favoriteProjects) ? settings.favoriteProjects as string[] : [];
            window.electronAPI?.appSettings?.save({
              favoriteProjects: Array.from(new Set([...existing, ...parsed])),
            });
          }
          localStorage.removeItem('dorothy-favorite-projects');
        }
      } catch {}
    }).catch(() => {});
  }, []);

  // Save hidden to app settings
  const saveHidden = (newHidden: string[]) => {
    setHiddenProjects(newHidden);
    window.electronAPI?.appSettings?.save({ hiddenProjects: newHidden });
  };

  // Toggle hidden (stored by path for cross-component compatibility)
  const toggleHidden = (projectPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (hiddenProjects.includes(projectPath)) {
      saveHidden(hiddenProjects.filter(p => p !== projectPath));
    } else {
      saveHidden([...hiddenProjects, projectPath]);
    }
  };

  const isHidden = (projectPath: string) => hiddenProjects.includes(projectPath);

  // Set default project (with confirmation if replacing)
  const handleSetDefault = (projectPath: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    // Unpin if already default
    if (defaultProjectPath === projectPath) {
      setDefaultProjectPath('');
      window.electronAPI?.appSettings?.save({ defaultProjectPath: '' });
      return;
    }
    // If another default exists, ask for confirmation
    if (defaultProjectPath) {
      setPendingDefaultPath(projectPath);
      return;
    }
    // No existing default, just set it
    setDefaultProjectPath(projectPath);
    window.electronAPI?.appSettings?.save({ defaultProjectPath: projectPath });
  };

  const confirmSetDefault = () => {
    if (pendingDefaultPath) {
      setDefaultProjectPath(pendingDefaultPath);
      window.electronAPI?.appSettings?.save({ defaultProjectPath: pendingDefaultPath });
      setPendingDefaultPath(null);
    }
  };

  const isDefaultProject = (projectPath: string) => defaultProjectPath === projectPath;

  // Segment-boundary matching. The old version used endsWith(), and since
  // normalizing '/' produced an empty string, endsWith('') was true for every
  // path - one phantom card claimed every agent on the machine. A drive root
  // stays a root the same way (lib/display-path.ts).
  const pathsMatch = pathsNest;

  // Get agents for the selected project
  const projectAgents = selectedProject
    ? agents.filter(a => pathsMatch(a.projectPath, selectedProject.path))
    : [];

  // Handle creating a new agent
  const handleCreateAgent = async (
    projectPath: string,
    skills: string[],
    prompt: string,
    model?: string,
    worktree?: { enabled: boolean; branchName: string },
    character?: AgentCharacter,
    name?: string,
    secondaryProjectPath?: string,
    permissionMode?: AgentPermissionMode,
    provider?: import('@/types/electron').AgentProvider,
    localModel?: string,
    obsidianVaultPaths?: string[],
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max',
    role?: 'orchestrator' | 'worker',
    cliPath?: string,
  ) => {
    try {
      const resolvedModel = (provider !== 'local' && model && model !== 'default') ? model : undefined;
      const agent = await createAgent({
        projectPath,
        skills,
        worktree,
        character,
        name,
        secondaryProjectPath,
        permissionMode,
        effort,
        provider,
        model: resolvedModel,
        localModel,
        obsidianVaultPaths,
        role,
        cliPath,
      });

      if (prompt) {
        setTimeout(async () => {
          await startAgent(agent.id, prompt, { model: resolvedModel, provider, localModel });
        }, 600);
      }

      setShowAgentDialog(false);
    } catch (err) {
      console.error('Failed to create agent:', err);
      // The dialog keeps what was typed on a failed create, and says why.
      return { error: ipcReason(err, 'no reason was given') };
    }
  };

  // Handle restarting an agent
  const handleRestartAgent = async (agent: AgentStatus, resume: boolean = false) => {
    const prompt = resume ? '/resume' : 'Continue working on the previous task';
    try {
      await startAgent(agent.id, prompt, { resume });
    } catch (err) {
      console.error('Failed to restart agent:', err);
    }
  };

  const { messages, loading: messagesLoading } = useSessionMessages(
    selectedProject?.id || null,
    selectedSession
  );

  // Merge Claude Code projects with custom projects
  const claudeProjects = data?.projects || [];
  const allProjects = useMemo(() => {
    const merged: ClaudeProject[] = [...claudeProjects];
    customProjects.forEach(cp => {
      const exists = claudeProjects.some(p => pathsMatch(p.path, cp.path));
      if (!exists) {
        merged.push({
          id: `custom-${cp.path}`,
          name: cp.name,
          path: cp.path,
          sessions: [],
          lastActivity: new Date(cp.addedAt),
        });
      }
    });
    return merged;
  }, [claudeProjects, customProjects]);

  // One grid, no tabs. Hidden projects sink to the end rather than vanishing:
  // the tab strip that used to bring them back is gone, so the card's own
  // `unhide` button is the only way out and it has to stay reachable.
  const projects = useMemo(() => {
    const visible = allProjects.filter(p => !hiddenProjects.includes(p.path));
    const hidden = allProjects.filter(p => hiddenProjects.includes(p.path));
    return [...visible, ...hidden];
  }, [allProjects, hiddenProjects]);

  const getMessagePreview = (content: string | unknown[]): string => {
    if (typeof content === 'string') {
      return content.slice(0, 100) + (content.length > 100 ? '...' : '');
    }
    if (Array.isArray(content)) {
      for (const item of content) {
        if (typeof item === 'object' && item !== null) {
          const obj = item as Record<string, unknown>;
          if (obj.type === 'text' && typeof obj.text === 'string') {
            const text = obj.text;
            return text.slice(0, 100) + (text.length > 100 ? '...' : '');
          }
        }
      }
    }
    return 'Message content';
  };

  // Get short path for display
  const getShortPath = (path: string) => {
    const { parts, sep } = splitPath(path);
    if (parts.length <= 3) return path;
    return '~' + sep + parts.slice(-2).join(sep);
  };

  if (loading && !data) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <LoadingState loading what="Still loading your projects…" detail="scanning the project directories" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <ErrorState
          title="Could not read your projects."
          detail={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Projects"
        subtitle="Every folder Tars knows about, and what is running in it."
        actions={hasElectron ? (
          <Button ref={addProject} variant="primary" size="md" onClick={handleAddProject}>
            + Project
          </Button>
        ) : undefined}
      />

      {/* Projects Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {projects.map((project) => {
          const isSelected = selectedProject?.id === project.id;
          const linkedAgents = agents.filter(a => pathsMatch(a.projectPath, project.path));
          const hidden = isHidden(project.path);
          const custom = isCustomProject(project.path);
          // None for a custom project Claude Code has not run in: no chip
          // rather than "Invalid Date".
          const lastActive = lastActiveLabel(project.lastActivity);

          return (
            <div
              key={project.id}
              data-project-card={project.path}
              className={`flex flex-col gap-2 border bg-card p-3 transition-colors ${
                isSelected ? 'border-border-accent' : 'border-border'
              } ${hidden ? 'opacity-50' : ''}`}
            >
              {/* Name, and how many agents are living in the folder */}
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="min-w-0 truncate text-[12.5px] text-foreground" title={project.name}>
                  {project.name}
                </h3>
                <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                  {linkedAgents.length} agents
                </span>
              </div>

              <p className="truncate font-mono text-[10.5px] text-muted-foreground" title={project.path}>
                {getShortPath(project.path)}
              </p>

              <div className="flex flex-wrap items-center gap-1.5">
                <MetaChip>{project.sessions.length} sessions</MetaChip>
                {lastActive && <MetaChip>{lastActive}</MetaChip>}
                {isDefaultProject(project.path) && <MetaChip>default</MetaChip>}
                {custom && <MetaChip>custom</MetaChip>}
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <Button
                  size="sm"
                  className={ROW_ACTION}
                  data-project-open
                  onClick={() => setSelectedProject(isSelected ? null : project)}
                >
                  open
                </Button>
                <Button
                  size="sm"
                  className={ROW_ACTION}
                  onClick={(e) => toggleHidden(project.path, e)}
                >
                  {hidden ? 'unhide' : 'hide'}
                </Button>
                <Button
                  size="sm"
                  className={ROW_ACTION}
                  disabled={!custom}
                  reason="Only folders you added yourself can be removed"
                  onClick={() => setPendingRemove({ path: project.path, name: project.name })}
                >
                  remove
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Empty state. The page used to also carry a full-width "Add a folder"
          row under the grid, which called the very same handleAddProject as
          "+ Project" in the header: two controls, one action, on screen at once.
          The row is gone; the button here is the only place the header control
          is worth repeating, because an empty grid is the one case where the
          header is not the obvious next thing to look at. */}
      {projects.length === 0 && (
        <div className="border border-border bg-card p-6 text-center">
          <p className="text-[12.5px] text-foreground">No projects yet</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Add a folder, or run any agent CLI in one and it shows up here.
            A folder you add is remembered on disk, so an update never loses it.
          </p>
          {hasElectron && (
            <Button variant="primary" size="md" className="mt-3" onClick={handleAddProject}>
              + Project
            </Button>
          )}
        </div>
      )}

      {/* Project Detail Panel (Slide-out) */}
      <AnimatePresence>
        {selectedProject && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedProject(null)}
              className="fixed inset-0 bg-scrim z-40"
            />

            {/* Panel */}
            <motion.div
              ref={panel}
              role="dialog"
              aria-modal="true"
              aria-labelledby="project-panel-title"
              tabIndex={-1}
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed right-0 top-0 bottom-0 w-full max-w-lg bg-background border-l border-border z-50 overflow-y-auto outline-none"
            >
              {/* Header - no coloured rule under it (R2), no icon-only close (R7) */}
              <div className="sticky top-0 bg-card border-b border-border z-10">
                <div className="p-4 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 id="project-panel-title" className="font-serif text-2xl leading-[1.15] truncate">{selectedProject.name}</h2>
                    <p className="text-xs text-muted-foreground font-mono truncate mt-0.5">
                      {selectedProject.path}
                    </p>
                  </div>
                  <Button size="sm" className={ROW_ACTION} onClick={() => setSelectedProject(null)}>
                    close
                  </Button>
                </div>

                {/* Git Branch */}
                {hasElectron && (
                  <div className="px-4 pb-3 flex items-center gap-2">
                    {gitLoading ? (
                      <BrandSpinner size={14} />
                    ) : (
                      <span className="text-xs font-mono text-muted-foreground truncate">
                        {gitBranch || 'not a git repository'}
                      </span>
                    )}
                    <Button
                      size="sm"
                      className={`${ROW_ACTION} ml-auto`}
                      onClick={() => loadGitBranch(selectedProject.path)}
                    >
                      refresh
                    </Button>
                  </div>
                )}
              </div>

              {/* Content */}
              <div className="p-4 space-y-4">
                {/* Quick Actions */}
                <div className="flex gap-2">
                  <Button
                    size="md"
                    className="flex-1"
                    onClick={() => window.electronAPI?.shell?.reveal(selectedProject.path)}
                  >
                    {showFolderLabel(rendererPlatform())}
                  </Button>
                  <Button
                    size="md"
                    className="flex-1"
                    disabled={!hasElectron || terminalOpening}
                    onClick={() => openProjectTerminal(selectedProject.path)}
                    title="Open a terminal in this folder"
                  >
                    {terminalOpening ? 'Opening…' : 'Terminal'}
                  </Button>
                  {hasElectron && (
                    <Button
                      variant="primary"
                      size="md"
                      className="flex-1"
                      onClick={() => setShowAgentDialog(true)}
                    >
                      Launch Agent
                    </Button>
                  )}
                </div>

                {/* Set as default - selected is a box, not a warning-tinted fill */}
                <Button
                  size="md"
                  className="w-full"
                  active={isDefaultProject(selectedProject.path)}
                  onClick={() => handleSetDefault(selectedProject.path)}
                >
                  {isDefaultProject(selectedProject.path) ? 'Default project' : 'Pin as default'}
                </Button>

                {/* Stats */}
                <div className="grid grid-cols-3 gap-2">
                  <Panel className="text-center">
                    <p className="font-serif text-2xl leading-none">{selectedProject.sessions.length}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">Sessions</p>
                  </Panel>
                  <Panel className="text-center">
                    <p className="font-serif text-2xl leading-none">{projectAgents.length}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">Agents</p>
                  </Panel>
                  <Panel className="text-center">
                    <p className="text-sm">{lastActiveLabel(selectedProject.lastActivity) ?? 'unknown'}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">Last active</p>
                  </Panel>
                </div>

                {/* Project Agents */}
                {hasElectron && projectAgents.length > 0 && (
                  <Panel>
                    <PanelCaption className="mb-3">AGENTS ({projectAgents.length})</PanelCaption>

                    <div className="space-y-2">
                      {projectAgents.map((agent) => {
                        const tone = statusTone(agent.status);
                        // A stopped agent is at rest too, and is started again from here.
                        // Frame: `Agent stopped · who and why`.
                        const atRest = agent.status === 'idle' || agent.status === 'completed' || agent.status === 'stopped';
                        // An asleep one offers wake, which starts it again on its
                        // conversation, off while it comes back. Frame: `Agent asleep ·
                        // and how it wakes`.
                        const waking = !!wakingLine(agent);
                        const asleep = agent.status === 'asleep';

                        return (
                          <div
                            key={agent.id}
                            data-project-agent={agent.id}
                            className="p-3 bg-secondary border border-border"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {asleep || waking ? (
                                  <StatusSquare tone={waking ? 'waiting' : 'idle'} hollow={!waking} />
                                ) : (
                                  <StatusSquare tone={tone} />
                                )}
                                <span className="truncate text-xs font-semibold text-foreground">
                                  {agent.name || `Agent ${agent.id.slice(0, 6)}`}
                                </span>
                                {waking ? (
                                  <span className="text-[11px] font-mono shrink-0 text-status-waiting">waking</span>
                                ) : (
                                  <span className={`text-[11px] font-mono shrink-0 ${STATUS_COLORS[agent.status].text}`}>
                                    {statusWord(agent.status)}
                                  </span>
                                )}
                              </div>

                              {(asleep || waking) && (
                                <div className="flex items-center gap-2 shrink-0">
                                  <Button
                                    size="sm"
                                    className={ROW_ACTION}
                                    disabled={waking}
                                    onClick={() => {
                                      wakeAgent(agent.id).then(
                                        result => { if (!result.success) console.error('Failed to wake agent:', result.error); },
                                        error => console.error('Failed to wake agent:', error),
                                      );
                                    }}
                                  >
                                    wake
                                  </Button>
                                </div>
                              )}

                              {atRest && !waking && (
                                <div className="flex items-center gap-2 shrink-0">
                                  <Button
                                    size="sm"
                                    className={ROW_ACTION}
                                    onClick={() => handleRestartAgent(agent, true)}
                                  >
                                    resume
                                  </Button>
                                  <Button
                                    size="sm"
                                    className={ROW_ACTION}
                                    onClick={() => handleRestartAgent(agent, false)}
                                  >
                                    start
                                  </Button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Panel>
                )}

                {/* Sessions */}
                <Panel>
                  <PanelCaption className="mb-3">SESSIONS ({selectedProject.sessions.length})</PanelCaption>

                  {selectedProject.sessions.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">No sessions yet</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedProject.sessions.slice(0, 5).map((session) => (
                        <button
                          key={session.id}
                          onClick={() => setSelectedSession(selectedSession === session.id ? null : session.id)}
                          className={`
                            w-full text-left p-3 transition-colors border
                            ${selectedSession === session.id
                              ? 'bg-secondary border-border-accent'
                              : 'bg-bg-tertiary border-border hover:border-border-accent'
                            }
                          `}
                        >
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-mono text-muted-foreground truncate">
                              {session.id.slice(0, 12)}...
                            </p>
                            <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${selectedSession === session.id ? 'rotate-180' : ''
                              }`} />
                          </div>
                          <p className="text-xs text-muted-foreground mt-1">
                            {lastActiveLabel(session.lastActivity)}
                          </p>
                        </button>
                      ))}
                      {selectedProject.sessions.length > 5 && (
                        <p className="text-xs text-muted-foreground text-center pt-2">
                          +{selectedProject.sessions.length - 5} more sessions
                        </p>
                      )}
                    </div>
                  )}
                </Panel>

                {/* Session Messages */}
                <AnimatePresence>
                  {selectedSession && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="border border-border bg-card p-3 overflow-hidden"
                    >
                      <PanelCaption className="mb-3">MESSAGES</PanelCaption>

                      {messagesLoading ? (
                        <div className="flex items-center justify-center py-8">
                          <BrandSpinner size={30} label="Loading messages" />
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-64 overflow-y-auto">
                          {messages.slice(0, 10).map((message) => (
                            <div
                              key={message.uuid}
                              className={`p-3 ${message.type === 'user' ? 'bg-secondary' : 'bg-bg-tertiary'}`}
                            >
                              <p className="text-[10px] text-muted-foreground mb-1">
                                {message.type === 'user' ? 'You' : 'Claude'}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {getMessagePreview(message.content)}
                              </p>
                            </div>
                          ))}
                          {messages.length === 0 && (
                            <p className="text-sm text-muted-foreground text-center py-4">
                              No messages found
                            </p>
                          )}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Project Path */}
                <Panel>
                  <PanelCaption className="mb-2">FULL PATH</PanelCaption>
                  <p className="font-mono text-xs text-muted-foreground break-all select-all">
                    {selectedProject.path}
                  </p>
                </Panel>

                {/* Delete Custom Project */}
                {isCustomProject(selectedProject.path) && (
                  <Button
                    variant="danger"
                    size="md"
                    className="w-full"
                    onClick={() => setPendingRemove({ path: selectedProject.path, name: selectedProject.name })}
                  >
                    Remove project
                  </Button>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Replace Default Project Confirmation Dialog */}
      {pendingDefaultPath && (
        <DialogShell
          onClose={() => setPendingDefaultPath(null)}
          title="Replace default project?"
          footerRight={
            <>
              <Button size="md" onClick={() => setPendingDefaultPath(null)}>
                Cancel
              </Button>
              <Button variant="primary" size="md" onClick={confirmSetDefault}>
                Replace
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted-foreground">
            <span className="text-foreground font-mono">{lastPathPart(defaultProjectPath)}</span> is currently the default project. Replace it with{' '}
            <span className="text-foreground font-mono">{lastPathPart(pendingDefaultPath)}</span>?
          </p>
        </DialogShell>
      )}

      {/* Remove a folder you added: asked first, as the other removals are (board 10, gap 3). */}
      {pendingRemove && (
        <DialogShell
          onClose={closeRemove}
          width={460}
          title={`Remove ${pendingRemove.name}?`}
          subtitle="Tars stops listing this folder. Nothing in it is deleted, and you can add it again."
          // A remove main refused: the question stays, with main's words, and the card with it, as a create the New
          // agent dialog could not make (frame `Overlay · New agent · not created`).
          footerLeft={removeRefusal !== null && (
            <p role="alert" className="text-xs text-status-error">
              Not removed{removeRefusal ? `: ${removeRefusal}` : ''}. {pendingRemove.name} is still listed.
            </p>
          )}
          footerRight={
            <>
              <Button variant="secondary" onClick={closeRemove}>Cancel</Button>
              <Button
                variant="danger"
                disabled={removing}
                onClick={async () => {
                  const { path, name } = pendingRemove;
                  setRemoving(true);
                  const refused = await askRemove(path, name);
                  setRemoving(false);
                  if (refused !== null) { setRemoveRefusal(refused); return; }
                  closeRemove();
                  dropProject(path);
                }}
              >
                {`Remove ${pendingRemove.name}`}
              </Button>
            </>
          }
        />
      )}

      {/* Project Terminal */}
      {terminalPty && (
        <DialogShell
          onClose={closeProjectTerminal}
          width={860}
          title="Terminal"
          subtitle={terminalPty.cwd}
          footerRight={
            <Button size="md" onClick={closeProjectTerminal}>
              Close
            </Button>
          }
        >
          <Terminal ptyId={terminalPty.id} backlog={terminalPty.backlog} className="h-[420px]" />
        </DialogShell>
      )}

      {/* Launch Agent Modal */}
      <NewChatModal
        open={showAgentDialog}
        onClose={() => setShowAgentDialog(false)}
        onSubmit={handleCreateAgent}
        projects={electronProjects.map(p => ({ path: p.path, name: p.name }))}
        onBrowseFolder={isElectron() ? openFolderDialog : undefined}
        installedSkills={installedSkills}
        onRefreshSkills={refreshSkills}
        initialProjectPath={selectedProject?.path}
        initialStep={2}
      />
    </div>
  );
}
