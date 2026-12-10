import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import type { AgentPermissionMode } from '../types';
import { updateSharedJsonSync } from '../utils/shared-file';
import { nodeHookCommand, usesNodeHooks } from '../utils/hook-command';
import { priceFor } from './model-catalog';
import type { Pricing, UsageLine } from './transcript-usage';

/**
 * Google's Antigravity CLI, the binary `agy`, as a CLI of Tars's (2.0.7). What
 * Tars relies on, measured on 2026-12-10 with agy 1.5.27 in an isolated home,
 * its turns run against a local stand-in of the Gemini API with a placeholder
 * key (the project's reports/antigravity/MEASURE.md), and read in Google's docs
 * (antigravity.google/docs):
 *
 * - Its files live under ~/.gemini, beside the Gemini CLI's, none of them
 *   shared: settings in antigravity-cli/settings.json, MCP servers in
 *   config/mcp_config.json, hooks in config/hooks.json, and each conversation
 *   under antigravity-cli/brain/<conversation id>/. No variable moves them.
 * - A conversation is a UUID, continued by `--conversation <id>` under the
 *   same id (it has no fork), and its transcript is
 *   brain/<id>/.system_generated/logs/transcript.jsonl: one JSON step a line,
 *   the model's replies `"source":"MODEL","type":"PLANNER_RESPONSE"` with their
 *   `content`, `created_at` and tokens.
 * - Its hooks are named: the top level of hooks.json is a table of names, each
 *   a table of events whose entries are the commands themselves
 *   (`{type, command, timeout}`). The docs' `{matcher, hooks: [...]}` entry was
 *   refused by 1.5.27 ("command hook must specify 'command'"), and an event
 *   table at the top level too. A hook gets camelCase JSON on its stdin
 *   (`conversationId`, `transcriptPath`, `invocationNum`, `lastUserInput`...)
 *   and the CLI's own environment, the agent's identity and token included.
 */

export const ANTIGRAVITY_PROVIDER_ID = 'antigravity' as const;

/** The name Tars's hooks have in hooks.json. Every other name is the user's, or another app's, and stays. */
export const AGY_HOOK_NAME = 'tars';

/** A conversation id, as agy names them: a UUID and nothing else, since it reaches a command line. */
export const AGY_CONVERSATION_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * A model as `--model` takes it from Tars: a slug (`gemini-4-neon`, `gemini-4-neon-high`, `gemini-3.8-flash-medium`,
 * all measured). agy takes its labels too ("Gemini 4 Carbon (High)"), which Tars does not write: a space or a
 * bracket is not a slug.
 */
export const AGY_MODEL_ID = /^[a-z0-9][a-z0-9._-]*$/i;

/** ~/.gemini, where agy keeps everything it has. */
export function agyGeminiDir(home = os.homedir()): string {
  return path.join(home, '.gemini');
}

/** agy's own folder: its settings, logs, conversations and transcripts. */
export function agyCliDir(home = os.homedir()): string {
  return path.join(agyGeminiDir(home), 'antigravity-cli');
}

/** The MCP servers every agy session starts with (`agy mcp add` writes here; measured). */
export function agyMcpConfigPath(home = os.homedir()): string {
  return path.join(agyGeminiDir(home), 'config', 'mcp_config.json');
}

/** The hooks every agy session runs (a workspace's .agents/hooks.json loads only once the folder is trusted). */
export function agyHooksPath(home = os.homedir()): string {
  return path.join(agyGeminiDir(home), 'config', 'hooks.json');
}

/** A conversation's transcript. */
export function agyTranscriptPath(conversationId: string, home = os.homedir()): string {
  return path.join(agyCliDir(home), 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

/**
 * An agent's permission mode as agy's own:
 * - plan: `--mode plan`, which researches and plans before it changes anything;
 * - auto: `--mode auto`, agy's auto, as Claude Code's: it approves workspace
 *   edits, runs commands in its terminal sandbox and asks before what it cannot
 *   undo (where the sandbox is not available, agy starts in its default mode);
 * - bypass: `--dangerously-skip-permissions`, every tool call approved;
 * - normal, or none: agy's default mode, which asks before file edits. It has
 *   no `--mode` value (1.5.27 warns on `--mode default` and goes on), and with
 *   no agentMode set agy 1.5.7 and later start in auto, so it is asked for as a
 *   setting of this session only: `--settings '{"agentMode":""}'`, which agy
 *   validates (measured: `"agentMode":"bogus"` is refused, exit 1).
 */
export function agyModeArgs(mode: AgentPermissionMode | undefined): string[] {
  if (mode === 'plan') return ['--mode', 'plan'];
  if (mode === 'auto') return ['--mode', 'auto'];
  if (mode === 'bypass') return ['--dangerously-skip-permissions'];
  return ['--settings', JSON.stringify({ agentMode: '' })];
}

type McpEntry = { command?: unknown; args?: unknown };

/** The servers in agy's MCP config, read only; a file missing or not JSON has none. */
export function agyMcpServers(home = os.homedir()): Record<string, McpEntry> {
  try {
    const config = JSON.parse(fs.readFileSync(agyMcpConfigPath(home), 'utf-8')) as { mcpServers?: unknown };
    return config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers as Record<string, McpEntry> : {};
  } catch {
    return {};
  }
}

/** Each event Tars hears from agy, and the script of Tars's that hears it (hooks/antigravity/). */
const AGY_HOOKS: ReadonlyArray<{ event: string; script: string }> = [
  // A conversation's first prompt: its id, which owns the agent from then on (not sent on a resume, measured).
  { event: 'SessionStart', script: 'session-start' },
  // Each model call; the script speaks for the first of a turn (invocationNum 0), the turn's start.
  { event: 'PreInvocation', script: 'turn-start' },
  // The turn's end.
  { event: 'Stop', script: 'on-stop' },
];

/** How long agy gives a hook, in seconds (its default is 30; Tars's posts give up after 3 s each). */
const AGY_HOOK_TIMEOUT_S = 10;

type AgyHookCommand = { type: 'command'; command: string; timeout: number };

/** Tars's named hook: on win32 the Node runner, which runs there; on macOS and Linux the .sh (utils/hook-command.ts). */
export function agyHookTable(hooksDir: string, platform: NodeJS.Platform = process.platform): Record<string, AgyHookCommand[]> {
  const table: Record<string, AgyHookCommand[]> = {};
  for (const { event, script } of AGY_HOOKS) {
    const command = usesNodeHooks(platform)
      ? nodeHookCommand(path.join(hooksDir, 'tars-hook.mjs'), `antigravity/${script}`)
      : path.join(hooksDir, 'antigravity', `${script}.sh`);
    table[event] = [{ type: 'command', command, timeout: AGY_HOOK_TIMEOUT_S }];
  }
  return table;
}

/**
 * Writes Tars's hooks into agy's hooks.json, under their own name, replacing
 * whatever an older Tars wrote there, and leaving every other name as it is.
 * A file that is not JSON is the user's to mend: left untouched, and said.
 */
export function saveAgyHooks(hooksDir: string, platform: NodeJS.Platform = process.platform, home = os.homedir()): void {
  const file = agyHooksPath(home);
  const table = agyHookTable(hooksDir, platform);
  const outcome = updateSharedJsonSync<Record<string, unknown>>(file, current => ({ ...current, [AGY_HOOK_NAME]: table }));
  if (outcome === 'unreadable') throw new Error(`${file} is not valid JSON: left untouched, Tars's hooks not written`);
  if (outcome === 'busy') throw new Error(`${file} kept changing: Tars's hooks not written`);
}

/**
 * One transcript line as what terminal-answer.ts reads a task's answer from: a
 * prompt (`USER_INPUT`), or a reply of the model's (`MODEL`, `PLANNER_RESPONSE`)
 * with its text; null for anything else (a system error, a tool step, a line
 * that is not JSON). `at` is to the second: agy writes `created_at` so.
 */
export function agyStep(line: string): { kind: 'prompt'; at: number } | { kind: 'reply'; at: number; text: string } | null {
  if (!line.includes('USER_INPUT') && !line.includes('PLANNER_RESPONSE')) return null;
  let step: { source?: unknown; type?: unknown; created_at?: unknown; content?: unknown };
  try {
    step = JSON.parse(line);
  } catch {
    return null;
  }
  const at = Date.parse(String(step.created_at ?? ''));
  if (!Number.isFinite(at)) return null;
  if (step.type === 'USER_INPUT') return { kind: 'prompt', at };
  if (step.source !== 'MODEL' || step.type !== 'PLANNER_RESPONSE' || typeof step.content !== 'string' || !step.content.trim()) return null;
  return { kind: 'reply', at, text: step.content };
}

/**
 * One transcript line as what task-cost.ts counts: a reply of the model's with
 * its tokens, null for anything else. agy 1.5.27 writes them on the reply's own
 * line (measured): `input_tokens` is the prompt less its cached part,
 * `cache_read_tokens` the cached part, `output_tokens` the answer with its
 * thoughts, so each is taken as it is, nothing added. agy numbers its steps
 * from 0 in every conversation: the key carries the conversation, or two of
 * them would hide each other's replies. `created_at` is to the second, so a
 * reply written in the second a queued task began reads as the task before's.
 */
export function agyUsageLine(line: string, conversationId: string): UsageLine | null {
  if (!line.includes('PLANNER_RESPONSE')) return null;
  let step: Record<string, unknown>;
  try {
    step = JSON.parse(line);
  } catch {
    return null;
  }
  if (!step || step.source !== 'MODEL' || step.type !== 'PLANNER_RESPONSE') return null;
  const model = step.model;
  // A model name becomes an object key downstream: the three that would reach Object.prototype are dropped.
  if (typeof model !== 'string' || !model || model === '__proto__' || model === 'constructor' || model === 'prototype') return null;
  const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const input = count(step.input_tokens);
  const cacheRead = count(step.cache_read_tokens);
  const output = count(step.output_tokens);
  if (input === null && cacheRead === null && output === null) return null;
  return {
    key: `${conversationId}:${String(step.step_index ?? step.created_at ?? '')}`,
    model,
    timestamp: typeof step.created_at === 'string' ? step.created_at : null,
    counts: { input: input ?? 0, output: output ?? 0, cacheRead: cacheRead ?? 0, cacheWrite: 0, write1h: 0, write5m: 0, searches: 0 },
  };
}

/** The effort agy names in a slug (`gemini-4-neon-high`, `gemini-3.1-pro-low`): not part of the model's price. */
const AGY_EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)$/i;

/**
 * A reply's price, from the model catalogue's Google entry (models.dev), its effort taken off the slug; null when
 * the catalogue does not know the model. Never Claude's fallback rate (transcript-usage.ts pricingFor), which would
 * price a Gemini model as Sonnet: an unknown price is said to be unknown.
 */
export function agyPricing(model: string): Pricing | null {
  const live = priceFor(model.replace(AGY_EFFORT_SUFFIX, ''), 'gemini');
  if (!live || typeof live.input !== 'number' || typeof live.output !== 'number') return null;
  // A cached read at the input's rate when the catalogue gives none: agy reports no cache writes.
  const cacheRead = live.cache_read ?? live.input;
  return { input: live.input, output: live.output, cacheRead, cache5m: live.input, cache1h: live.input };
}
