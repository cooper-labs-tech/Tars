import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Settings, integrations and config: what each handler answers when its operation fails. Each channel's operation is
 * made to throw the machine's error it can meet (a file the system refuses, a host that cannot be found, a server that
 * refuses, a command that failed with its arguments, a program not installed, a path under a file), and the answer is
 * read as the window, the API and Telegram would show it.
 *
 * How it fails, written before the code:
 * 1. The answer holds the error's own text: the home folder's path (so the account's name), an errno, a host, an
 *    address and its port, a command line and its arguments, the start of a file that is not JSON, "Error:",
 *    "fetch failed", or a service's own code for its refusal.
 * 2. The answer loses the cause Tars can name: a host not found, a server that refuses, a file the system refuses, a
 *    program not installed must each say so in words, with their code.
 * 3. Tars's own words are lost or carry a path: an mcp.json or a settings.json that is not JSON must still say so,
 *    naming the file without the home it sits in; Slack refusing the tokens or the channel must still say so; Settings
 *    > MCP refusing Qwen Code must still say so.
 * 4. A refusal answered before the operation (a missing key, a missing channel) changes.
 * 5. Or, fixed for one, it stays raw for another: every channel of the batch is planted.
 * 6. A config file Tars chose not to write loses its words, for each file and each way: an mcp.json on an add and on a
 *    removal, a CLI's config.toml on a save (codex's, grok's), Claude Code's settings.json on a save; each either not
 *    JSON (not TOML), or rewritten by another program while Tars wrote it. The answer then names the file with the home
 *    it sits in, or not at all; or leaves out what was not done (the server not added, the server still in the file,
 *    nothing written); or gives the wrong cause, or none: not JSON or not TOML is `malformed`, rewritten meanwhile is
 *    `busy`, and neither is Tars's sentence for a failure it cannot name.
 * 7. The orchestrator's status, setup and removal answer the error's own text: the status a path it could not make
 *    (a class's name, Node's code), the setup an mcp.json the system refuses on its fallback, when `claude mcp add`
 *    failed (its path, so the home folder). Or an mcp.json that is not JSON there loses Tars's words to "Error: " before
 *    them, and its code; or a Tars run from its disk image is no longer told so. The removal tries each of its two
 *    steps on its own, so its last catch is reached by nothing it calls: the guard (no-raw-error-answers.test.ts)
 *    reads that answer, and nothing here plants it.
 * 8. A service that answered a request with a failure is shown its own answer: X's, SocialData's and Jira's tests, and
 *    Tasmania starting or stopping a model, listing its models or giving its status, answered "HTTP <status>" and the
 *    start of the body, a third party's text, which can echo a key or name a model's path under the home folder. No
 *    error carries it, so the flow guard does not see it. Each must answer its sentence and the status in words, with
 *    its code.
 * 9. The orchestrator's setup, its server not in the app, answers the path it looked at: under the app's resources,
 *    which hold the account's name in a development run, or for a Tars kept in ~/Applications. No error carries it
 *    either. It must say the server is missing and that reinstalling Tars puts it back, with its code, and log the path.
 * 10. (Batch 8, 2026-12-07.) A CLI's version in Settings (shell:version) is what the CLI wrote on stderr when it wrote
 *    nothing on stdout: its error, a stack, a path under the home. The version is read from stdout alone.
 * 11. (Batch 9, 2026-12-07.) A project added to the list or removed from it (fs:add-custom-project,
 *    fs:remove-custom-project) whose list could not be saved answers the error's own text: Node's message, with the
 *    list's path under the home, and an errno. It must be Tars's sentence and the cause in words, with its code, and
 *    the error must reach the log. Tars's own refusals (a folder that does not exist, one of credentials or of Tars's
 *    own) keep their words.
 */

type Answer = { success?: boolean; configured?: boolean; models?: unknown[]; servers?: unknown[]; output?: string; error?: string; code?: string };
type Handler = (event: unknown, ...args: unknown[]) => Promise<Answer>;

const { handlers, plant } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  plant: {} as { providers?: unknown; sharedJson?: unknown; sharedBusy?: boolean; version?: unknown; versionAnswer?: { stdout: string; stderr: string }; https?: unknown; slack?: unknown; saveApp?: unknown; cli?: unknown; httpsAnswer?: { status: number; body: string }; atomic?: unknown },
}));

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron-updater', () => ({
  autoUpdater: { autoDownload: false, autoInstallOnAppQuit: true, on: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn() },
}));
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, getVersion: () => '1.7.9', getName: () => 'Tars', on: vi.fn(), whenReady: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { getAllWindows: () => [] }),
  Notification: vi.fn(),
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, handler); } },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));

/** The skill folders: claude's holds the skill, the other's sits under a file, so making it fails with its path. */
const skillsHome = () => path.join(os.homedir(), 'skills-claude');
const targetUnderFile = () => path.join(os.homedir(), 'a-file', 'skills');
vi.mock('../../../electron/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../electron/providers')>()),
  getAllProviders: () => { if (plant.providers) throw plant.providers; return []; },
  getProvider: (id: string) => ({ id, getSkillDirectories: () => [id === 'claude' ? skillsHome() : targetUnderFile()] }),
}));
vi.mock('../../../electron/utils/shared-file', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/utils/shared-file')>();
  return {
    ...actual,
    updateSharedJsonSync: (...args: Parameters<typeof actual.updateSharedJsonSync>) => {
      if (plant.sharedJson) throw plant.sharedJson;
      if (plant.sharedBusy) return 'busy';
      return actual.updateSharedJsonSync(...args);
    },
    /** A file another program kept rewriting while Tars wrote it. */
    updateSharedTextSync: (...args: Parameters<typeof actual.updateSharedTextSync>) => {
      if (plant.sharedBusy) return 'busy';
      return actual.updateSharedTextSync(...args);
    },
  };
});
/** A CLI run that fails, as `claude mcp add` can; every other run is the real one. */
vi.mock('../../../electron/providers/cli-exec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/providers/cli-exec')>();
  return { ...actual, execCli: (...args: Parameters<typeof actual.execCli>) => (plant.cli ? Promise.reject(plant.cli) : actual.execCli(...args)) };
});
/** The list of projects added by hand, saved through writeAtomicSync: a write that fails. */
vi.mock('../../../electron/utils/secret-file', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../electron/utils/secret-file')>();
  return { ...actual, writeAtomicSync: (...args: Parameters<typeof actual.writeAtomicSync>) => { if (plant.atomic) throw plant.atomic; return actual.writeAtomicSync(...args); } };
});
vi.mock('../../../electron/core/version-probe', () => ({
  probeVersion: async () => { if (plant.version) throw plant.version; return plant.versionAnswer ?? { stdout: 'v1.0.0', stderr: '' }; },
}));
vi.mock('https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('https')>();
  const { EventEmitter } = await import('node:events');
  /** A service that answers: its status, then its body. */
  const answer = (onAnswer: ((res: unknown) => void) | undefined, { status, body }: { status: number; body: string }) => {
    const res = Object.assign(new EventEmitter(), { statusCode: status });
    onAnswer?.(res);
    res.emit('data', body);
    res.emit('end');
  };
  const request = (_options: unknown, onAnswer?: (res: unknown) => void) => {
    const listeners: Record<string, (err: unknown) => void> = {};
    const req = {
      on: (event: string, fn: (err: unknown) => void) => { listeners[event] = fn; return req; },
      setTimeout: () => req,
      write: () => true,
      destroy: () => req,
      end: () => { setImmediate(() => (plant.httpsAnswer ? answer(onAnswer, plant.httpsAnswer) : listeners.error?.(plant.https))); return req; },
    };
    return req;
  };
  return { ...actual, request, default: { ...actual, request } };
});
vi.mock('@slack/bolt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@slack/bolt')>()),
  App: class {
    client = { auth: { test: async () => { if (plant.slack) throw plant.slack; return { user: 'tars-bot' }; } } };
    async stop() { /* nothing started */ }
  },
}));

import { registerIpcHandlers, type IpcHandlerDependencies } from '../../../electron/handlers/ipc-handlers';
import { registerMcpConfigHandlers } from '../../../electron/handlers/mcp-config-handlers';
import { registerGwsHandlers } from '../../../electron/handlers/gws-handlers';
import { registerCLIPathsHandlers } from '../../../electron/handlers/cli-paths-handlers';
import { setupOrchestratorRemoveHandler, setupOrchestratorSetupHandler, setupOrchestratorStatusHandler } from '../../../electron/services/mcp-orchestrator';
import type { AppSettings } from '../../../electron/types';

const home = () => os.homedir();
const errno = (code: string, message: string, more: Record<string, unknown> = {}) => Object.assign(new Error(message), { code, ...more });
const refusedByTheSystem = () => errno('EACCES', `EACCES: permission denied, open '${home()}/.claude/mcp.json'`, { errno: -13, syscall: 'open', path: `${home()}/.claude/mcp.json` });
const hostNotFound = () => errno('ENOTFOUND', 'getaddrinfo ENOTFOUND planted-host.atlassian.net', { syscall: 'getaddrinfo', hostname: 'planted-host.atlassian.net' });
const fetchFailed = (cause: unknown) => Object.assign(new TypeError('fetch failed'), { cause });
const serverRefused = () => errno('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:31337', { address: '127.0.0.1', port: 31337 });
const commandFailed = () => Object.assign(new Error(`Command failed: claude mcp add tasmania -e TASMANIA_TOKEN=tk-planted-0123 -- node ${home()}/srv.js\nerror: boom`), { code: 1 });
const notInstalled = () => errno('ENOENT', `spawn ${home()}/bin/nocli ENOENT`, { syscall: `spawn ${home()}/bin/nocli`, path: `${home()}/bin/nocli` });
/** A service's body: its words, a key it echoes, a model's path under the home folder. */
const serviceBody = () => `{"error":"invalid key sk-planted-0123","model":"${home()}/models/m.gguf"}`;
const slackRefused = (said: string) => Object.assign(new Error(`An API error occurred: ${said}`), { code: 'slack_webapi_platform_error', data: { ok: false, error: said } });

/** What no answer may hold. */
const leaks = () => [home(), 'EACCES', 'ENOTFOUND', 'ECONNREFUSED', 'ENOENT', 'ENOTDIR', 'getaddrinfo', 'planted-host', '127.0.0.1', '31337', 'tk-planted', 'sk-planted', 'Command failed', 'fetch failed', 'TypeError', 'ERR_INVALID_ARG_TYPE', 'HTTP ', 'invalid key', 'invalid_auth', 'channel_not_found', 'Error:', 'boom'];
function clean(answer: Answer) {
  for (const leak of leaks()) expect(answer.error ?? '', leak).not.toContain(leak);
}

let settings: Partial<AppSettings> = {};
const slackApp = { client: { chat: { postMessage: async () => { throw plant.slack; } } } };

function deps(): IpcHandlerDependencies {
  const fixed: Record<string, unknown> = {
    getAppSettings: () => settings as AppSettings,
    getSlackApp: () => slackApp,
    saveAppSettings: () => { if (plant.saveApp) throw plant.saveApp; },
  };
  return new Proxy(fixed, {
    get(target, key: string) {
      if (key in target) return target[key];
      target[key] = key.endsWith('ptyProcesses') || key === 'agents' ? new Map() : vi.fn();
      return target[key];
    },
  }) as unknown as IpcHandlerDependencies;
}
const call = (channel: string, ...args: unknown[]) => {
  const handler = handlers.get(channel) as Handler | undefined;
  if (!handler) throw new Error(`${channel} is not registered`);
  return handler({}, ...args);
};

beforeAll(() => {
  registerIpcHandlers(deps());
  registerMcpConfigHandlers();
  const small = { getAppSettings: () => settings as AppSettings, setAppSettings: (s: AppSettings) => { settings = s; }, saveAppSettings: () => { if (plant.saveApp) throw plant.saveApp; } };
  registerGwsHandlers(small as never);
  registerCLIPathsHandlers(small as never);
  setupOrchestratorStatusHandler();
  setupOrchestratorSetupHandler();
  setupOrchestratorRemoveHandler();
});
beforeEach(() => {
  for (const key of Object.keys(plant)) delete plant[key as keyof typeof plant];
  settings = {};
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Settings > MCP', () => {
  it('3. an mcp.json that is not JSON says so, naming it without the home folder, and holds nothing of the file', async () => {
    fs.mkdirSync(path.join(home(), '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home(), '.claude', 'mcp.json'), '{"mcpServers": {"x": {"env": {"API_KEY": sk-planted-0123}}}');
    const answer = await call('mcp:update', { provider: 'claude', name: 'docs', command: 'node', args: ['docs.js'], env: {} });
    expect(answer).toEqual({ success: false, error: '.claude/mcp.json is not valid JSON, so Tars left it as it is and did not add docs.', code: 'malformed' });
    clean(answer);
    fs.rmSync(path.join(home(), '.claude', 'mcp.json'), { force: true });
  });

  it('1, 2. a file the system refuses: the sentence and the cause, nothing of the error', async () => {
    plant.sharedJson = refusedByTheSystem();
    const answer = await call('mcp:delete', { provider: 'claude', name: 'docs' });
    expect(answer).toEqual({ success: false, error: 'Tars could not remove the MCP server: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('1, 2. the same on a save', async () => {
    plant.sharedJson = refusedByTheSystem();
    const answer = await call('mcp:update', { provider: 'claude', name: 'docs', command: 'node', args: [], env: {} });
    expect(answer).toEqual({ success: false, error: 'Tars could not save the MCP server: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('3, 6. a removal from an mcp.json that is not JSON says the server is still in it', async () => {
    fs.mkdirSync(path.join(home(), '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home(), '.claude', 'mcp.json'), '{"mcpServers": {"docs": {"env": {"API_KEY": sk-planted-0123}}}');
    const answer = await call('mcp:delete', { provider: 'claude', name: 'docs' });
    expect(answer).toEqual({ success: false, error: '.claude/mcp.json is not valid JSON, so Tars left it as it is, with docs still in it.', code: 'malformed' });
    clean(answer);
    fs.rmSync(path.join(home(), '.claude', 'mcp.json'), { force: true });
  });

  it('3, 6. a codex config.toml that is not TOML says so, naming it without the home folder', async () => {
    fs.mkdirSync(path.join(home(), '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home(), '.codex', 'config.toml'), '[mcp_servers.x]\nenv = { API_KEY = sk-planted-0123 }\n');
    const answer = await call('mcp:update', { provider: 'codex', name: 'docs', command: 'node', args: [], env: {} });
    expect(answer).toEqual({ success: false, error: '.codex/config.toml would not read as TOML with this change, or did not already, so Tars left it as it was.', code: 'malformed' });
    clean(answer);
    fs.rmSync(path.join(home(), '.codex', 'config.toml'), { force: true });
  });

  it('6. a file another program kept rewriting: each of the three files says which, and what was not done', async () => {
    plant.sharedBusy = true;
    const added = await call('mcp:update', { provider: 'claude', name: 'docs', command: 'node', args: [], env: {} });
    expect(added).toEqual({ success: false, error: '.claude/mcp.json kept changing while Tars wrote it, so docs was not added.', code: 'busy' });
    const removed = await call('mcp:delete', { provider: 'claude', name: 'docs' });
    expect(removed).toEqual({ success: false, error: '.claude/mcp.json kept changing while Tars wrote it, so docs is still in it.', code: 'busy' });
    const toml = await call('mcp:update', { provider: 'grok', name: 'docs', command: 'node', args: [], env: {} });
    expect(toml).toEqual({ success: false, error: '.grok/config.toml kept changing while Tars saved it, so nothing was written.', code: 'busy' });
    const claudeSettings = await call('settings:save', { env: {} });
    expect(claudeSettings).toEqual({ success: false, error: 'Claude Code\'s settings.json kept changing while Tars saved it, so nothing was written.', code: 'busy' });
    for (const answer of [added, removed, toml, claudeSettings]) clean(answer);
  });

  it('3. Qwen Code refused in Tars\'s words, with no "Error:" before them', async () => {
    const answer = await call('mcp:list', { provider: 'qwen-code' });
    expect(answer.servers).toEqual([]);
    expect(answer.error).toMatch(/^Settings > MCP does not manage Qwen Code's servers/);
    clean(answer);
  });
});

describe('Settings > X, SocialData, Jira', () => {
  it('1, 2. X: a host that cannot be found', async () => {
    settings = { xApiKey: 'k', xApiSecret: 's', xAccessToken: 't', xAccessTokenSecret: 'ts' };
    plant.https = hostNotFound();
    const answer = await call('xapi:test');
    expect(answer).toEqual({ success: false, error: 'The X API test did not finish: the server could not be reached.', code: 'offline' });
    clean(answer);
  });

  it('1, 2. SocialData: the same', async () => {
    settings = { socialDataApiKey: 'k' };
    plant.https = hostNotFound();
    const answer = await call('socialdata:test');
    expect(answer).toEqual({ success: false, error: 'The SocialData test did not finish: the server could not be reached.', code: 'offline' });
    clean(answer);
  });

  it('1, 2. Jira: fetch failed for its cause, the company\'s host', async () => {
    settings = { jiraDomain: 'planted-host.atlassian.net', jiraEmail: 'a@b.c', jiraApiToken: 'tk-planted-0123' };
    vi.stubGlobal('fetch', async () => { throw fetchFailed(hostNotFound()); });
    const answer = await call('jira:test');
    expect(answer).toEqual({ success: false, error: 'The Jira test did not finish: the server could not be reached.', code: 'offline' });
    clean(answer);
  });

  it('8. X: a key the service refused, without its body', async () => {
    settings = { xApiKey: 'k', xApiSecret: 's', xAccessToken: 't', xAccessTokenSecret: 'ts' };
    plant.httpsAnswer = { status: 401, body: serviceBody() };
    const answer = await call('xapi:test');
    expect(answer).toEqual({ success: false, error: 'The X API test failed: the key was refused.', code: 'denied' });
    clean(answer);
  });

  it('8. SocialData: too many requests, without its body', async () => {
    settings = { socialDataApiKey: 'k' };
    plant.httpsAnswer = { status: 429, body: serviceBody() };
    const answer = await call('socialdata:test');
    expect(answer).toEqual({ success: false, error: 'The SocialData test failed: too many requests were made, so try again later.', code: 'busy' });
    clean(answer);
  });

  it('8. Jira: a service that failed on its side, without its body', async () => {
    settings = { jiraDomain: 'planted-host.atlassian.net', jiraEmail: 'a@b.c', jiraApiToken: 'tk-planted-0123' };
    vi.stubGlobal('fetch', async () => new Response(serviceBody(), { status: 503 }));
    const answer = await call('jira:test');
    expect(answer).toEqual({ success: false, error: 'The Jira test failed: the service failed on its side.', code: 'server-error' });
    clean(answer);
  });

  it('4. a missing key is answered as before', async () => {
    expect(await call('xapi:test')).toEqual({ success: false, error: 'All 4 X API credentials are required' });
  });
});

describe('Settings > Slack', () => {
  it('3. Slack refusing the tokens says so', async () => {
    settings = { slackBotToken: 'xoxb-planted', slackAppToken: 'xapp-planted' };
    plant.slack = slackRefused('invalid_auth');
    const answer = await call('slack:test');
    expect(answer).toEqual({ success: false, error: 'Slack did not accept these tokens.', code: 'denied' });
    clean(answer);
  });

  it('1, 2. a Slack that cannot be reached, its failure kept as the client\'s original', async () => {
    settings = { slackBotToken: 'xoxb-planted', slackAppToken: 'xapp-planted' };
    plant.slack = Object.assign(new Error('A request error occurred: getaddrinfo ENOTFOUND planted-host.atlassian.net'), { code: 'slack_webapi_request_error', original: hostNotFound() });
    const answer = await call('slack:test');
    expect(answer).toEqual({ success: false, error: 'The Slack test did not finish: the server could not be reached.', code: 'offline' });
    clean(answer);
  });

  it('3. Slack refusing the channel says so', async () => {
    settings = { slackChannelId: 'C0PLANTED' };
    plant.slack = slackRefused('channel_not_found');
    const answer = await call('slack:sendTest');
    expect(answer).toEqual({ success: false, error: 'Slack could not post in that channel: invite the bot to it first.' });
    clean(answer);
  });

  it('4. no tokens is answered as before', async () => {
    expect(await call('slack:test')).toEqual({ success: false, error: 'Bot token and App token are required' });
  });
});

describe('Settings > Tasmania', () => {
  beforeEach(() => { vi.stubGlobal('fetch', async () => { throw fetchFailed(serverRefused()); }); });

  it('1, 2. the models of a Tasmania that refuses', async () => {
    const answer = await call('tasmania:getModels');
    expect(answer).toEqual({ models: [], error: 'Tars could not read the models from Tasmania: the server could not be reached.', code: 'offline' });
    clean(answer);
  });

  it('8. a model Tasmania would not start or stop, its models and its status, without its body', async () => {
    const answers = (status: number) => vi.stubGlobal('fetch', async () => new Response(serviceBody(), { status }));
    answers(404);
    const started = await call('tasmania:loadModel', `${home()}/models/m.gguf`);
    expect(started).toEqual({ success: false, error: 'Tasmania did not start the model: it was not found.', code: 'missing' });
    answers(500);
    const stopped = await call('tasmania:stopModel');
    expect(stopped).toEqual({ success: false, error: 'Tasmania did not stop the model: the service failed on its side.', code: 'server-error' });
    const models = await call('tasmania:getModels');
    expect(models).toEqual({ models: [], error: 'Tasmania did not list its models: the service failed on its side.', code: 'server-error' });
    answers(401);
    const status = await call('tasmania:getStatus');
    expect(status).toEqual({ status: 'stopped', backend: null, port: null, modelName: null, modelPath: null, endpoint: null, startedAt: null, error: 'Tasmania did not give its status: the key was refused.', code: 'denied' });
    for (const answer of [started, stopped, models, status]) clean(answer as Answer);
  });

  it('1, 2. starting and stopping a model', async () => {
    const started = await call('tasmania:loadModel', `${home()}/models/m.gguf`);
    expect(started).toEqual({ success: false, error: 'Tars could not ask Tasmania to start the model: the server could not be reached.', code: 'offline' });
    clean(started);
    const stopped = await call('tasmania:stopModel');
    expect(stopped).toEqual({ success: false, error: 'Tars could not ask Tasmania to stop the model: the server could not be reached.', code: 'offline' });
    clean(stopped);
  });

  it('1. setting it up, removing it and reading its status in the CLIs, when a command failed', async () => {
    const server = path.join(home(), 'tasmania', 'server.js');
    fs.mkdirSync(path.dirname(server), { recursive: true });
    fs.writeFileSync(server, '');
    settings = { tasmaniaServerPath: server };
    plant.providers = commandFailed();
    const setUp = await call('tasmania:setup');
    expect(setUp).toEqual({ success: false, error: 'Tars could not set Tasmania up in the CLIs.' });
    clean(setUp);
    const removed = await call('tasmania:remove');
    expect(removed).toEqual({ success: false, error: 'Tars could not remove Tasmania from the CLIs.' });
    clean(removed);
    const status = await call('tasmania:getMcpStatus');
    expect(status).toEqual({ configured: false, error: 'Tars could not tell whether Tasmania is set up in the CLIs.' });
    clean(status);
  });
});

describe('Settings > the orchestrator', () => {
  const withResources = process as NodeJS.Process & { resourcesPath?: string };
  const resources = path.join(os.tmpdir(), `tars-resources-${process.pid}`);
  const mcpJson = () => path.join(home(), '.claude', 'mcp.json');
  let before: string | undefined;
  beforeAll(() => {
    fs.mkdirSync(path.join(resources, 'mcp-orchestrator', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(resources, 'mcp-orchestrator', 'dist', 'bundle.js'), '');
  });
  beforeEach(() => {
    before = withResources.resourcesPath;
    withResources.resourcesPath = resources;
    plant.cli = commandFailed();
  });
  afterEach(() => {
    withResources.resourcesPath = before;
    fs.rmSync(mcpJson(), { force: true });
  });

  it('1, 7. the status, when the path of its server cannot be made', async () => {
    withResources.resourcesPath = undefined;
    const status = await call('orchestrator:getStatus');
    expect(status).toEqual({ configured: false, error: 'Tars could not tell whether the orchestrator is set up.' });
    clean(status);
  });

  it('3, 7. the setup, when `claude mcp add` failed and the mcp.json it falls back on is not JSON', async () => {
    fs.mkdirSync(path.dirname(mcpJson()), { recursive: true });
    fs.writeFileSync(mcpJson(), '{"mcpServers": {"docs": {"env": {"API_KEY": sk-planted-0123}}}');
    const answer = await call('orchestrator:setup');
    expect(answer).toEqual({ success: false, error: '.claude/mcp.json is not valid JSON, so Tars left it as it is and did not add claude-mgr-orchestrator.', code: 'malformed' });
    clean(answer);
  });

  it('1, 2, 7. the setup, when `claude mcp add` failed and the system refuses the mcp.json', async () => {
    plant.sharedJson = refusedByTheSystem();
    const answer = await call('orchestrator:setup');
    expect(answer).toEqual({ success: false, error: 'Tars could not set the orchestrator up: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('9. the setup, its server not in a Tars kept under the home folder, says so without the path, and logs it', async () => {
    const kept = path.join(home(), 'Applications', 'Tars.app', 'Contents', 'Resources');
    withResources.resourcesPath = kept;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const answer = await call('orchestrator:setup');
    expect(answer).toEqual({ success: false, error: 'The orchestrator\'s server is missing from this copy of Tars: reinstalling Tars puts it back.', code: 'missing' });
    clean(answer);
    expect(logged.mock.calls.flat().map(String).join(' ')).toContain(kept);
  });

  it('4, 7. a Tars run from its disk image is told so, as before', async () => {
    withResources.resourcesPath = '/Volumes/Tars/Tars.app/Contents/Resources';
    expect(await call('orchestrator:setup')).toEqual({ success: false, error: 'Tars is running from its disk image or a temporary copy. Move it to Applications, open it from there, then set up the orchestrator.' });
  });
});

describe('Settings > Google Workspace', () => {
  it.skipIf(process.platform === 'win32')('1. setting it up when a command failed (gws found in ~/.local/bin)', async () => {
    const gws = path.join(home(), '.local', 'bin', 'gws');
    fs.mkdirSync(path.dirname(gws), { recursive: true });
    fs.writeFileSync(gws, '#!/bin/sh\n', { mode: 0o755 });
    plant.providers = commandFailed();
    const answer = await call('gws:setup');
    expect(answer).toEqual({ success: false, error: 'Tars could not set Google Workspace up in the CLIs.' });
    clean(answer);
  });

  it('1. removing it and reading its status when a command failed', async () => {
    plant.providers = commandFailed();
    const removed = await call('gws:remove');
    expect(removed).toEqual({ success: false, error: 'Tars could not remove Google Workspace from the CLIs.' });
    clean(removed);
    const status = await call('gws:getMcpStatus');
    expect(status).toEqual({ configured: false, error: 'Tars could not tell whether Google Workspace is set up in the CLIs.' });
    clean(status);
  });
});

describe('Settings, saved: the app\'s own and a key typed in a page', () => {
  it('1, 2. the settings, saved where the system refuses', async () => {
    plant.saveApp = refusedByTheSystem();
    const answer = await call('app:saveSettings', { notificationsEnabled: true });
    expect(answer).toEqual({ success: false, error: 'Tars could not save the settings: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('1, 2. a key, set where the system refuses', async () => {
    plant.saveApp = refusedByTheSystem();
    const answer = await call('secrets:set', 'xApiKey', 'sk-planted-0123');
    expect(answer).toEqual({ success: false, error: 'Tars could not save the settings: the system did not allow it.', code: 'denied' });
    clean(answer);
  });
});

describe('Settings > CLI paths, Claude Code\'s settings, a program\'s version, a skill', () => {
  it('1, 2. the CLI paths, saved where the system refuses', async () => {
    plant.saveApp = refusedByTheSystem();
    const answer = await call('cliPaths:save', { claude: '/usr/local/bin/claude', additionalPaths: [] });
    expect(answer).toEqual({ success: false, error: 'Tars could not save the CLI paths: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('1, 2. Claude Code\'s settings, saved where the system refuses', async () => {
    plant.sharedJson = refusedByTheSystem();
    const answer = await call('settings:save', { env: {} });
    expect(answer).toEqual({ success: false, error: 'Tars could not save Claude Code\'s settings: the system did not allow it.', code: 'denied' });
    clean(answer);
  });

  it('3. a settings.json that is not JSON says so, without its path', async () => {
    fs.mkdirSync(path.join(home(), '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home(), '.claude', 'settings.json'), '{"env": {"ANTHROPIC_API_KEY": sk-planted-0123}');
    const answer = await call('settings:save', { env: {} });
    expect(answer).toEqual({ success: false, error: 'Claude Code\'s settings.json is not valid JSON, so Tars left it as it is.', code: 'malformed' });
    clean(answer);
    fs.rmSync(path.join(home(), '.claude', 'settings.json'), { force: true });
  });

  it('1, 2. a program that is not installed', async () => {
    plant.version = notInstalled();
    const answer = await call('shell:version', { binary: 'nocli' });
    expect(answer).toEqual({ success: false, error: 'Tars could not read this program\'s version: the program is not installed.', code: 'not-installed' });
    clean(answer);
  });

  it('10. a CLI that wrote its error on stderr and nothing on stdout: no version, and nothing of what it wrote', async () => {
    const stack = `Error: EACCES: permission denied, open '${home()}/.tars-private/api-token'\n    at Object.openSync (node:fs:573:18)\n`;
    plant.versionAnswer = { stdout: '', stderr: stack };
    expect(await call('shell:version', { binary: 'nocli' })).toEqual({ success: true, output: '' });
    plant.versionAnswer = { stdout: 'nocli 2.4.1\n', stderr: stack };
    expect(await call('shell:version', { binary: 'nocli' })).toEqual({ success: true, output: 'nocli 2.4.1' });
  });

  it('1, 2. a skill linked into a folder that cannot be made, a real error with its path', async () => {
    fs.mkdirSync(path.join(skillsHome(), 'planted-skill'), { recursive: true });
    fs.writeFileSync(path.join(home(), 'a-file'), '');
    const answer = await call('skill:link-to-provider', { skillName: 'planted-skill', providerId: 'codex' });
    expect(answer).toEqual({ success: false, error: 'Tars could not link the skill: it was not found.', code: 'missing' });
    clean(answer);
  });
});

describe('Projects: the list of projects added by hand', () => {
  const listRefused = () => errno('EACCES', `EACCES: permission denied, open '${home()}/.tars/projects.json.tmp-4242'`, { errno: -13, syscall: 'open', path: `${home()}/.tars/projects.json.tmp-4242` });

  it('11. an addition whose list could not be saved: the sentence and the cause, nothing of the error, the error in the log', async () => {
    const folder = fs.mkdtempSync(path.join(home(), 'planted-project-'));
    plant.atomic = listRefused();
    const answer = await call('fs:add-custom-project', folder);
    expect(answer).toEqual({ success: false, error: 'Tars could not add this project to the list: the system did not allow it.', code: 'denied' });
    clean(answer);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), plant.atomic);
  });

  it('11. the same for a removal', async () => {
    plant.atomic = listRefused();
    const answer = await call('fs:remove-custom-project', path.join(home(), 'planted-project'));
    expect(answer).toEqual({ success: false, error: 'Tars could not take this project off the list: the system did not allow it.', code: 'denied' });
    clean(answer);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), plant.atomic);
  });

  it('11. a folder that does not exist, and one of Tars\'s own: their words, as before', async () => {
    expect(await call('fs:add-custom-project', path.join(home(), 'no-such-folder'))).toEqual({ success: false, error: 'Folder not found' });
    fs.mkdirSync(path.join(home(), '.tars'), { recursive: true });
    expect(await call('fs:add-custom-project', path.join(home(), '.tars'))).toEqual({ success: false, error: 'A folder of credentials or of Tars\'s own cannot be a project' });
    expect(console.error).not.toHaveBeenCalled();
  });
});
