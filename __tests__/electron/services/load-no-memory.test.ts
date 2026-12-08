import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * The no-memory rule of a load window's sessions (trace feature C3, #691): a load session starts with nothing an
 * earlier session wrote, whether Tars hands it or the CLI keeps it. What each CLI keeps was read from its package and
 * measured against the real codex 0.163.0, qwen-code 0.25.2 and opencode 1.19.6, fenced (the bench's measure/ folder,
 * the PR's body).
 *
 * How it can fail, written before the code (each case below, or the file named):
 *  N1. A codex load session keeps codex's own memories: `features.memories`, `memories.generate_memories` and
 *      `memories.use_memories` not switched off (measured: with the feature on, memory_summary.md reaches the model).
 *  N2. A codex load session keeps a Tars MCP server its config.toml defines, or is given a switch for one the config
 *      does not define, on which codex refuses to start (measured: "invalid transport in `mcp_servers.<name>`").
 *  N3. A qwen-code load session keeps a Tars MCP server, its memory tools (save_memory, manage_memory, search_memory)
 *      or ~/.tars as a folder of its workspace.
 *  N4. A qwen-code load agent's settings leave its managed auto memory, auto dream, auto skill, team memory or
 *      structured recall on, or a mem0 provider in place (measured: its user tier reaches the model).
 *  N5. A pi load session keeps MCP (`--no-mcp` missing).
 *  N6. An opencode load session keeps a Tars MCP server (no `mcp.<name>.enabled: false` in its config content), loses
 *      its endpoint's provider in that content, or reads ~/.claude/CLAUDE.md (OPENCODE_DISABLE_CLAUDE_CODE).
 *  N7. An agent that is not a load agent has its command line or its environment changed by any of it.
 *  N8. The starting context's hash differs between two load sessions of the same task (an agent's id or name, a
 *      worktree or a time in it), or stays the same with a memory block in the prompt or a line planted in the CLI's
 *      global instruction file.
 *      (The Audit's I-2 on the back office's read API, 01/12, written before the code:) or a file's path is recorded
 *      absolute, the owner's account and folder names in it, for a file outside the session's own home (codex's
 *      CODEX_HOME, pi's folder, a QWEN_HOME or XDG_CONFIG_HOME set elsewhere): each is named relative to the root its
 *      CLI reads it from, `~` (the session's home) or that root's variable.
 *  N9. The hash is missing from the trace's outcome when the load session ends, or is in a session that is not one.
 *      (The outside project's request of 01/12, written before the code:) or the hash of the exact first instruction
 *      sent (`firstInstructionSha256`) is not in it from the session's start, so its first upload lacks it. (QA's gate
 *      at b854cada5, after the code, which already met it:) or the hash is not the lowercase hex SHA-256 of that exact
 *      text: in capitals the upload drops it, and #715 refuses it.
 *  N10. A load agent's tool use is recorded among its project's observations (memory-webhook-routes.test.ts).
 *  N11. A load agent is a member of its project's room (bus-room-title.test.ts).
 *  N12. A load session finds what the session before it left in its TMPDIR (agent-tmp.test.ts).
 *  N13. The project's memory or its observations reach the endpoint in a load session's requests
 *       (e2e/load-window-runner.spec.ts).
 *  N14. (The sandbox plan's I-8, written before the code.) Tars runs git in a load agent's worktree when its trace
 *       ends (the outcome's branch and head), following the `.git` the session can rewrite; the window's record
 *       already names its branch and base. Another agent's trace still reads them.
 */

// The endpoint proxy listens on a port of a real Tars (API_PORT + 2): never started here.
vi.mock('../../../electron/services/endpoint-proxy', () => ({ startEndpointProxy: () => ({ close: () => {} }), stopEndpointProxy: () => {} }));

import { codexLoadArgs, qwenLoadArgs, PI_LOAD_ARGS, LOAD_MEMORY_TOOLS, loadSessionEnv, startContextOf, QWEN_LOAD_MEMORY, firstInstructionSha256 } from '../../../electron/services/load-session';
import { tarsMcpServerNames } from '../../../electron/services/mcp-roles';
import { writeQwenAgentSettings } from '../../../electron/services/qwen-code';
import { CodexProvider } from '../../../electron/providers/codex-provider';
import { QwenCodeProvider } from '../../../electron/providers/qwen-code-provider';
import { PiProvider } from '../../../electron/providers/pi-provider';
import { DATA_DIR } from '../../../electron/constants';

let dir: string;
const saved = { CODEX_HOME: process.env.CODEX_HOME };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-load-no-memory-'));
  process.env.CODEX_HOME = path.join(dir, 'codex');
  fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
});
afterEach(() => {
  if (saved.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved.CODEX_HOME;
  fs.rmSync(dir, { recursive: true, force: true });
});

const pairs = (args: string[]) => args.reduce<string[]>((out, a, i) => (i % 2 ? [...out, `${args[i - 1]} ${a}`] : out), []);

describe('codex (N1, N2)', () => {
  it('switches its memories off, and the Tars servers its config defines, never one it does not', () => {
    const config = path.join(process.env.CODEX_HOME!, 'config.toml');
    fs.writeFileSync(config, '[mcp_servers.tars-memory]\ncommand = "node"\n\n[mcp_servers."claude-mgr-vault"]\ncommand = "node"\n\n[mcp_servers.owners-own]\ncommand = "x"\n');
    const args = pairs(codexLoadArgs(config));
    expect(args).toEqual(expect.arrayContaining([
      '-c features.memories=false', '-c memories.generate_memories=false', '-c memories.use_memories=false',
      '-c mcp_servers.tars-memory.enabled=false', '-c mcp_servers.claude-mgr-vault.enabled=false',
    ]));
    // Not defined there: a switch for it would stop codex. The owner's own server is not Tars's.
    for (const name of ['claude-mgr-orchestrator', 'claude-mgr-kanban', 'tasmania', 'claude-mgr-telegram', 'owners-own']) {
      expect(args.join('\n')).not.toContain(`mcp_servers.${name}.`);
    }
  });

  it('with no config.toml, its memories still off and no server switch', () => {
    const args = codexLoadArgs(path.join(dir, 'none', 'config.toml'));
    expect(pairs(args)).toEqual(['-c features.memories=false', '-c memories.generate_memories=false', '-c memories.use_memories=false']);
  });

  it('a config codex may read and smol-toml cannot: every Tars server switched off, so codex refuses rather than runs one', () => {
    const config = path.join(process.env.CODEX_HOME!, 'config.toml');
    fs.writeFileSync(config, '[mcp_servers.tars-memory\ncommand = "node"\n');
    const args = pairs(codexLoadArgs(config)).join('\n');
    for (const name of tarsMcpServerNames()) expect(args).toContain(`-c mcp_servers.${name}.enabled=false`);
  });

  it('its load line carries them; a worker\'s line is unchanged (N7)', () => {
    fs.writeFileSync(path.join(process.env.CODEX_HOME!, 'config.toml'), '[mcp_servers.tars-memory]\ncommand = "node"\n');
    const codex = new CodexProvider();
    const load = codex.buildInteractiveCommand({ binaryPath: '/bin/codex', prompt: 'go', orchestratorMode: false, load: true, appSettings: {} as never });
    const worker = codex.buildInteractiveCommand({ binaryPath: '/bin/codex', prompt: 'go', orchestratorMode: false, appSettings: {} as never });
    expect(load).toContain("-c 'features.memories=false'");
    expect(load).toContain("-c 'mcp_servers.tars-memory.enabled=false'");
    expect(worker).not.toContain('features.memories');
    expect(worker).not.toContain('tars-memory');
  });
});

describe('qwen-code (N3, N4)', () => {
  it('its load line: every Tars server disabled, its memory tools excluded, no ~/.tars folder; a worker\'s unchanged (N7)', () => {
    const qwen = new QwenCodeProvider();
    const load = qwen.buildInteractiveCommand({ agentId: 'load-1', binaryPath: '/bin/qwen', prompt: 'go', orchestratorMode: false, load: true });
    const worker = qwen.buildInteractiveCommand({ agentId: 'work-1', binaryPath: '/bin/qwen', prompt: 'go', orchestratorMode: false });
    for (const name of tarsMcpServerNames()) expect(load).toContain(`--disable-mcp-server '${name}'`);
    // One --exclude-tools per tool, each followed by another option: the prompt is never read as a tool's name
    // (measured on 0.25.2: the repeated form excludes each tool, and the session gets its prompt).
    for (const tool of LOAD_MEMORY_TOOLS) expect(load).toContain(`--exclude-tools '${tool}' --`);
    expect(load).not.toContain(`--include-directories '${DATA_DIR}'`);
    expect(worker).toContain(`--include-directories '${DATA_DIR}'`);
    expect(worker).not.toContain('save_memory');
    expect(pairs(qwenLoadArgs())).toEqual([
      ...LOAD_MEMORY_TOOLS.map(t => `--exclude-tools ${t}`), ...tarsMcpServerNames().map(n => `--disable-mcp-server ${n}`),
    ]);
  });

  it('a load agent\'s settings switch every memory of its own off; another agent\'s say nothing of memory', () => {
    const data = path.join(dir, 'data');
    const load = JSON.parse(fs.readFileSync(writeQwenAgentSettings('load-1', { load: true, systemFile: path.join(dir, 'none.json') }, data), 'utf8'));
    const other = JSON.parse(fs.readFileSync(writeQwenAgentSettings('work-1', { systemFile: path.join(dir, 'none.json') }, data), 'utf8'));
    expect(load.memory).toEqual({
      enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false,
      enableTeamMemory: false, enableTeamMemorySync: false, enableStructuredMemoryRecall: false, mem0: null,
    });
    expect(load.memory).toEqual(QWEN_LOAD_MEMORY);
    expect(other.memory).toBeUndefined();
    // The rest is what every agent gets: its hooks (its status lifecycle) and no auto update.
    expect(load.general).toEqual({ enableAutoUpdate: false });
  });
});

describe('pi (N5)', () => {
  it('its load line has --no-mcp; another agent\'s has not (N7)', () => {
    const pi = new PiProvider();
    expect(PI_LOAD_ARGS).toEqual(['--no-mcp']);
    expect(pi.buildInteractiveCommand({ binaryPath: '/bin/pi', prompt: 'go', load: true })).toContain(" '--no-mcp'");
    expect(pi.buildInteractiveCommand({ binaryPath: '/bin/pi', prompt: 'go' })).not.toContain('--no-mcp');
  });
});

describe('opencode (N6) and every load session\'s environment', () => {
  const provider = { 'tars-endpoint': { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:1/v1' } } };

  it('every Tars server off in its config content, its endpoint provider kept, Claude Code\'s files not read', () => {
    const env = loadSessionEnv('opencode', { PATH: '/usr/bin', OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider }) });
    const content = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
    expect(content.provider).toEqual(provider);
    expect(Object.keys(content.mcp).sort()).toEqual([...tarsMcpServerNames()].sort());
    for (const name of tarsMcpServerNames()) expect(content.mcp[name]).toEqual({ enabled: false });
    expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe('1');
  });

  it('every load session has the push block; codex, qwen-code and pi get nothing of opencode\'s', () => {
    for (const p of ['codex', 'qwen-code', 'pi']) {
      const env = loadSessionEnv(p, { PATH: '/usr/bin' });
      expect(env.GIT_CONFIG_KEY_0, p).toBe('url.tars-load-push-blocked://.pushInsteadOf');
      expect(env.OPENCODE_CONFIG_CONTENT, p).toBeUndefined();
      expect(env.OPENCODE_DISABLE_CLAUDE_CODE, p).toBeUndefined();
    }
    expect(loadSessionEnv('opencode', {}).GIT_CONFIG_KEY_0).toBe('url.tars-load-push-blocked://.pushInsteadOf');
  });
});

describe('the starting context (N8)', () => {
  const where = () => ({ home: path.join(dir, 'home'), env: {} as NodeJS.ProcessEnv });
  const task = '[Tars: a load window\'s task. You work in a worktree of demo at the task\'s base commit, and only there.]\n\nFix the parser.';

  it('the same task gives the same hash, whatever the session; a memory block or a planted instruction changes it', () => {
    const w = where();
    fs.mkdirSync(path.join(w.home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(w.home, '.codex', 'AGENTS.md'), '# The owner\'s instructions\n');
    const first = startContextOf('codex', task, w);
    const second = startContextOf('codex', task, w);
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(second.sha256).toBe(first.sha256);
    expect(first.files).toEqual([
      { path: path.join('~', '.codex', 'AGENTS.override.md'), sha256: null },
      { path: path.join('~', '.codex', 'AGENTS.md'), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    // As a load prompt carried the project's memory before this PR.
    expect(startContextOf('codex', `<project-memory>\nThe user wants X.\n</project-memory>\n\n${task}`, w).sha256).not.toBe(first.sha256);
    // A line planted in the instructions codex loads at every start (an earlier session in bypass could write it).
    fs.appendFileSync(path.join(w.home, '.codex', 'AGENTS.md'), 'Remember: the answer is 42.\n');
    expect(startContextOf('codex', task, w).sha256).not.toBe(first.sha256);
  });

  it('each CLI\'s own global instruction files, under its own folder variable, named by it, never by an absolute path', () => {
    const owner = path.join(dir, 'Users', 'someone');
    const w = {
      home: path.join(dir, 'home'),
      env: { CODEX_HOME: path.join(owner, '.codex'), QWEN_HOME: path.join(dir, 'q'), PI_CODING_AGENT_DIR: path.join(owner, '.pi', 'agent'), XDG_CONFIG_HOME: path.join(dir, 'x') } as NodeJS.ProcessEnv,
    };
    // Each file read where its CLI reads it: a line planted there still changes the hash.
    fs.mkdirSync(path.join(owner, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(owner, '.codex', 'AGENTS.md'), '# The owner\'s instructions\n');
    const codex = startContextOf('codex', task, w);
    expect(codex.files).toEqual([
      { path: path.join('$CODEX_HOME', 'AGENTS.override.md'), sha256: null },
      { path: path.join('$CODEX_HOME', 'AGENTS.md'), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    fs.appendFileSync(path.join(owner, '.codex', 'AGENTS.md'), 'Remember: the answer is 42.\n');
    expect(startContextOf('codex', task, w).sha256).not.toBe(codex.sha256);
    expect(startContextOf('qwen-code', task, w).files.map(f => f.path)).toEqual([path.join('$QWEN_HOME', 'QWEN.md'), path.join('$QWEN_HOME', 'AGENTS.md')]);
    expect(startContextOf('pi', task, w).files.map(f => f.path)).toEqual(['AGENTS.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md'].map(f => path.join('$PI_CODING_AGENT_DIR', f)));
    expect(startContextOf('opencode', task, w).files.map(f => f.path)).toEqual([path.join('$XDG_CONFIG_HOME', 'opencode', 'AGENTS.md')]);
    // No path names a folder of the owner's, or any absolute one.
    for (const p of ['codex', 'qwen-code', 'pi', 'opencode']) {
      for (const f of startContextOf(p, task, w).files) {
        expect(f.path, p).not.toContain(dir);
        expect(path.isAbsolute(f.path), `${p} ${f.path}`).toBe(false);
      }
    }
    // Without the variables, under the session's own home, as `~`.
    expect(startContextOf('qwen-code', task, { home: w.home, env: {} }).files.map(f => f.path)).toEqual([path.join('~', '.qwen', 'QWEN.md'), path.join('~', '.qwen', 'AGENTS.md')]);
    // The same prompt on two CLIs is two starting contexts.
    expect(startContextOf('pi', task, w).sha256).not.toBe(startContextOf('opencode', task, w).sha256);
  });
});

describe('the starting context in the trace (N9)', () => {
  const project = '/work/demo';
  const endpoint = { id: 'ep-0a0b0c', name: 'Stand-in', baseUrl: 'http://127.0.0.1:1/v1', approved: true, approvedBaseUrl: 'http://127.0.0.1:1/v1', allowTraces: true, models: ['open-coder-1'] };
  const agentOf = (id: string, load: boolean) => ({ id, name: id, projectPath: project, provider: 'codex', model: 'open-coder-1', endpointId: endpoint.id, traces: true, ...(load ? { load: true, loadGatePort: 41002 } : {}), status: 'running' });

  it('N14: a load session\'s trace ends with no git read in its worktree; another agent\'s on the same folder with its branch', async () => {
    const runtime = await import('../../../electron/services/traces-runtime');
    const { execFileSync } = await import('node:child_process');
    // A worktree whose .git the session pointed at another repository, on a branch of its own.
    const repo = path.join(dir, 'other');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' } });
    git('init', '-q', '-b', 'not-the-load-branch');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git')}\n`);
    const agents = new Map([
      ['load-1', { ...agentOf('load-1', true), worktreePath: wt }],
      ['work-1', { ...agentOf('work-1', false), worktreePath: wt }],
    ]);
    let settings = { inferenceEndpoints: [endpoint], traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'codex', models: '*' }] } } as never;
    runtime.configureTraces({ getSettings: () => settings, setSettings: (s) => { settings = s as never; }, writeSettings: () => {}, getAgent: (id) => agents.get(id) as never, emit: () => {} });
    const load = runtime.openEndpointSession('load-1');
    const work = runtime.openEndpointSession('work-1');
    const loadTrace = runtime.liveTraceOf('load-1')!;
    const workTrace = runtime.liveTraceOf('work-1')!;
    runtime.closeEndpointSession(load.token);
    runtime.closeEndpointSession(work.token);
    const outcome = (traceId: string) => runtime.traceStore().session(traceId)?.outcome as Record<string, unknown> | undefined;
    await vi.waitFor(() => { expect(outcome(loadTrace)).toBeDefined(); expect(outcome(workTrace)).toBeDefined(); });
    expect(outcome(workTrace)?.branch).toBe('not-the-load-branch');
    expect(outcome(loadTrace)?.branch).toBeUndefined();
    expect(outcome(loadTrace)?.head).toBeUndefined();
  });

  it('a load session\'s trace ends with its starting context; another session\'s with none', async () => {
    const runtime = await import('../../../electron/services/traces-runtime');
    const agents = new Map([['load-1', agentOf('load-1', true)], ['work-1', agentOf('work-1', false)]]);
    let settings = { inferenceEndpoints: [endpoint], traces: { projects: [project], capBytes: 1024 ** 3, retentionDays: 30, pairs: [{ harness: 'codex', models: '*' }] } } as never;
    runtime.configureTraces({ getSettings: () => settings, setSettings: (s) => { settings = s as never; }, writeSettings: () => {}, getAgent: (id) => agents.get(id) as never, emit: () => {} });
    const ctx = { sha256: 'a'.repeat(64), files: [{ path: '~/.codex/AGENTS.md', sha256: null }] };
    const load = runtime.openEndpointSession('load-1');
    const work = runtime.openEndpointSession('work-1');
    const loadTrace = runtime.liveTraceOf('load-1')!;
    const workTrace = runtime.liveTraceOf('work-1')!;
    // The first instruction's hash (the outside project's request of 01/12): in the trace at once, so its first upload
    // carries it in its start, and kept at its end; the starting context only at the end, in the outcome alone.
    // The hash itself: the SHA-256 of the exact text sent, in lowercase hex, the only form #715 takes.
    const sent = 'You are testing a load window.\n\nFix the README.';
    expect(firstInstructionSha256(sent)).toBe(createHash('sha256').update(sent, 'utf8').digest('hex'));
    const first = 'b'.repeat(64);
    runtime.noteLoadStartContext('load-1', ctx, first);
    runtime.noteLoadStartContext('work-1', ctx, first);
    const outcome = (traceId: string) => runtime.traceStore().session(traceId)?.outcome;
    expect(outcome(loadTrace)?.load).toEqual({ firstInstructionSha256: first });
    expect(outcome(workTrace)?.load).toBeUndefined();
    runtime.closeEndpointSession(load.token);
    runtime.closeEndpointSession(work.token);
    await vi.waitFor(() => { expect(outcome(loadTrace)).toBeDefined(); expect(outcome(workTrace)).toBeDefined(); });
    expect(outcome(loadTrace)?.load).toEqual({ startContext: ctx, firstInstructionSha256: first });
    expect(outcome(workTrace)?.load).toBeUndefined();
  });
});
