import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Google's Antigravity CLI as a CLI of Tars's: provider `antigravity`, binary `agy`. Measured on 2026-12-10 with
 * agy 1.5.27 (darwin_arm64), the real binary in an isolated home, its turns against a local stand-in of the Gemini
 * API with a placeholder key (MEASURE.md in the project's reports/antigravity/):
 * `-i` runs a task and stays; `--model` takes a slug and refuses an unknown one (exit 1); `--effort` is per model, and
 * a level the model lacks stops it (exit 1); `--mode accept-edits|auto|plan`, the default mode having no value, and
 * agentMode unset starting it in auto since 1.5.7, so the default is asked for with `--settings
 * '{"agentMode":""}'` (validated by the CLI); `--dangerously-skip-permissions`; `--add-dir`; `--conversation <uuid>`
 * continues a conversation under the same id (no fork); MCP servers in ~/.gemini/config/mcp_config.json
 * (`mcpServers`), started with the CLI's whole environment; hooks in ~/.gemini/config/hooks.json as named hooks whose
 * events list the commands themselves (the docs' `{matcher, hooks}` entry is refused), camelCase stdin with
 * `conversationId`, `transcriptPath`, `invocationNum`; the transcript at
 * ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl, the answer on a `MODEL`
 * `PLANNER_RESPONSE` line; the sign-in picker and two first-run screens before any prompt.
 *
 * Every way it can fail, written before the code:
 *  A1. The task goes as a positional prompt or `-p`: agy runs it once and exits, the agent gone with its task.
 *  A2. A model that is no slug (a quote, a space, a flag) reaches the command line.
 *  A3. An effort is passed: a level the model lacks stops agy at its launch.
 *  A4. A permission mode lands on the wrong mode: normal with no setting starts agy in auto, which runs commands
 *      unasked; plan is not plan; bypass still asks; auto is not agy's auto.
 *  A5. A folder Tars hands is not quoted, ~/.tars-private is handed, or ~/.tars is not.
 *  A6. A restart resumes the conversation it killed under that conversation's own id (agy has no fork, and Tars
 *      refuses every post of the session it killed), an id that is not a conversation's reaches the command line, or
 *      a first start after Tars restarts does not resume.
 *  A7. Tars's MCP servers go into a file agy does not read, the user's own servers or keys in mcp_config.json are
 *      lost, or a server registered by another install is not recognised.
 *  A8. The hooks go where agy does not load them (settings.json), in a shape 1.5.27 refuses, without the events Tars
 *      needs (a conversation's start, a turn's start, its end), drop the user's own named hooks, keep an older Tars
 *      entry, or name the .sh on win32, where they cannot run.
 *  A9. `antigravity` falls back to Claude in the registry, or has no plan mode in the main process.
 *  A10. The answer is read from the user's turn, a system error line, another task's time, or under the project
 *      folder, where agy keeps no transcript; or no answer is read at all.
 *  A10b. A reply written in the second the task began is lost (agy writes `created_at` to the second, Tars counts the
 *      task from its millisecond), or a reply of the task before, written in that same second, is taken for it.
 *  A11. The agent's identity is missing from the CLI's environment, which its MCP servers and hooks read.
 *  A12. Tars's agents read as a CLI with no end of turn (every queue behind them waits for ever).
 */

import { getProvider, isValidProvider } from '../../../electron/providers';
import { hasPlanMode } from '../../../electron/providers/plan-mode';
import { hasEndOfTurn } from '../../../electron/core/end-of-turn';
import { readFinalAnswer } from '../../../electron/services/terminal-answer';
import { resolveResumeSessionId } from '../../../electron/utils/resume-session';
import {
  ANTIGRAVITY_PROVIDER_ID, AGY_HOOK_NAME, agyHooksPath, agyMcpConfigPath, agyModeArgs, agyTranscriptPath, saveAgyHooks,
} from '../../../electron/services/antigravity';
import { DATA_DIR, PRIVATE_DIR } from '../../../electron/constants';

const home = () => os.homedir();
const provider = () => getProvider('antigravity' as never);
const base = { binaryPath: '/opt/agy', prompt: '' };
const ID = '70f8c145-acab-4120-8d41-7e4fde654f4f';
const HOOKS_DIR = '/Applications/Tars.app/Contents/Resources/hooks';

beforeEach(() => {
  fs.rmSync(path.join(home(), '.gemini'), { recursive: true, force: true });
});

describe('the antigravity provider', () => {
  it('A9. antigravity is the Antigravity CLI, on the binary agy, with a plan mode', () => {
    expect(isValidProvider('antigravity')).toBe(true);
    expect(provider()).toMatchObject({ id: 'antigravity', displayName: 'Antigravity CLI', binaryName: 'agy' });
    expect(ANTIGRAVITY_PROVIDER_ID).toBe('antigravity');
    expect(hasPlanMode('antigravity')).toBe(true);
    // Gemini CLI stays itself.
    expect(getProvider('gemini').binaryName).toBe('gemini');
  });

  it('A1. its task goes with -i, the session staying; no task, no prompt; the skills line before the task', () => {
    const cmd = provider().buildInteractiveCommand({ ...base, prompt: "review the notes, it's late" });
    expect(cmd).toMatch(/ -i 'review the notes, it'\\''s late'$/);
    expect(cmd).not.toMatch(/ -p\b| --print\b/);
    expect(cmd.startsWith("'/opt/agy'")).toBe(true);
    expect(provider().buildInteractiveCommand(base)).not.toContain(' -i ');
    expect(provider().buildInteractiveCommand({ ...base, prompt: '   ' })).not.toContain(' -i ');
    const skilled = provider().buildInteractiveCommand({ ...base, prompt: 'do it', skills: ['a', 'b'] });
    expect(skilled).toMatch(/ -i '\[IMPORTANT: Use these skills for this session: a, b\.[^']*\] do it'$/);
  });

  it('A2. a model is a slug or nothing reaches the line', () => {
    expect(provider().buildInteractiveCommand({ ...base, model: 'gemini-4-neon-high' })).toContain("--model 'gemini-4-neon-high'");
    expect(provider().buildInteractiveCommand({ ...base, model: 'gemini-3.8-flash-medium' })).toContain("--model 'gemini-3.8-flash-medium'");
    for (const bad of ["x'; rm -rf ~", 'a b', '--dangerously-skip-permissions', '-p', '']) {
      if (bad === '') {
        expect(provider().buildInteractiveCommand({ ...base, model: bad })).not.toContain('--model');
        continue;
      }
      expect(() => provider().buildInteractiveCommand({ ...base, model: bad }), bad).toThrow();
    }
    expect(provider().buildOneShotCommand({ binaryPath: '/opt/agy', prompt: 'hi', model: 'gemini-4-argon' })).toBe("'/opt/agy' --model 'gemini-4-argon' -p 'hi'");
    expect(() => provider().buildOneShotCommand({ binaryPath: '/opt/agy', prompt: 'hi', model: 'a b' })).toThrow();
  });

  it('A3. no effort reaches the command line, whatever the agent has', () => {
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(provider().buildInteractiveCommand({ ...base, model: 'gemini-4-neon', effort })).not.toContain('--effort');
      expect(provider().buildOneShotCommand({ binaryPath: '/opt/agy', prompt: 'x', effort })).not.toContain('--effort');
    }
  });

  it('A4. each permission mode onto agy\'s own, normal asked for explicitly', () => {
    expect(agyModeArgs('plan')).toEqual(['--mode', 'plan']);
    expect(agyModeArgs('auto')).toEqual(['--mode', 'auto']);
    expect(agyModeArgs('bypass')).toEqual(['--dangerously-skip-permissions']);
    expect(agyModeArgs('normal')).toEqual(['--settings', '{"agentMode":""}']);
    expect(agyModeArgs(undefined), 'no mode is normal, never agy\'s auto').toEqual(['--settings', '{"agentMode":""}']);
    expect(provider().buildInteractiveCommand({ ...base, permissionMode: 'normal' })).toContain(`--settings '{"agentMode":""}'`);
    expect(provider().buildInteractiveCommand({ ...base, permissionMode: 'bypass' })).toContain(' --dangerously-skip-permissions');
    expect(provider().buildInteractiveCommand({ ...base, permissionMode: 'bypass' })).not.toContain('--mode');
    expect(provider().buildInteractiveCommand({ ...base, permissionMode: 'plan' })).toContain(" --mode 'plan'");
  });

  it('A5. the folders it is handed: quoted, ~/.tars always, ~/.tars-private never', () => {
    const second = fs.mkdtempSync(path.join(os.tmpdir(), "agy o'neil "));
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-vault-'));
    const cmd = provider().buildInteractiveCommand({ ...base, secondaryProjectPath: second, obsidianVaultPaths: [vault, PRIVATE_DIR, path.join(vault, 'gone')] });
    expect(cmd).toContain(`--add-dir '${second.replace(/'/g, "'\\''")}'`);
    expect(cmd).toContain(`--add-dir '${vault}'`);
    expect(cmd).toContain(`--add-dir '${DATA_DIR}'`);
    expect(cmd).not.toContain(PRIVATE_DIR);
    expect(cmd).not.toContain('gone');
    expect(provider().buildInteractiveCommand({ ...base, secondaryProjectPath: PRIVATE_DIR })).not.toContain(PRIVATE_DIR);
    expect(provider().getAddDirFlag()).toBe('--add-dir');
  });

  it('A6. a conversation resumes by its id, never on a restart\'s fork, never an id that is not one', () => {
    expect(provider().buildInteractiveCommand({ ...base, resumeSessionId: ID })).toContain(` --conversation '${ID}'`);
    expect(provider().buildInteractiveCommand({ ...base, resumeSessionId: ID, forkSession: true })).not.toContain('--conversation');
    expect(provider().buildInteractiveCommand({ ...base, resumeSessionId: `${ID}' --dangerously-skip-permissions '` })).not.toContain('--conversation');
    // Resolved against agy's own transcript, under its home, whatever the project.
    const agent = { provider: 'antigravity', resumableSessionId: ID, projectPath: '/nowhere/project' };
    expect(resolveResumeSessionId(agent, home())).toBeNull();
    fs.mkdirSync(path.dirname(agyTranscriptPath(ID, home())), { recursive: true });
    fs.writeFileSync(agyTranscriptPath(ID, home()), '{}\n');
    expect(agyTranscriptPath(ID, home())).toBe(path.join(home(), '.gemini', 'antigravity-cli', 'brain', ID, '.system_generated', 'logs', 'transcript.jsonl'));
    expect(resolveResumeSessionId(agent, home())).toBe(ID);
    expect(resolveResumeSessionId({ ...agent, provider: 'claude' }, home()), 'a claude agent does not read agy\'s').toBeNull();
  });

  it('A7. Tars\'s MCP servers in ~/.gemini/config/mcp_config.json, beside the user\'s, recognised wherever installed', async () => {
    const file = agyMcpConfigPath(home());
    expect(file).toBe(path.join(home(), '.gemini', 'config', 'mcp_config.json'));
    expect(provider().getMcpConfigStrategy()).toBe('config-file');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { mine: { command: 'uvx', args: ['x'], disabled: true } }, other: 1 }));
    await provider().registerMcpServer('claude-mgr-vault', '/app/node', ['/Other/Tars.app/Contents/Resources/mcp-vault/dist/bundle.js']);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.mcpServers.mine).toEqual({ command: 'uvx', args: ['x'], disabled: true });
    expect(written.other).toBe(1);
    expect(written.mcpServers['claude-mgr-vault']).toEqual({ command: '/app/node', args: ['/Other/Tars.app/Contents/Resources/mcp-vault/dist/bundle.js'] });
    expect(provider().isMcpServerRegistered('claude-mgr-vault', 'mcp-vault/dist/bundle.js')).toBe(true);
    expect(provider().isMcpServerRegistered('claude-mgr-vault', '/Applications/Tars.app/Contents/Resources/mcp-vault/dist/bundle.js')).toBe(false);
    expect(provider().isMcpServerRegistered('claude-mgr-kanban', 'mcp-kanban/dist/bundle.js')).toBe(false);
    await provider().removeMcpServer('claude-mgr-vault');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers).toEqual({ mine: { command: 'uvx', args: ['x'], disabled: true } });
    // Nothing in agy's settings.json, which holds no server.
    expect(fs.existsSync(path.join(home(), '.gemini', 'antigravity-cli', 'settings.json'))).toBe(false);
  });

  it('A8. Tars\'s hooks: one named hook in ~/.gemini/config/hooks.json, the three events, the user\'s kept', async () => {
    const file = agyHooksPath(home());
    expect(file).toBe(path.join(home(), '.gemini', 'config', 'hooks.json'));
    expect(provider().getHookConfig()).toMatchObject({ supportsNativeHooks: true, settingsFile: file });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const users = { mine: { Stop: [{ type: 'command', command: '/Users/me/stop.sh', timeout: 5 }] } };
    fs.writeFileSync(file, JSON.stringify({ ...users, [AGY_HOOK_NAME]: { SessionStart: [{ type: 'command', command: '/old/tars/hooks/antigravity/x.sh' }] } }));

    saveAgyHooks(HOOKS_DIR, 'darwin', home());
    const mac = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(mac.mine).toEqual(users.mine);
    expect(Object.keys(mac[AGY_HOOK_NAME]).sort()).toEqual(['PreInvocation', 'SessionStart', 'Stop']);
    for (const [event, script] of [['SessionStart', 'session-start'], ['PreInvocation', 'turn-start'], ['Stop', 'on-stop']]) {
      const entries = mac[AGY_HOOK_NAME][event];
      expect(entries, event).toHaveLength(1);
      // The shape 1.5.27 loads: the command itself, never { matcher, hooks }.
      expect(entries[0]).toEqual({ type: 'command', command: path.join(HOOKS_DIR, 'antigravity', `${script}.sh`), timeout: 10 });
    }
    expect(JSON.stringify(mac)).not.toContain('/old/tars');

    saveAgyHooks('C:\\Program Files\\Tars\\resources\\hooks', 'win32', home());
    const win = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(win[AGY_HOOK_NAME].Stop[0].command).toBe('node "C:/Program Files/Tars/resources/hooks/tars-hook.mjs" antigravity/on-stop');
    expect(JSON.stringify(win[AGY_HOOK_NAME])).not.toContain('.sh');
    expect(win.mine).toEqual(users.mine);

    // Never in agy's settings.json, which it does not read hooks from.
    expect(fs.existsSync(path.join(home(), '.gemini', 'antigravity-cli', 'settings.json'))).toBe(false);
    // A hooks.json that is not JSON is the user's: left as it is.
    fs.writeFileSync(file, '{ not json');
    expect(() => saveAgyHooks(HOOKS_DIR, 'darwin', home())).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
  });

  it('A10. the answer: the model\'s lines of the task\'s time, from agy\'s own transcript', async () => {
    const file = agyTranscriptPath(ID, home());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = (o: Record<string, unknown>) => JSON.stringify({ status: 'DONE', ...o });
    fs.writeFileSync(file, [
      line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-10T08:00:00Z', content: '<USER_REQUEST>\nan earlier task\n</USER_REQUEST>' }),
      line({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T08:00:02Z', content: 'The earlier answer.' }),
      line({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-10T09:00:00Z', content: '<USER_REQUEST>\nreview it\n</USER_REQUEST>' }),
      line({ step_index: 3, source: 'SYSTEM', type: 'ERROR_MESSAGE', created_at: '2026-12-10T09:00:01Z', error: 'API error (attempt 1): refused' }),
      line({ step_index: 3, source: 'SYSTEM', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:02Z', content: 'A step of the system, the longest line of the task by far, which is no reply of the model and never its report.' }),
      line({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:03Z', content: 'Reading the files.' }),
      line({ step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:09Z', model: 'gemini-4-neon', input_tokens: 1034, output_tokens: 63, content: 'Review done: two issues, both in parser.ts, with their fixes.' }),
      'not json',
    ].join('\n'));
    const task = { sessionIds: [ID], projectPath: '/nowhere/project', worktreePath: null, startedAt: Date.parse('2026-12-10T08:59:59Z'), endedAt: Date.parse('2026-12-10T09:00:10Z'), provider: 'antigravity' };
    const answer = await readFinalAnswer(task, home());
    expect(answer).toContain('Review done: two issues, both in parser.ts, with their fixes.');
    expect(answer).not.toContain('earlier answer');
    expect(answer).not.toContain('review it');
    expect(answer).not.toContain('API error');
    expect(answer).not.toContain('A step of the system');
    // The same task as a claude agent's finds nothing: agy's transcript is not under the project.
    expect(await readFinalAnswer({ ...task, provider: 'claude' }, home())).toBeNull();
  });

  it('A10b. a reply in the second the task began is the task\'s; the task before\'s, in that second, is not', async () => {
    const file = agyTranscriptPath(ID, home());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = (o: Record<string, unknown>) => JSON.stringify({ status: 'DONE', ...o });
    fs.writeFileSync(file, [
      line({ source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-10T08:59:59Z', content: '<USER_REQUEST>\nan earlier task\n</USER_REQUEST>' }),
      line({ source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:00Z', content: 'The earlier answer, written in the same second as the next task began, and longer than its own.' }),
      line({ source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-10T09:00:00Z', content: '<USER_REQUEST>\nreview it\n</USER_REQUEST>' }),
      line({ source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-10T09:00:00Z', content: 'Quick: no issue in parser.ts.' }),
    ].join('\n'));
    const task = { sessionIds: [ID], projectPath: '/nowhere/project', worktreePath: null, startedAt: Date.parse('2026-12-10T09:00:00.700Z'), endedAt: Date.parse('2026-12-10T09:00:00.900Z'), provider: 'antigravity' };
    expect(await readFinalAnswer(task, home())).toBe('Quick: no issue in parser.ts.');
  });

  it('A11. the agent\'s identity in the CLI\'s environment, nothing of Claude\'s updater', () => {
    const env = provider().getPtyEnvVars('agent-1', '/p/demo', ['a', 'b']);
    expect(env).toMatchObject({
      CLAUDE_AGENT_ID: 'agent-1', CLAUDE_PROJECT_PATH: '/p/demo', CLAUDE_PROVIDER: 'antigravity',
      DOROTHY_AGENT_ID: 'agent-1', DOROTHY_PROJECT_PATH: '/p/demo', DOROTHY_SKILLS: 'a,b',
    });
    expect(Object.keys(env)).not.toContain('DISABLE_AUTOUPDATER');
  });

  it('A12. its turns end for Tars: it has hooks', () => {
    expect(hasEndOfTurn({ provider: 'antigravity' } as never)).toBe(true);
  });
});
