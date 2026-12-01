import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A load window's agent (load: true) starts for its window's tasks alone, through the engine's own start (the Audit's
 * M2 on #691 at 21bccb635, and its Info on the bots). Every other start builds its command without the load rule: the
 * project's memory and Tars's guide in its prompt, its CLI's memories and Tars's servers on, the caller's model. The
 * engine starts its sessions through the window's launcher (core/agent-launch.ts launchAgent, then the handler's
 * launchInTerminal), which opens the terminal through initAgentPty; the Slack and Discord bots and the Hermes relay open
 * an agent's terminal through initAgentPty too, then type a command of their own.
 *
 * How it fails, written before the code:
 *  S1. A load agent is started by the window's launcher for anyone but the engine: a start from the window, a restart,
 *      a wake, the recovery after a restart (each calls launchAgent without the engine's pass). It must be refused,
 *      nothing spawned.
 *  S2. initAgentPty opens a load agent's terminal for a caller without the engine's pass (a bot, the Hermes relay), or
 *      hands that caller the terminal the engine is opening for it at that moment (the in-flight open is shared).
 *  S3. The engine's own start no longer works: its terminal not opened, or its command not the load session's.
 *  S4. Something but the engine passes the engine's pass to launchAgent.
 *
 * The handlers here are the real ones (registered with registerIpcHandlers), as are initAgentPty, spawnAgentPty and the
 * launcher; only node-pty is replaced, by a terminal that records what is typed into it.
 */

const { tmpHome } = vi.hoisted(() => ({
  tmpHome: process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:os').tmpdir(), `tars-load-starts-${process.pid}-${Date.now()}`),
}));

type FakePty = {
  pid: number; process: string;
  write: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>;
  onData: ReturnType<typeof vi.fn>; onExit: ReturnType<typeof vi.fn>;
};
const spawned = vi.hoisted(() => [] as FakePty[]);

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => tmpHome, default: { ...actual, homedir: () => tmpHome } };
});
vi.mock('node-pty', () => ({
  spawn: vi.fn((file: string): FakePty => {
    const terminal: FakePty = { pid: 6262 + spawned.length, process: file, write: vi.fn(), kill: vi.fn(), resize: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
    spawned.push(terminal);
    return terminal;
  }),
}));
vi.mock('electron-updater', () => ({
  autoUpdater: { autoDownload: false, autoInstallOnAppQuit: true, on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() },
}));
vi.mock('electron', () => ({
  app: { getPath: () => tmpHome, getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '2.0.4', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: unknown) => { handlers.set(channel, handler as Handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../../../electron/utils/broadcast', () => ({ broadcastToAllWindows: vi.fn() }));

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { agents, initAgentPty } from '../../../electron/core/agent-manager';
import { ptyProcesses, resetTerminalInput } from '../../../electron/core/pty-manager';
import { resetResumeTracking } from '../../../electron/utils/resume-session';
import { resetAgentRestarts } from '../../../electron/core/agent-restart';
import { launchAgent, resetLaunches } from '../../../electron/core/agent-launch';
import { resetAgentWatch } from '../../../electron/services/agent-watch';
import type { AgentStatus, AppSettings } from '../../../electron/types';

// The launch these hold is darwin and linux's: a line typed into the shell.
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  if (process.platform === 'win32') Object.defineProperty(process, 'platform', { ...hostPlatform, value: 'linux' });
});
afterAll(() => { Object.defineProperty(process, 'platform', hostPlatform); });

const project = path.join(tmpHome, 'project');
const ROOT = path.resolve(__dirname, '../../..');

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = {
    agents,
    ptyProcesses,
    saveAgents: vi.fn(),
    getAppSettings: () => ({} as AppSettings),
    // As main.ts wires it for the window's launcher: the pass, when the launcher has one, goes through.
    initAgentPty: (agent: AgentStatus, pass?: { loadRun?: boolean }) => initAgentPty(agent, null, vi.fn(), vi.fn(), pass),
  };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}

function loadAgent(): AgentStatus {
  const agent = {
    id: 'load1', name: 'Load 1', status: 'idle', provider: 'codex', model: 'open-coder-1', projectPath: project,
    skills: [], output: [], lastActivity: new Date().toISOString(), permissionMode: 'bypass', role: 'worker', load: true, traces: true,
  } as AgentStatus;
  agents.set(agent.id, agent);
  return agent;
}

/** A launch, with the clock run past the half second a fresh terminal is given. */
async function settled<T>(launch: Promise<T>, ms = 600): Promise<T> {
  const outcome = launch.then(value => ({ value }), (error: unknown) => ({ error }));
  await vi.advanceTimersByTimeAsync(ms);
  const done = await outcome;
  if ('error' in done) throw done.error;
  return done.value;
}

const typedInto = (terminal: FakePty) => terminal.write.mock.calls.map(call => String(call[0])).join('').replace(/\x1b\[20[01]~/g, '');
const commandOf = (typed: string) => {
  const script = /\. '([^']+\.sh)'/.exec(typed)?.[1];
  return script && fs.existsSync(script) ? fs.readFileSync(script, 'utf8') : typed;
};

beforeEach(() => {
  vi.useFakeTimers();
  fs.rmSync(tmpHome, { recursive: true, force: true });
  fs.mkdirSync(project, { recursive: true });
  handlers.clear();
  spawned.length = 0;
  agents.clear();
  ptyProcesses.clear();
  resetResumeTracking();
  resetAgentRestarts();
  resetAgentWatch();
  resetLaunches();
  registerIpcHandlers(deps());
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  for (const terminal of spawned) resetTerminalInput(terminal as never);
  resetAgentRestarts();
  vi.useRealTimers();
});

describe('a load window\'s agent starts for its window alone', () => {
  it('S1. the window\'s start, and any launchAgent without the engine\'s pass (a restart, a wake, the recovery): refused, nothing spawned', async () => {
    loadAgent();
    const fromWindow = await settled(handlers.get('agent:start')!({}, { id: 'load1', prompt: 'Fix it.', options: { model: 'gpt-5' } }) as Promise<{ success: boolean; error?: string }>);
    expect(fromWindow).toMatchObject({ success: false, error: expect.stringContaining('load window') });
    const asRestart = await settled(launchAgent('load1', '', { resumeSessionId: 'some-conversation' }));
    expect(asRestart).toMatchObject({ success: false, error: expect.stringContaining('load window') });
    expect(spawned).toEqual([]);
    expect(agents.get('load1')!.ptyId).toBeUndefined();
  });

  it('S2. initAgentPty as a bot or the Hermes relay calls it: refused, even while the engine opens its terminal', async () => {
    const agent = loadAgent();
    await expect(initAgentPty(agent, null, vi.fn(), vi.fn())).rejects.toThrow(/load window/);
    expect(spawned).toEqual([]);
    // The engine's open, under way: a bot's call at that moment is not handed its terminal.
    const engineOpen = initAgentPty(agent, null, vi.fn(), vi.fn(), { loadRun: true });
    await expect(initAgentPty(agent, null, vi.fn(), vi.fn())).rejects.toThrow(/load window/);
    await settled(engineOpen);
    expect(spawned).toHaveLength(1);
    // Another agent opens as before.
    const worker = { ...agent, id: 'w1', name: 'Coder', load: undefined } as AgentStatus;
    agents.set('w1', worker);
    await settled(initAgentPty(worker, null, vi.fn(), vi.fn()));
    expect(spawned).toHaveLength(2);
  });

  it('S3. the engine\'s own start opens its terminal and types the load session\'s command', async () => {
    loadAgent();
    const r = await settled(launchAgent('load1', 'Fix the build.', { resumeSessionId: null, loadRun: true }));
    expect(r).toMatchObject({ success: true });
    expect(spawned).toHaveLength(1);
    const command = commandOf(typedInto(spawned[0]));
    // codex's own memories off: the load rule's command (services/load-session.ts, codex-provider.ts).
    expect(command).toContain('features.memories=false');
    expect(command).not.toContain('How Tars works');
  });

  it('S4. only the engine gives launchAgent its pass', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'dist' || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && /launchAgent\([^)]*loadRun/s.test(fs.readFileSync(p, 'utf8'))) files.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, 'electron'));
    expect(files).toEqual([path.join('electron', 'handlers', 'load-handlers.ts')]);
  });
});
