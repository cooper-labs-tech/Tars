import { contextBridge, ipcRenderer } from 'electron';
import type { AgentStatus } from './types';

// Agent event types
type AgentEventCallback = (event: {
  type: string;
  agentId: string;
  ptyId?: string;
  data: string;
  timestamp: string;
  exitCode?: number;
}) => void;

// PTY event types
type PtyDataCallback = (event: { id: string; data: string }) => void;
type PtyExitCallback = (event: { id: string; exitCode: number }) => void;

// What the renderer's Sentry SDK talks to main through, as @sentry/electron's
// own preload would expose it: this window is sandboxed and cannot load that
// one. Only the renderer's start and its envelopes pass, to main's
// IPCMode.Classic listeners, where report.ts rebuilds each error; its scope
// (user, extra, breadcrumbs, attachments), feedback, logs, metrics and status
// pings go nowhere. Main listens only once error reports are turned on.
contextBridge.exposeInMainWorld('__SENTRY_IPC__', {
  'sentry-ipc': {
    sendRendererStart: () => ipcRenderer.send('sentry-ipc.start'),
    sendEnvelope: (envelope: string | Uint8Array) => ipcRenderer.send('sentry-ipc.envelope', envelope),
    sendScope: () => undefined,
    sendFeedback: async () => ({}),
    sendStatus: () => undefined,
    sendStructuredLog: () => undefined,
    sendMetric: () => undefined,
  },
});

// Expose protected APIs to renderer
contextBridge.exposeInMainWorld('electronAPI', {
  // PTY terminal management
  pty: {
    create: (params: { cwd?: string; cols?: number; rows?: number }) =>
      ipcRenderer.invoke('pty:create', params),
    write: (params: { id: string; data: string }) =>
      ipcRenderer.invoke('pty:write', params),
    resize: (params: { id: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('pty:resize', params),
    kill: (params: { id: string }) =>
      ipcRenderer.invoke('pty:kill', params),

    // Event listeners
    onData: (callback: PtyDataCallback) => {
      const listener = (_: unknown, event: { id: string; data: string }) => callback(event);
      ipcRenderer.on('pty:data', listener);
      return () => ipcRenderer.removeListener('pty:data', listener);
    },
    onExit: (callback: PtyExitCallback) => {
      const listener = (_: unknown, event: { id: string; exitCode: number }) => callback(event);
      ipcRenderer.on('pty:exit', listener);
      return () => ipcRenderer.removeListener('pty:exit', listener);
    },
  },

  // Agent management
  agent: {
    create: (config: {
      projectPath: string;
      skills: string[];
      worktree?: { enabled: boolean; branchName: string };
      character?: string;
      name?: string;
      secondaryProjectPath?: string;
      permissionMode?: 'plan' | 'normal' | 'auto' | 'bypass';
      effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
      provider?: string;
      model?: string;
      localModel?: string;
      obsidianVaultPaths?: string[];
      /** The Orchestrator toggle: 'orchestrator' makes it its project's one. */
      role?: 'orchestrator' | 'worker';
      /** The toggle's old name, read only when `role` is absent. */
      orchestratorMode?: boolean;
      cliPath?: string;
      /** The inference endpoint its harness runs on, with `model` one of its models. */
      endpointId?: string;
      /** Its own trace switch, off by default. */
      traces?: boolean;
    }) => ipcRenderer.invoke('agent:create', config),
    update: (params: {
      id: string;
      projectPath?: string;
      skills?: string[];
      secondaryProjectPath?: string | null;
      permissionMode?: 'plan' | 'normal' | 'auto' | 'bypass';
      effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
      name?: string;
      character?: string;
      model?: string | null;
      provider?: string;
      localModel?: string | null;
      savedPrompt?: string | null;
      obsidianVaultPaths?: string[];
      worktree?: { enabled: boolean; branchName: string };
      /** The Orchestrator toggle: 'orchestrator' takes the role from the
       *  project's current one, which becomes a worker; both CLIs restart. */
      role?: 'orchestrator' | 'worker';
      /** The toggle's old name, read only when `role` is absent. */
      orchestratorMode?: boolean;
      cliPath?: string | null;
      /** The inference endpoint its harness runs on, or null for none. */
      endpointId?: string | null;
      traces?: boolean;
    }) => ipcRenderer.invoke('agent:update', params),
    start: (params: { id: string; prompt: string; options?: { model?: string; resume?: boolean; provider?: string; localModel?: string } }) =>
      ipcRenderer.invoke('agent:start', params),
    get: (id: string) =>
      ipcRenderer.invoke('agent:get', id),
    list: () =>
      ipcRenderer.invoke('agent:list'),
    stop: (id: string, reason?: string) =>
      ipcRenderer.invoke('agent:stop', id, reason),
    remove: (id: string) =>
      ipcRenderer.invoke('agent:remove', id),
    answerPermission: (id: string, decision: 'allow' | 'deny' | 'ask', reason?: string, fingerprint?: string) =>
      ipcRenderer.invoke('agent:answerPermission', id, decision, reason, fingerprint),
    permissionQuestion: (id: string) =>
      ipcRenderer.invoke('agent:permissionQuestion', id),
    sendInput: (params: { id: string; input: string }) =>
      ipcRenderer.invoke('agent:input', params),
    wake: (id: string) =>
      ipcRenderer.invoke('agent:wake', id),
    setFirstTask: (params: { id: string; task: string | null }) =>
      ipcRenderer.invoke('agent:set-first-task', params),
    inbox: (id: string) =>
      ipcRenderer.invoke('agent:inbox', id),
    resize: (params: { id: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('agent:resize', params),
    setSecondaryProject: (params: { id: string; secondaryProjectPath: string | null }) =>
      ipcRenderer.invoke('agent:setSecondaryProject', params),

    // Event listeners
    onOutput: (callback: AgentEventCallback) => {
      const listener = (_: unknown, event: Parameters<AgentEventCallback>[0]) => callback(event);
      ipcRenderer.on('agent:output', listener);
      return () => ipcRenderer.removeListener('agent:output', listener);
    },
    onError: (callback: AgentEventCallback) => {
      const listener = (_: unknown, event: Parameters<AgentEventCallback>[0]) => callback(event);
      ipcRenderer.on('agent:error', listener);
      return () => ipcRenderer.removeListener('agent:error', listener);
    },
    onComplete: (callback: AgentEventCallback) => {
      const listener = (_: unknown, event: Parameters<AgentEventCallback>[0]) => callback(event);
      ipcRenderer.on('agent:complete', listener);
      return () => ipcRenderer.removeListener('agent:complete', listener);
    },
    onToolUse: (callback: AgentEventCallback) => {
      const listener = (_: unknown, event: Parameters<AgentEventCallback>[0]) => callback(event);
      ipcRenderer.on('agent:tool_use', listener);
      return () => ipcRenderer.removeListener('agent:tool_use', listener);
    },
    // A worker's work in hand and its queue, and each change of them.
    queue: (agentId: string) => ipcRenderer.invoke('agent:queue', agentId),
    onQueue: (callback: (view: unknown) => void) => {
      const listener = (_: unknown, view: unknown) => callback(view);
      ipcRenderer.on('agent:queue', listener);
      return () => ipcRenderer.removeListener('agent:queue', listener);
    },
    stopTask: (agentId: string, ref: string) =>
      ipcRenderer.invoke('agent:task-stop', agentId, ref),
    onTask: (callback: (event: unknown) => void) => {
      const listener = (_: unknown, event: unknown) => callback(event);
      ipcRenderer.on('agent:task', listener);
      return () => ipcRenderer.removeListener('agent:task', listener);
    },
    onStatus: (callback: (event: { type: string; agentId: string; status: string; timestamp: string; waitingReason?: string; permissionAsk?: AgentStatus['permissionAsk'] | null }) => void) => {
      const listener = (_: unknown, event: { type: string; agentId: string; status: string; timestamp: string }) => callback(event);
      ipcRenderer.on('agent:status', listener);
      return () => ipcRenderer.removeListener('agent:status', listener);
    },
    onTick: (callback: (agents: Array<{
      id: string; name: string; character: string;
      status: string; displayStatus: string; statusLine: string;
      currentTask: string; projectName: string; lastActivity: string; provider: string;
      leftFullscreen?: boolean;
    }>) => void) => {
      const listener = (_: unknown, data: unknown) => callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on('agents:tick', listener);
      return () => ipcRenderer.removeListener('agents:tick', listener);
    },
    /**
     * A message that cannot go into this agent's terminal yet.
     *
     * Pushed whenever that changes, including the moment it stops being true,
     * where `waiting` is 0. It is the alternative to writing a note across
     * what somebody is half way through typing: the note waits, and the panel
     * says so, because the two things that end the wait, sending the draft or
     * clearing it, can only be done by the person at that keyboard.
     */
    /**
     * What is waiting right now, for a panel that has just opened.
     *
     * The event below is only heard by a window already listening, so a
     * Dashboard opened after a message started waiting knew nothing about it.
     * An agent absent from this list is holding nothing.
     */
    messagesWaiting: () =>
      ipcRenderer.invoke('agent:messagesWaiting'),
    onMessageWaiting: (callback: (waiting: { agentId: string; waiting: number; from: string[] }) => void) => {
      const listener = (_: unknown, data: unknown) => callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on('agent:message-waiting', listener);
      return () => ipcRenderer.removeListener('agent:message-waiting', listener);
    },
    /**
     * Restart the agent's CLI now, continuing its conversation. What a panel's
     * `restart` calls: a stop then a start begins a new conversation.
     */
    restart: (id: string) =>
      ipcRenderer.invoke('agent:restart', id),
    /**
     * The restarts waiting to apply a changed launch setting, for a window that
     * has just opened. An agent absent from the list has none waiting.
     */
    pendingRestarts: () =>
      ipcRenderer.invoke('agent:pendingRestarts'),
    /**
     * A restart started or stopped waiting, or now waits on something else.
     * `pending` is null once it happened or had nothing to do.
     */
    onRestartPending: (callback: (event: {
      agentId: string;
      pending: { settings: string[]; waitingFor: string } | null;
    }) => void) => {
      const listener = (_: unknown, data: unknown) => callback(data as Parameters<typeof callback>[0]);
      ipcRenderer.on('agent:restart-pending', listener);
      return () => ipcRenderer.removeListener('agent:restart-pending', listener);
    },
  },

  // Skills management
  // An agent's queue (2.0.5, lot 2): read it in order, pause and resume it, move or cancel an item.
  agentQueue: {
    get: (agentId: string) => ipcRenderer.invoke('agentQueue:get', agentId),
    pause: (agentId: string, reason?: string) => ipcRenderer.invoke('agentQueue:pause', agentId, reason),
    resume: (agentId: string) => ipcRenderer.invoke('agentQueue:resume', agentId),
    move: (ref: string, before?: string) => ipcRenderer.invoke('agentQueue:move', ref, before),
    cancel: (ref: string) => ipcRenderer.invoke('agentQueue:cancel', ref),
    drop: (agentId: string) => ipcRenderer.invoke('agentQueue:drop', agentId),
    onChanged: (callback: (view: unknown) => void) => {
      const listener = (_: unknown, view: unknown) => callback(view);
      ipcRenderer.on('agentQueue:changed', listener);
      return () => ipcRenderer.removeListener('agentQueue:changed', listener);
    },
  },

  skill: {
    install: (repo: string) =>
      ipcRenderer.invoke('skill:install', repo),
    installStart: (params: { repo: string; cols?: number; rows?: number }) =>
      ipcRenderer.invoke('skill:install-start', params),
    installWrite: (params: { id: string; data: string }) =>
      ipcRenderer.invoke('skill:install-write', params),
    installResize: (params: { id: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('skill:install-resize', params),
    installKill: (params: { id: string }) =>
      ipcRenderer.invoke('skill:install-kill', params),
    listInstalled: () =>
      ipcRenderer.invoke('skill:list-installed'),
    listInstalledAll: () =>
      ipcRenderer.invoke('skill:list-installed-all'),
    linkToProvider: (params: { skillName: string; providerId: string }) =>
      ipcRenderer.invoke('skill:link-to-provider', params),
    fetchMarketplace: () =>
      ipcRenderer.invoke('skill:fetch-marketplace') as Promise<{ skills: Array<{ rank: number; name: string; repo: string; installs: string; installsNum: number }> | null }>,
    onPtyData: (callback: (event: { id: string; data: string }) => void) => {
      const listener = (_: unknown, event: { id: string; data: string }) => callback(event);
      ipcRenderer.on('skill:pty-data', listener);
      return () => ipcRenderer.removeListener('skill:pty-data', listener);
    },
    onPtyExit: (callback: (event: { id: string; exitCode: number }) => void) => {
      const listener = (_: unknown, event: { id: string; exitCode: number }) => callback(event);
      ipcRenderer.on('skill:pty-exit', listener);
      return () => ipcRenderer.removeListener('skill:pty-exit', listener);
    },
    onInstallOutput: (callback: (event: { repo: string; data: string }) => void) => {
      const listener = (_: unknown, event: { repo: string; data: string }) => callback(event);
      ipcRenderer.on('skill:install-output', listener);
      return () => ipcRenderer.removeListener('skill:install-output', listener);
    },
  },

  // Several Claude subscriptions (DESIGN-COMPTES-CLAUDE.md, B6)
  claudeAccounts: {
    list: () => ipcRenderer.invoke('claude-accounts:list'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('claude-accounts:set-enabled', enabled),
    setThresholds: (params: { fiveHour: number; weekly: number }) =>
      ipcRenderer.invoke('claude-accounts:set-thresholds', params),
    add: (params: { label: string }) => ipcRenderer.invoke('claude-accounts:add', params),
    rename: (params: { id: string; label: string }) => ipcRenderer.invoke('claude-accounts:rename', params),
    setAccountEnabled: (params: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke('claude-accounts:set-account-enabled', params),
    reorder: (ids: string[]) => ipcRenderer.invoke('claude-accounts:reorder', ids),
    remove: (id: string) => ipcRenderer.invoke('claude-accounts:remove', id),
    refresh: (id?: string) => ipcRenderer.invoke('claude-accounts:refresh', id),
    loginStart: (params: { id: string; cols?: number; rows?: number }) =>
      ipcRenderer.invoke('claude-accounts:login-start', params),
    loginWrite: (params: { ptyId: string; data: string }) => ipcRenderer.invoke('claude-accounts:login-write', params),
    loginResize: (params: { ptyId: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('claude-accounts:login-resize', params),
    loginKill: (params: { ptyId: string }) => ipcRenderer.invoke('claude-accounts:login-kill', params),
    onLoginData: (callback: (event: { ptyId: string; data: string }) => void) => {
      const listener = (_: unknown, event: { ptyId: string; data: string }) => callback(event);
      ipcRenderer.on('claude-accounts:login-data', listener);
      return () => ipcRenderer.removeListener('claude-accounts:login-data', listener);
    },
    onLoginExit: (callback: (event: { ptyId: string; exitCode: number }) => void) => {
      const listener = (_: unknown, event: { ptyId: string; exitCode: number }) => callback(event);
      ipcRenderer.on('claude-accounts:login-exit', listener);
      return () => ipcRenderer.removeListener('claude-accounts:login-exit', listener);
    },
    onChanged: (callback: (view: unknown) => void) => {
      const listener = (_: unknown, view: unknown) => callback(view);
      ipcRenderer.on('claude-accounts:changed', listener);
      return () => ipcRenderer.removeListener('claude-accounts:changed', listener);
    },
    onAgentChanged: (callback: (event: unknown) => void) => {
      const listener = (_: unknown, event: unknown) => callback(event);
      ipcRenderer.on('claude-accounts:agent-changed', listener);
      return () => ipcRenderer.removeListener('claude-accounts:agent-changed', listener);
    },
    onAgentMoved: (callback: (event: unknown) => void) => {
      const listener = (_: unknown, event: unknown) => callback(event);
      ipcRenderer.on('claude-accounts:agent-moved', listener);
      return () => ipcRenderer.removeListener('claude-accounts:agent-moved', listener);
    },
    setAgentAccount: (params: { agentId: string; accountId: string | null }) =>
      ipcRenderer.invoke('claude-accounts:set-agent-account', params),
  },

  // Plugin management (with in-app terminal)
  plugin: {
    installStart: (params: { command: string; cols?: number; rows?: number }) =>
      ipcRenderer.invoke('plugin:install-start', params),
    installWrite: (params: { id: string; data: string }) =>
      ipcRenderer.invoke('plugin:install-write', params),
    installResize: (params: { id: string; cols: number; rows: number }) =>
      ipcRenderer.invoke('plugin:install-resize', params),
    installKill: (params: { id: string }) =>
      ipcRenderer.invoke('plugin:install-kill', params),
    onPtyData: (callback: (event: { id: string; data: string }) => void) => {
      const listener = (_: unknown, event: { id: string; data: string }) => callback(event);
      ipcRenderer.on('plugin:pty-data', listener);
      return () => ipcRenderer.removeListener('plugin:pty-data', listener);
    },
    onPtyExit: (callback: (event: { id: string; exitCode: number }) => void) => {
      const listener = (_: unknown, event: { id: string; exitCode: number }) => callback(event);
      ipcRenderer.on('plugin:pty-exit', listener);
      return () => ipcRenderer.removeListener('plugin:pty-exit', listener);
    },
  },

  // File system
  fs: {
    listProjects: () =>
      ipcRenderer.invoke('fs:list-projects'),
    readTextFile: (filePath: string) =>
      ipcRenderer.invoke('fs:read-text-file', filePath),
    writeTextFile: (params: { filePath: string; content: string }) =>
      ipcRenderer.invoke('fs:write-text-file', params),
    readProjectFiles: (params: { paths: string[]; relative: string[] }) =>
      ipcRenderer.invoke('fs:read-project-files', params),
    addCustomProject: (projectPath: string) =>
      ipcRenderer.invoke('fs:add-custom-project', projectPath),
    removeCustomProject: (projectPath: string) =>
      ipcRenderer.invoke('fs:remove-custom-project', projectPath),
  },

  // Claude data
  claude: {
    getData: () =>
      ipcRenderer.invoke('claude:getData'),
  },

  // Settings
  settings: {
    get: () =>
      ipcRenderer.invoke('settings:get'),
    save: (settings: {
      enabledPlugins?: Record<string, boolean>;
      env?: Record<string, string>;
      hooks?: Record<string, unknown>;
      includeCoAuthoredBy?: boolean;
      permissions?: { allow: string[]; deny: string[] };
    }) =>
      ipcRenderer.invoke('settings:save', settings),
    getInfo: () =>
      ipcRenderer.invoke('settings:getInfo'),
  },

  // App settings (notifications, etc.)
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    dataDir: () => ipcRenderer.invoke('app:dataDir'),
  },

  usage: {
    byProvider: (sinceDays?: number) =>
      ipcRenderer.invoke('usage:by-provider', { sinceDays }),
    tasks: (query?: { since?: number; sinceDays?: number; projectPath?: string; agentId?: string }) =>
      ipcRenderer.invoke('usage:tasks', query ?? {}),
  },

  logs: {
    search: (query: string, opts?: { agentIds?: string[]; projectPath?: string; limit?: number }) =>
      ipcRenderer.invoke('logs:search', { query, ...opts }),
    tail: (agentId: string, lines?: number) =>
      ipcRenderer.invoke('logs:tail', { agentId, lines }),
    fleet: () => ipcRenderer.invoke('logs:fleet'),
  },

  review: {
    // listOnly: the file list without the patches, which review:file reads one at a time.
    diff: (repoPath: string, baseBranch?: string, opts?: { listOnly?: boolean }) =>
      ipcRenderer.invoke('review:diff', { repoPath, baseBranch, listOnly: opts?.listOnly === true }),
    file: (repoPath: string, file: string, baseBranch?: string) =>
      ipcRenderer.invoke('review:file', { repoPath, file, baseBranch }),
    repo: (repoPath: string) =>
      ipcRenderer.invoke('review:repo', { repoPath }),
    // Every repository of a project (services/review-repositories.ts): what was kept at once, a scan's findings as events.
    repositories: (projectPath: string, opts?: { refresh?: boolean }) =>
      ipcRenderer.invoke('review:repositories', { projectPath, refresh: opts?.refresh === true }),
    search: (query: string) =>
      ipcRenderer.invoke('review:search', { query }),
    cancel: (id: string) =>
      ipcRenderer.invoke('review:cancel', { id }),
    onRepositoriesEvent: (callback: (event: Record<string, unknown>) => void) => {
      const listener = (_: unknown, data: Record<string, unknown>) => callback(data);
      ipcRenderer.on('review:repositories:event', listener);
      return () => ipcRenderer.removeListener('review:repositories:event', listener);
    },
    onSearchEvent: (callback: (event: Record<string, unknown>) => void) => {
      const listener = (_: unknown, data: Record<string, unknown>) => callback(data);
      ipcRenderer.on('review:search:event', listener);
      return () => ipcRenderer.removeListener('review:search:event', listener);
    },
  },

  memoryHub: {
    sources: (projectPath?: string) =>
      ipcRenderer.invoke('memory:sources', { projectPath }),
    search: (query: string, opts?: { projectPath?: string; sources?: string[]; limit?: number }) =>
      ipcRenderer.invoke('memory:search', { query, ...opts }),
  },

  models: {
    list: (provider: string) =>
      ipcRenderer.invoke('models:list', { provider }),
    // The models a CLI offers itself (Qwen Code: the user's ~/.qwen/settings.json modelProviders).
    ofCli: (provider: string) =>
      ipcRenderer.invoke('models:cli', { provider }),
    price: (modelId: string, provider?: string) =>
      ipcRenderer.invoke('models:price', { modelId, provider }),
    catalogStatus: () =>
      ipcRenderer.invoke('models:catalog-status'),
    refresh: () =>
      ipcRenderer.invoke('models:refresh'),
  },

  // An API key per CLI (2.0.4, services/cli-keys.ts): the key goes in, never comes back.
  cliKeys: {
    list: () =>
      ipcRenderer.invoke('cliKeys:list'),
    set: (id: string, patch: { key?: string | null; envVar?: string | null }) =>
      ipcRenderer.invoke('cliKeys:set', id, patch),
  },

  // A secret of the settings (2.0.4, services/settings-secrets.ts): set or
  // cleared here, kept in ~/.tars-private, never sent back.
  secrets: {
    set: (field: string, value: string | null) =>
      ipcRenderer.invoke('secrets:set', field, value),
  },

  // The owner's switch, Claude in Chrome acts without asking (2.0.7): its own channel, kept in ~/.tars-private.
  chromeWithoutAsking: {
    get: () =>
      ipcRenderer.invoke('chromeWithoutAsking:get'),
    set: (on: boolean) =>
      ipcRenderer.invoke('chromeWithoutAsking:set', on),
  },

  appSettings: {
    get: () =>
      ipcRenderer.invoke('app:getSettings'),
    save: (settings: Record<string, unknown>) =>
      ipcRenderer.invoke('app:saveSettings', settings),
    onUpdated: (callback: (settings: unknown) => void) => {
      const listener = (_: unknown, settings: unknown) => callback(settings);
      ipcRenderer.on('settings:updated', listener);
      return () => ipcRenderer.removeListener('settings:updated', listener);
    },
  },

  // Slack bot
  slack: {
    test: () =>
      ipcRenderer.invoke('slack:test'),
    sendTest: () =>
      ipcRenderer.invoke('slack:sendTest'),
  },

  // Discord bot
  discord: {
    test: () =>
      ipcRenderer.invoke('discord:test'),
    sendTest: () =>
      ipcRenderer.invoke('discord:sendTest'),
    inviteUrl: (token: string) =>
      ipcRenderer.invoke('discord:inviteUrl', token),
  },

  // JIRA
  jira: {
    test: () =>
      ipcRenderer.invoke('jira:test'),
  },

  // SocialData (Twitter/X)
  socialData: {
    test: () =>
      ipcRenderer.invoke('socialdata:test'),
  },

  // X API (posting)
  xApi: {
    test: () =>
      ipcRenderer.invoke('xapi:test') as Promise<{ success: boolean; username?: string; error?: string }>,
  },

  // Google Workspace (gws CLI)
  gws: {
    detect: () =>
      ipcRenderer.invoke('gws:detect'),
    detectGcloud: () =>
      ipcRenderer.invoke('gws:detectGcloud'),
    authStatus: () =>
      ipcRenderer.invoke('gws:authStatus'),
    setup: () =>
      ipcRenderer.invoke('gws:setup'),
    remove: () =>
      ipcRenderer.invoke('gws:remove'),
    getMcpStatus: () =>
      ipcRenderer.invoke('gws:getMcpStatus'),
    listSkills: () =>
      ipcRenderer.invoke('gws:listSkills') as Promise<string[]>,
  },

  // Tasmania (Local LLM)
  tasmania: {
    test: () =>
      ipcRenderer.invoke('tasmania:test'),
    getStatus: () =>
      ipcRenderer.invoke('tasmania:getStatus'),
    getModels: () =>
      ipcRenderer.invoke('tasmania:getModels'),
    loadModel: (modelPath: string) =>
      ipcRenderer.invoke('tasmania:loadModel', modelPath),
    stopModel: () =>
      ipcRenderer.invoke('tasmania:stopModel'),
    getMcpStatus: () =>
      ipcRenderer.invoke('tasmania:getMcpStatus'),
    setup: () =>
      ipcRenderer.invoke('tasmania:setup'),
    remove: () =>
      ipcRenderer.invoke('tasmania:remove'),
  },

  // Ollama (local LLM server)
  ollama: {
    test: () =>
      ipcRenderer.invoke('ollama:test'),
  },

  // Dialogs
  dialog: {
    openFolder: () =>
      ipcRenderer.invoke('dialog:open-folder'),
    openFiles: () =>
      ipcRenderer.invoke('dialog:open-files') as Promise<string[]>,
    openAudio: () =>
      ipcRenderer.invoke('dialog:open-audio') as Promise<string | null>,
  },

  // Shell operations
  project: {
    listFiles: (root: string, maxDepth?: number) =>
      ipcRenderer.invoke('project:list-files', { root, maxDepth }),
    searchFiles: (root: string, query: string) =>
      ipcRenderer.invoke('project:search-files', { root, query }),
    searchContent: (root: string, query: string) =>
      ipcRenderer.invoke('project:search-content', { root, query }),
    // The first run (2.0.7, handlers/first-run-handlers.ts): made a repository, and what PR delivery still lacks
    gitInit: (projectPath: string) =>
      ipcRenderer.invoke('project:git-init', projectPath),
    readiness: (projectPath: string) =>
      ipcRenderer.invoke('project:readiness', projectPath),
  },

  shell: {
    // Opens Terminal.app in a directory. The bridge lost this method when the
    // general shell.exec primitive was removed, but `shell:open-terminal`
    // stayed registered and two call sites kept calling it - `shell` existed so
    // the optional chain went through, `.openTerminal` was undefined, and the
    // Settings "open" button threw a TypeError on every click in every shipped
    // build. Re-exposed deliberately with the directory only: the handler no
    // longer accepts a `command`, which is what made it an arbitrary-execution
    // channel.
    openTerminal: (params: { cwd: string }) => ipcRenderer.invoke('shell:open-terminal', { cwd: params.cwd }),
    version: (binary: string) => ipcRenderer.invoke('shell:version', { binary }),
    branch: (cwd: string) => ipcRenderer.invoke('shell:branch', { cwd }),
    reveal: (path: string) => ipcRenderer.invoke('shell:reveal', { path }),
  },

  // Orchestrator (Super Agent) management
  orchestrator: {
    getStatus: () =>
      ipcRenderer.invoke('orchestrator:getStatus'),
    setup: () =>
      ipcRenderer.invoke('orchestrator:setup'),
    remove: () =>
      ipcRenderer.invoke('orchestrator:remove'),
  },

  // Agent templates
  template: {
    list: () =>
      ipcRenderer.invoke('template:list'),
    get: (id: string) =>
      ipcRenderer.invoke('template:get', id),
    create: (input: Record<string, unknown>) =>
      ipcRenderer.invoke('template:create', input),
    update: (patch: Record<string, unknown>) =>
      ipcRenderer.invoke('template:update', patch),
    delete: (id: string) =>
      ipcRenderer.invoke('template:delete', id),
    duplicate: (id: string) =>
      ipcRenderer.invoke('template:duplicate', id),
    export: (ids: string[]) =>
      ipcRenderer.invoke('template:export', ids),
    import: (payload: unknown) =>
      ipcRenderer.invoke('template:import', payload),
  },

  // The lessons agents draw from their corrections (electron/handlers/lessons-handlers.ts): the owner's acts, window only.
  lessons: {
    list: () =>
      ipcRenderer.invoke('lessons:list'),
    promote: (id: string) =>
      ipcRenderer.invoke('lessons:promote', id),
    withdraw: (id: string) =>
      ipcRenderer.invoke('lessons:withdraw', id),
    correctors: (projectPath: string) =>
      ipcRenderer.invoke('lessons:correctors', projectPath),
    setCorrectors: (projectPath: string, ids: string[]) =>
      ipcRenderer.invoke('lessons:correctors:set', projectPath, ids),
    // What the window shows in a project's inbox chat: the notices of refusals and the weekly summaries.
    thread: (projectPath: string) =>
      ipcRenderer.invoke('lessons:thread', projectPath),
    // A refused lesson that looks like an agent being steered, at once (lessonNoticeAtOnce).
    onNotice: (callback: (notice: unknown) => void) => {
      const listener = (_: unknown, notice: unknown) => callback(notice);
      ipcRenderer.on('lessons:notice', listener);
      return () => ipcRenderer.removeListener('lessons:notice', listener);
    },
    // A project's weekly summary, as it is made.
    onSummary: (callback: (summary: unknown) => void) => {
      const listener = (_: unknown, summary: unknown) => callback(summary);
      ipcRenderer.on('lessons:summary', listener);
      return () => ipcRenderer.removeListener('lessons:summary', listener);
    },
    // A project's thread changed since it was told (the phone's answer came): read it again.
    onChanged: (callback: (change: unknown) => void) => {
      const listener = (_: unknown, change: unknown) => callback(change);
      ipcRenderer.on('lessons:changed', listener);
      return () => ipcRenderer.removeListener('lessons:changed', listener);
    },
  },

  // Hermes integration (remote scheduler wiring)
  hermes: {
    getConnectionInfo: () =>
      ipcRenderer.invoke('hermes:getConnectionInfo'),
    // The webhook secret, put on the clipboard by the main process; never answered to the page.
    copyWebhookSecret: () =>
      ipcRenderer.invoke('hermes:webhookSecret:copy'),
    getConnection: () =>
      ipcRenderer.invoke('hermes:connection:get'),
    saveConnection: (connection: Record<string, unknown>) =>
      ipcRenderer.invoke('hermes:connection:save', connection),
    importDesktopConnection: () =>
      ipcRenderer.invoke('hermes:connection:import'),
    // The relay to the user's Telegram through their Hermes: its state now, and each change of it.
    relayStatus: () =>
      ipcRenderer.invoke('hermes:relay:status'),
    onRelayStatus: (callback: (status: unknown) => void) => {
      const listener = (_: unknown, status: unknown) => callback(status);
      ipcRenderer.on('hermes:relay:status', listener);
      return () => ipcRenderer.removeListener('hermes:relay:status', listener);
    },
    // Tars's Hermes session: signed out, unreachable or an unmeasured version, now and at each change.
    sessionState: () =>
      ipcRenderer.invoke('hermes:session:state'),
    onSessionState: (callback: (state: unknown) => void) => {
      const listener = (_: unknown, state: unknown) => callback(state);
      ipcRenderer.on('hermes:session:state', listener);
      return () => ipcRenderer.removeListener('hermes:session:state', listener);
    },
    testConnection: (connection: Record<string, unknown>) =>
      ipcRenderer.invoke('hermes:connection:test', connection),
    signIn: (params: { connection: Record<string, unknown>; username: string; password: string; provider?: string }) =>
      ipcRenderer.invoke('hermes:signIn', params),
    signOut: (connection: Record<string, unknown>) =>
      ipcRenderer.invoke('hermes:signOut', connection),
    crons: () => ipcRenderer.invoke('hermes:crons:list'),
    cronAction: (params: { action: 'pause' | 'resume' | 'trigger'; jobId: string; profile?: string }) =>
      ipcRenderer.invoke('hermes:crons:action', params),
    cronUpdate: (params: { jobId: string; updates: Record<string, unknown>; profile?: string }) =>
      ipcRenderer.invoke('hermes:crons:update', params),
    cronDelete: (params: { jobId: string; profile?: string }) =>
      ipcRenderer.invoke('hermes:crons:delete', params),
    kanbanBoard: (params?: { board?: string }) =>
      ipcRenderer.invoke('hermes:kanban:board', params ?? {}),
    kanbanGetTask: (params: { taskId: string }) =>
      ipcRenderer.invoke('hermes:kanban:getTask', params),
    kanbanCreateTask: (task: Record<string, unknown>) =>
      ipcRenderer.invoke('hermes:kanban:createTask', task),
    kanbanUpdateTask: (params: { taskId: string; patch: Record<string, unknown> }) =>
      ipcRenderer.invoke('hermes:kanban:updateTask', params),
    kanbanDeleteTask: (params: { taskId: string }) =>
      ipcRenderer.invoke('hermes:kanban:deleteTask', params),
    kanbanAddComment: (params: { taskId: string; body: string }) =>
      ipcRenderer.invoke('hermes:kanban:addComment', params),
    testWebhook: (params: { agentName?: string; agentId?: string; projectPath?: string }) =>
      ipcRenderer.invoke('hermes:testWebhook', params),
    /** The gateways Tars takes work from: each its own route and secret, and the projects it may reach. */
    gateways: {
      list: () => ipcRenderer.invoke('hermes:gateways:list'),
      add: (params: { label: string }) => ipcRenderer.invoke('hermes:gateways:add', params),
      remove: (params: { id: string }) => ipcRenderer.invoke('hermes:gateways:remove', params),
      /** Copies the gateway's secret to the clipboard: the page never holds it (the Audit's L3 on #469). */
      copySecret: (params: { id: string }) => ipcRenderer.invoke('hermes:gateways:copySecret', params),
      rotate: (params: { id: string }) => ipcRenderer.invoke('hermes:gateways:rotate', params),
      setProjects: (params: { id: string; projects: string[] }) => ipcRenderer.invoke('hermes:gateways:setProjects', params),
    },
    testGateway: (url: string) =>
      ipcRenderer.invoke('hermes:testGateway', url),
    mcpServers: () =>
      ipcRenderer.invoke('hermes:mcp:servers'),
    memoryProviders: () =>
      ipcRenderer.invoke('hermes:memory:providers'),
    setMemoryProvider: (provider: string) =>
      ipcRenderer.invoke('hermes:memory:setProvider', { provider }),
  },

  // Overseer chat (Hermes watches every project's agents)
  overseer: {
    send: (message: string, attachments?: { name: string; path: string; isImage: boolean }[]) =>
      ipcRenderer.invoke('overseer:send', message, attachments),
    attachFiles: () =>
      ipcRenderer.invoke('overseer:attachFiles'),
    attachData: (files: Array<{ name: string; mimeType: string; data: Uint8Array }>) =>
      ipcRenderer.invoke('overseer:attachData', files),
    effort: () =>
      ipcRenderer.invoke('overseer:effort'),
    setEffort: (effort: string) =>
      ipcRenderer.invoke('overseer:setEffort', effort),
    history: () =>
      ipcRenderer.invoke('overseer:history'),
    clearHistory: () =>
      ipcRenderer.invoke('overseer:clearHistory'),
    fleet: () =>
      ipcRenderer.invoke('overseer:fleet'),
    confirmAction: (params: { action: Record<string, unknown>; approve: boolean }) =>
      ipcRenderer.invoke('overseer:confirmAction', params),
    pause: () =>
      ipcRenderer.invoke('overseer:pause'),
    resume: () =>
      ipcRenderer.invoke('overseer:resume'),
    watchStatus: () =>
      ipcRenderer.invoke('overseer:watchStatus'),
    settings: () =>
      ipcRenderer.invoke('overseer:settings'),
    setSettings: (patch: { watchIntervalMs?: number; model?: string; provider?: string }) =>
      ipcRenderer.invoke('overseer:setSettings', patch),
    modelOptions: () =>
      ipcRenderer.invoke('overseer:modelOptions'),
    autoActions: () =>
      ipcRenderer.invoke('overseer:autoActions'),
    onBriefing: (callback: (message: Record<string, unknown>) => void) => {
      const listener = (_: unknown, message: Record<string, unknown>) => callback(message);
      ipcRenderer.on('overseer:briefing', listener);
      return () => ipcRenderer.removeListener('overseer:briefing', listener);
    },
  },

  // Team templates (sets of agents deployed onto a project in one click)
  teamTemplate: {
    list: () =>
      ipcRenderer.invoke('teamTemplate:list'),
    create: (input: Record<string, unknown>) =>
      ipcRenderer.invoke('teamTemplate:create', input),
    delete: (id: string) =>
      ipcRenderer.invoke('teamTemplate:delete', id),
  },

  // What a project is offered so that the owner's workflow runs there (handlers/project-setup-handlers.ts): its CI
  // workflow and its CLAUDE.md, written only on the owner's yes, and one permission level for its whole team.
  projectSetup: {
    offer: (projectPath: string) => ipcRenderer.invoke('project:setupOffer', projectPath),
    writeCi: (projectPath: string) => ipcRenderer.invoke('project:writeCi', projectPath),
    writeClaudeMd: (projectPath: string) => ipcRenderer.invoke('project:writeClaudeMd', projectPath),
    setTeamPermissionMode: (projectPath: string, permissionMode: string) =>
      ipcRenderer.invoke('project:setTeamPermissionMode', { projectPath, permissionMode }),
  },

  // A team deployed whole or not at all, its orchestrator started last (2.0.7, handlers/first-run-handlers.ts)
  teams: {
    deploy: (params: Record<string, unknown>) =>
      ipcRenderer.invoke('teams:deploy', params),
  },

  // The heavy-run slot for the whole machine (services/heavy-slot.ts): who holds it, who waits and why, and the
  // alerts during a run (the disk filling, the swap growing fast).
  heavySlot: {
    status: () => ipcRenderer.invoke('heavySlot:status'),
    // The owner gives a lease (or an ask) back; its holder and its orchestrator are told.
    giveBack: (ticketId: string) => ipcRenderer.invoke('heavySlot:giveBack', ticketId),
    onChanged: (callback: (status: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: unknown) => callback(status);
      ipcRenderer.on('heavySlot:changed', listener);
      return () => ipcRenderer.removeListener('heavySlot:changed', listener);
    },
    onAlert: (callback: (alert: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, alert: unknown) => callback(alert);
      ipcRenderer.on('heavySlot:alert', listener);
      return () => ipcRenderer.removeListener('heavySlot:alert', listener);
    },
  },

  // Vault
  vault: {
    // Each project's folder, every folder of it (services/vault-project-files.ts): by key, place and name, never a path.
    // A place is a list of folder names; `sub` (reports or tools) is the form of 2.0.4.
    projectFolders: () =>
      ipcRenderer.invoke('vault:project-folders'),
    projectFiles: (params: { key: string; sub: 'reports' | 'tools' }) =>
      ipcRenderer.invoke('vault:project-files', params),
    projectPlace: (params: { key: string; place: string[]; offset?: number; limit?: number }) =>
      ipcRenderer.invoke('vault:project-place', params),
    readProjectFile: (params: ({ key: string; sub: 'reports' | 'tools' } | { key: string; place: string[] }) & { name: string }) =>
      ipcRenderer.invoke('vault:project-file:read', params),
    writeProjectFile: (params: ({ key: string; sub: 'reports' | 'tools' } | { key: string; place: string[] }) & { name: string; text: string; mtimeSeen: number | null }) =>
      ipcRenderer.invoke('vault:project-file:write', params),
    showProjectFile: (params: ({ key: string; sub: 'reports' | 'tools' } | { key: string; place: string[] }) & { name?: string }) =>
      ipcRenderer.invoke('vault:project-file:show', params),
    onProjectFilesChanged: (callback: (event: { key: string; place: string[]; sub?: 'reports' | 'tools' }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, data: { key: string; place: string[]; sub?: 'reports' | 'tools' }) => callback(data);
      ipcRenderer.on('vault:project-files:changed', listener);
      return () => ipcRenderer.removeListener('vault:project-files:changed', listener);
    },
    listDocuments: (params?: { folder_id?: string; tags?: string[] }) =>
      ipcRenderer.invoke('vault:listDocuments', params),
    getDocument: (id: string) =>
      ipcRenderer.invoke('vault:getDocument', id),
    createDocument: (params: {
      title: string;
      content: string;
      folder_id?: string;
      author: string;
      agent_id?: string;
      tags?: string[];
    }) =>
      ipcRenderer.invoke('vault:createDocument', params),
    updateDocument: (params: {
      id: string;
      title?: string;
      content?: string;
      tags?: string[];
      folder_id?: string | null;
    }) =>
      ipcRenderer.invoke('vault:updateDocument', params),
    deleteDocument: (id: string) =>
      ipcRenderer.invoke('vault:deleteDocument', id),
    search: (params: { query: string; limit?: number }) =>
      ipcRenderer.invoke('vault:search', params),
    listFolders: () =>
      ipcRenderer.invoke('vault:listFolders'),
    createFolder: (params: { name: string; parent_id?: string }) =>
      ipcRenderer.invoke('vault:createFolder', params),
    deleteFolder: (params: { id: string; recursive?: boolean }) =>
      ipcRenderer.invoke('vault:deleteFolder', params),
    attachFile: (params: { document_id: string; file_path: string }) =>
      ipcRenderer.invoke('vault:attachFile', params),
    // Event listeners
    onDocumentCreated: (callback: (doc: unknown) => void) => {
      const listener = (_: unknown, doc: unknown) => callback(doc);
      ipcRenderer.on('vault:document-created', listener);
      return () => ipcRenderer.removeListener('vault:document-created', listener);
    },
    onDocumentUpdated: (callback: (doc: unknown) => void) => {
      const listener = (_: unknown, doc: unknown) => callback(doc);
      ipcRenderer.on('vault:document-updated', listener);
      return () => ipcRenderer.removeListener('vault:document-updated', listener);
    },
    onDocumentDeleted: (callback: (event: { id: string }) => void) => {
      const listener = (_: unknown, event: { id: string }) => callback(event);
      ipcRenderer.on('vault:document-deleted', listener);
      return () => ipcRenderer.removeListener('vault:document-deleted', listener);
    },
  },

  // Custom MCP server config
  mcp: {
    list: (params: { provider: string }) =>
      ipcRenderer.invoke('mcp:list', params),
    update: (params: { provider: string; name: string; command: string; args: string[]; env: Record<string, string> }) =>
      ipcRenderer.invoke('mcp:update', params),
    delete: (params: { provider: string; name: string }) =>
      ipcRenderer.invoke('mcp:delete', params),
  },

  // CLI Paths management
  provider: {
    orchestratorSupport: () =>
      ipcRenderer.invoke('provider:orchestratorSupport') as Promise<Record<string, boolean>>,
  },

  cliPaths: {
    /** The last detection; `refresh: true` looks again (the Detect button). */
    detect: (options?: { refresh?: boolean }) =>
      ipcRenderer.invoke('cliPaths:detect', options),
    get: () =>
      ipcRenderer.invoke('cliPaths:get'),
    save: (paths: { amp: string; claude: string; codex: string; gemini: string; grok: string; qwencode: string; opencode: string; pi: string; gws: string; gcloud: string; gh: string; node: string; minimax: string; additionalPaths: string[] }) =>
      ipcRenderer.invoke('cliPaths:save', paths),
  },

  // Updates
  updates: {
    check: () => ipcRenderer.invoke('app:checkForUpdates'),
    download: () => ipcRenderer.invoke('app:downloadUpdate'),
    quitAndInstall: () => ipcRenderer.invoke('app:quitAndInstall'),
    openExternal: (url: string) => ipcRenderer.invoke('app:openExternal', url),
    onUpdateAvailable: (callback: (info: { currentVersion: string; latestVersion: string; releaseNotes: string; hasUpdate: boolean }) => void) => {
      const listener = (_: unknown, info: Parameters<typeof callback>[0]) => callback(info);
      ipcRenderer.on('app:update-available', listener);
      return () => ipcRenderer.removeListener('app:update-available', listener);
    },
    onUpdateNotAvailable: (callback: (info: { currentVersion: string; latestVersion: string }) => void) => {
      const listener = (_: unknown, info: Parameters<typeof callback>[0]) => callback(info);
      ipcRenderer.on('app:update-not-available', listener);
      return () => ipcRenderer.removeListener('app:update-not-available', listener);
    },
    onDownloadProgress: (callback: (progress: { percent: number; bytesPerSecond: number; transferred: number; total: number }) => void) => {
      const listener = (_: unknown, progress: Parameters<typeof callback>[0]) => callback(progress);
      ipcRenderer.on('app:update-progress', listener);
      return () => ipcRenderer.removeListener('app:update-progress', listener);
    },
    onUpdateDownloaded: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('app:update-downloaded', listener);
      return () => ipcRenderer.removeListener('app:update-downloaded', listener);
    },
    onUpdateError: (callback: (error: string) => void) => {
      const listener = (_: unknown, error: string) => callback(error);
      ipcRenderer.on('app:update-error', listener);
      return () => ipcRenderer.removeListener('app:update-error', listener);
    },
  },

  // Native Claude memory (reads ~/.claude/projects/*/memory/)
  memory: {
    listProjects: (extraProjectPaths?: string[]) =>
      ipcRenderer.invoke('memory:list-projects', extraProjectPaths),
    readFile: (filePath: string) =>
      ipcRenderer.invoke('memory:read-file', filePath),
    writeFile: (filePath: string, content: string) =>
      ipcRenderer.invoke('memory:write-file', filePath, content),
    createFile: (memoryDir: string, fileName: string, content?: string) =>
      ipcRenderer.invoke('memory:create-file', memoryDir, fileName, content ?? ''),
    deleteFile: (filePath: string) =>
      ipcRenderer.invoke('memory:delete-file', filePath),
  },

  // Obsidian vault (read-only browsing, multi-vault)
  obsidian: {
    scan: () => ipcRenderer.invoke('obsidian:scan'),
    readFile: (filePath: string, vaultPath: string) => ipcRenderer.invoke('obsidian:readFile', filePath, vaultPath),
    writeFile: (filePath: string, content: string, vaultPath: string) => ipcRenderer.invoke('obsidian:writeFile', filePath, content, vaultPath),
    getVaultInfo: () => ipcRenderer.invoke('obsidian:getVaultInfo'),
    detectVault: (projectPath: string) => ipcRenderer.invoke('obsidian:detectVault', projectPath),
    addVault: (vaultPath: string) => ipcRenderer.invoke('obsidian:addVault', vaultPath),
    removeVault: (vaultPath: string) => ipcRenderer.invoke('obsidian:removeVault', vaultPath),
  },

  // What each agent and each project costs (services/fleet-resources-runtime.ts): one read, a measure of the disk on
  // demand, and the same read on each change.
  resources: {
    read: () => ipcRenderer.invoke('resources:read'),
    measureDisk: () => ipcRenderer.invoke('resources:measureDisk'),
    onChanged: (callback: (state: unknown) => void) => {
      const listener = (_: unknown, state: unknown) => callback(state);
      ipcRenderer.on('resources:changed', listener);
      return () => ipcRenderer.removeListener('resources:changed', listener);
    },
  },

  // The disk, and the folders no agent owns (Settings · System). The removal
  // asks nothing itself: the window confirms before it calls.
  system: {
    disk: () => ipcRenderer.invoke('system:disk'),
    orphanFolders: () => ipcRenderer.invoke('system:orphanFolders'),
    removeOrphanFolders: (paths: string[]) => ipcRenderer.invoke('system:removeOrphanFolders', paths),
    onOrphanRemovalProgress: (callback: (progress: { done: number; total: number; freedBytes: number; current: string }) => void) => {
      const listener = (_: unknown, progress: { done: number; total: number; freedBytes: number; current: string }) => callback(progress);
      ipcRenderer.on('system:orphanFolders:progress', listener);
      return () => ipcRenderer.removeListener('system:orphanFolders:progress', listener);
    },
    // How many chats may work at once: one per 5 GB of RAM, from 1 to 8.
    chatLimit: () => ipcRenderer.invoke('system:chatLimit'),
  },

  // The disk janitor (services/disk-janitor.ts): its state (the last scan with its items and outcomes, the deletions
  // under way, the never list, the log of what was freed, the scans agents asked for), a scan, the owner's approval,
  // and the state on each change.
  diskJanitor: {
    state: () => ipcRenderer.invoke('diskJanitor:state'),
    scan: () => ipcRenderer.invoke('diskJanitor:scan'),
    approve: (ids: string[]) => ipcRenderer.invoke('diskJanitor:approve', ids),
    onChanged: (callback: (state: unknown) => void) => {
      const listener = (_: unknown, state: unknown) => callback(state);
      ipcRenderer.on('diskJanitor:changed', listener);
      return () => ipcRenderer.removeListener('diskJanitor:changed', listener);
    },
  },

  // The chats of each project (handlers/chat-handlers.ts): their records,
  // kept in ~/.tars/chats.json. `send` refuses until the chats have
  // orchestrators of their own.
  chat: {
    list: () => ipcRenderer.invoke('chat:list'),
    create: (params: { projectPath: string; title?: string }) => ipcRenderer.invoke('chat:create', params),
    rename: (params: { chatId: string; title: string }) => ipcRenderer.invoke('chat:rename', params),
    pin: (params: { chatId: string; pinned: boolean }) => ipcRenderer.invoke('chat:pin', params),
    snooze: (params: { chatId: string; until: string | null }) => ipcRenderer.invoke('chat:snooze', params),
    settle: (params: { chatId: string; settled: boolean }) => ipcRenderer.invoke('chat:settle', params),
    delete: (params: { chatId: string }) => ipcRenderer.invoke('chat:delete', params),
    setInbox: (params: { chatId: string }) => ipcRenderer.invoke('chat:setInbox', params),
    send: (params: { chatId: string; text: string; clientRequestId: string; mode?: string }) => ipcRenderer.invoke('chat:send', params),
    // A chat's conversation from its runner's transcripts, and the seq it is
    // a snapshot at; then every change after it (services/chat-history.ts).
    history: (params: { chatId: string; before?: number; limit?: number }) => ipcRenderer.invoke('chat:history', params),
    onEvent: (callback: (event: unknown) => void) => {
      const listener = (_: unknown, event: unknown) => callback(event);
      ipcRenderer.on('chat:events', listener);
      return () => ipcRenderer.removeListener('chat:events', listener);
    },
  },

  // Tray menu events
  tray: {
    onFocusAgent: (callback: (agentId: string) => void) => {
      const listener = (_: unknown, agentId: string) => callback(agentId);
      ipcRenderer.on('tray:focus-agent', listener);
      return () => ipcRenderer.removeListener('tray:focus-agent', listener);
    },
    showMainWindow: () => ipcRenderer.invoke('tray:showMainWindow'),
    quit: () => ipcRenderer.invoke('tray:quit'),
  },

  // The agent bus: rooms, threads, messages and deliveries. The channels and
  // their types are written here and mirrored in src/types/electron.d.ts, in
  // the same commit, because the renderer consumes them and never invents one.
  bus: {
    listRooms: () =>
      ipcRenderer.invoke('bus:listRooms'),
    getRoom: (roomId: string, params?: { limit?: number; before?: string }) =>
      ipcRenderer.invoke('bus:getRoom', roomId, params),
    postMessage: (params: { roomId: string; text: string; mentions?: string[]; attachments?: string[] }) =>
      ipcRenderer.invoke('bus:postMessage', params),
    stopThread: (threadId: string) =>
      ipcRenderer.invoke('bus:stopThread', threadId),
    setMembers: (roomId: string, memberIds: string[]) =>
      ipcRenderer.invoke('bus:setMembers', roomId, memberIds),
    releaseNotSent: (agentId: string) =>
      ipcRenderer.invoke('bus:releaseNotSent', agentId),
    stageFiles: (params: { roomId: string; files: Array<{ name: string; mimeType: string; data: Uint8Array }> }) =>
      ipcRenderer.invoke('bus:stageFiles', params),
    sendNow: (params: { roomId: string; agentId: string; text: string; attachments?: string[] }) =>
      ipcRenderer.invoke('bus:sendNow', params),

    // Pushed from the main process, so the Chat page never polls.
    onMessage: (callback: (message: unknown) => void) => {
      const listener = (_: unknown, message: unknown) => callback(message);
      ipcRenderer.on('bus:message', listener);
      return () => ipcRenderer.removeListener('bus:message', listener);
    },
    onDelivery: (callback: (delivery: unknown) => void) => {
      const listener = (_: unknown, delivery: unknown) => callback(delivery);
      ipcRenderer.on('bus:delivery', listener);
      return () => ipcRenderer.removeListener('bus:delivery', listener);
    },
    onThread: (callback: (thread: unknown) => void) => {
      const listener = (_: unknown, thread: unknown) => callback(thread);
      ipcRenderer.on('bus:thread', listener);
      return () => ipcRenderer.removeListener('bus:thread', listener);
    },
  },

  // The Windows desktop shell: the shells Settings > Terminal offers, and the
  // title bar's colours when the theme changes.
  desktopShell: {
    detectShells: () => ipcRenderer.invoke('desktop:detectShells'),
    setTitleBarOverlay: (colours: { color: string; symbolColor: string }) =>
      ipcRenderer.invoke('desktop:setTitleBarOverlay', colours),
  },

  // "Send a diagnostic": the last 24 hours of health samples, once (handlers/diagnostic-handlers.ts).
  diagnostic: {
    send: () => ipcRenderer.invoke('diagnostic:send'),
  },

  // The last error report's answer (2.0.4): for Settings' line beside the switch.
  errorReports: {
    last: () => ipcRenderer.invoke('errorReports:last'),
  },

  // Whether Tars keeps the computer awake now, and per which setting (2.0.5, services/keep-awake.ts).
  keepAwake: {
    state: () => ipcRenderer.invoke('keepAwake:state'),
  },


  // Inference endpoints (services/inference-endpoints.ts): OpenAI-compatible endpoints an open harness runs on through
  // Tars's endpoint proxy. A key goes in and never comes back (keySet only). Approval is here and nowhere else.
  endpoints: {
    list: () => ipcRenderer.invoke('endpoints:list'),
    save: (e: { id?: string; name: string; baseUrl: string; holdMaxSeconds?: number; allowPlainHttp?: boolean; extraHeaders?: Record<string, string>; contextWindow?: number | null; maxOutputTokens?: number | null; shown?: { baseUrl: string; extraHeaders: Record<string, string> } }) => ipcRenderer.invoke('endpoints:save', e),
    approve: (id: string, seen: { baseUrl: string; extraHeaders: Record<string, string> }) => ipcRenderer.invoke('endpoints:approve', id, seen),
    setKey: (id: string, key: string | null) => ipcRenderer.invoke('endpoints:setKey', id, key),
    remove: (id: string) => ipcRenderer.invoke('endpoints:remove', id),
    refreshModels: (id: string) => ipcRenderer.invoke('endpoints:refreshModels', id),
    check: (id: string) => ipcRenderer.invoke('endpoints:check', id),
    harnesses: () => ipcRenderer.invoke('endpoints:harnesses'),
    waits: () => ipcRenderer.invoke('endpoints:waits'),
    onChanged: (callback: (payload: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('endpoints:changed', listener);
      return () => ipcRenderer.removeListener('endpoints:changed', listener);
    },
    onWaiting: (callback: (payload: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
      ipcRenderer.on('endpoints:waiting', listener);
      return () => ipcRenderer.removeListener('endpoints:waiting', listener);
    },
  },

  // The load window (trace feature C3, services/load-window.ts): its state (the proposal, the window running, the last
  // one), the owner's approval, Not now and the Stop switch, and the Projects view with its grants. Approve, grant, Not now and
  // stop are taken from this window alone: no API route, tool or message reaches them.
  load: {
    state: () => ipcRenderer.invoke('load:state'),
    approve: (input: { pool: string; sha256: string; proposalId: string; window: Record<string, unknown> }) => ipcRenderer.invoke('load:approve', input),
    notNow: (input: { pool: string; sha256: string }) => ipcRenderer.invoke('load:notNow', input),
    stop: (runId: string) => ipcRenderer.invoke('load:stop', runId),
    projects: () => ipcRenderer.invoke('load:projects'),
    grant: (input: { path: string; enabled: boolean; allowedByName: boolean; endpointId: string | null; model: string | null; harnesses: string[] } | { path: string; remove: true }) => ipcRenderer.invoke('load:grant', input),
    onChanged: (callback: (state: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
      ipcRenderer.on('load:changed', listener);
      return () => ipcRenderer.removeListener('load:changed', listener);
    },
  },

  // Native traces (services/trace-store.ts): the back-office page's reads, its export and delete, the opt-ins, the
  // pairs that may be traced, and the external reader's token (shown once when rotated).
  traces: {
    settings: () => ipcRenderer.invoke('traces:settings'),
    setSettings: (s: { projects?: string[]; capBytes?: number; retentionDays?: number; excludeClosedModels?: boolean; uploadUrl?: string; uploadAllowPlainHttp?: boolean }) => ipcRenderer.invoke('traces:setSettings', s),
    pairs: () => ipcRenderer.invoke('traces:pairs'),
    addPair: (pair: { harness: string; models: string; note?: string }) => ipcRenderer.invoke('traces:addPair', pair),
    removePair: (pair: { harness: string; models: string }) => ipcRenderer.invoke('traces:removePair', pair),
    importPairs: () => ipcRenderer.invoke('traces:importPairs'),
    // The one share switch (the owner's decision of 01/12): on, and off. Training follows it.
    giveUploadConsent: () => ipcRenderer.invoke('traces:giveUploadConsent'),
    stopSharing: () => ipcRenderer.invoke('traces:stopSharing'),
    uploadState: () => ipcRenderer.invoke('traces:uploadState'),
    deleteEverywhere: () => ipcRenderer.invoke('traces:deleteEverywhere'),
    abandonDeletion: () => ipcRenderer.invoke('traces:abandonDeletion'),
    ackDeletionCleared: () => ipcRenderer.invoke('traces:ackDeletionCleared'),
    offer: (q: { provider: string; model?: string; endpointId?: string; projectPath?: string }) => ipcRenderer.invoke('traces:offer', q),
    stats: () => ipcRenderer.invoke('traces:stats'),
    list: (filter: Record<string, unknown>) => ipcRenderer.invoke('traces:list', filter),
    session: (traceId: string) => ipcRenderer.invoke('traces:session', traceId),
    requestMessages: (requestId: string) => ipcRenderer.invoke('traces:requestMessages', requestId),
    exportTo: (filter: Record<string, unknown>) => ipcRenderer.invoke('traces:exportTo', filter),
    remove: (sel: { traceIds: string[] } | { filter: Record<string, unknown> }) => ipcRenderer.invoke('traces:remove', sel),
    readerToken: () => ipcRenderer.invoke('traces:readerToken'),
    rotateReaderToken: () => ipcRenderer.invoke('traces:rotateReaderToken'),
    revokeReaderToken: () => ipcRenderer.invoke('traces:revokeReaderToken'),
    onChanged: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('traces:changed', listener);
      return () => ipcRenderer.removeListener('traces:changed', listener);
    },
  },

  // The local API's state, the process holding its port, and Retry (handlers/api-state-handlers.ts). Not `api`:
  // no-shared-token-in-renderer.test.ts keeps that name out, since api.getToken() handed pages the shared token.
  localApi: {
    state: () => ipcRenderer.invoke('localApi:state'),
    retry: () => ipcRenderer.invoke('localApi:retry'),
    onStateChanged: (callback: (state: unknown) => void) => {
      const listener = (_: unknown, state: unknown) => callback(state);
      ipcRenderer.on('localApi:state-changed', listener);
      return () => ipcRenderer.removeListener('localApi:state-changed', listener);
    },
  },

  // Platform info
  platform: process.platform,
});
