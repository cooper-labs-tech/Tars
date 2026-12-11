import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readTaskCosts, clearTaskCostCache } from '../../../electron/services/task-cost';
import { resetCatalogCache } from '../../../electron/services/model-catalog';
import { agyTranscriptPath } from '../../../electron/services/antigravity';
import { DATA_DIR } from '../../../electron/constants';
import type { TaskRecord } from '../../../electron/services/task-ledger';

/**
 * What a task given to an agent on the Antigravity CLI (agy) cost, read from agy's own transcript,
 * brain/<conversation>/.system_generated/logs/transcript.jsonl (agy 1.5.27, measured: each reply of the model a line
 * `"source":"MODEL","type":"PLANNER_RESPONSE"` with `model`, `input_tokens`, `cache_read_tokens`, `output_tokens`, and
 * `created_at` to the second; `input_tokens` is the prompt less its cached part, `output_tokens` counts the thoughts).
 *
 * How it can fail, written before the code (the owner's "100% fonctionnel dans une team d'agents", 10/12):
 * G1. An agy task reads "not counted": the cost is looked for under ~/.claude/projects only, where agy writes nothing.
 * G2. Its tokens are read wrong: the cached part counted twice (in input and in cache reads), or the thoughts added
 *     on top of an output that already holds them.
 * G3. A reply is counted in the wrong task of the conversation: one from before the task, or one of the task after.
 *     Or one written in the second its task began is left out: agy writes seconds, the ledger milliseconds, so the
 *     reply reads as older than its task (the rule terminal-answer.ts reads the answer by, A10b on #871).
 * G4. Two conversations' replies hide each other: agy numbers its steps from 0 in every conversation, so a key made
 *     of the step alone is the same in two of them.
 * G5. A Gemini model is priced at a Claude rate (the Claude reader's fallback is Sonnet's), or its effort suffix
 *     (`gemini-3.1-pro-low`, `gemini-4-neon-high`) keeps it from its catalogue price; a model the catalogue does not
 *     know is then priced at a guess, when its cost is unknown and its tokens are not.
 * G6. A line that is no reply of the model (the user's prompt, a system error, a tool step), a reply with no tokens,
 *     or a line that is not JSON, is counted, or stops the reading.
 * G7. A conversation still being written is read again whole, and a reply counted twice, or a new one never.
 */

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const CONV_A = '11111111-2222-4333-8444-555555555555';
const CONV_B = '66666666-7777-4888-9999-aaaaaaaaaaaa';
let home: string;

function task(over: Partial<TaskRecord>): TaskRecord {
  return {
    id: 'task-a', agentId: 'agy-1', projectPath: '/work/tars', worktreePath: null, provider: 'antigravity', model: null,
    accountId: null, source: 'agent', requesterAgentId: 'orch-1', parentTaskId: null, text: 'review it',
    startedAt: T0, endedAt: T0 + 60_000, lastAt: T0 + 60_000, outcome: 'completed', turns: 1, sessionIds: [CONV_A],
    ...over,
  };
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A reply of the model as agy 1.5.27 writes it. */
function reply(step: number, atMs: number, input: number, cached: number, output: number, model = 'gemini-4-neon-high') {
  return {
    step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(atMs), model,
    input_tokens: input, cache_read_tokens: cached, output_tokens: output, content: `reply ${step}`,
  };
}

function prompt(step: number, atMs: number) {
  return { step_index: step, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(atMs), content: '<USER_REQUEST>\nreview it\n</USER_REQUEST>' };
}

function write(conversation: string, lines: unknown[], append = false): void {
  const file = agyTranscriptPath(conversation, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = lines.map((l) => typeof l === 'string' ? l : JSON.stringify(l)).join('\n') + '\n';
  if (append) fs.appendFileSync(file, text); else fs.writeFileSync(file, text);
}

/**
 * Gemini 4 Neon at $1 a million tokens in, $2 out, $0.5 cached, so the costs below read as token counts; Gemini 3.1
 * Pro Preview at $10 in; Claude Sonnet at $3 and $15, the rate a Gemini model must never take.
 */
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-agy-cost-'));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'model-catalog.json'), JSON.stringify({
    google: { models: {
      'gemini-4-neon': { id: 'gemini-4-neon', name: 'Gemini 4 Neon', cost: { input: 1, output: 2, cache_read: 0.5 } },
      'gemini-3.1-pro-preview': { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', cost: { input: 10, output: 20, cache_read: 1 } },
    } },
    anthropic: { models: { 'claude-sonnet-5': { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', cost: { input: 3, output: 15, cache_read: 0.3 } } } },
  }));
  resetCatalogCache();
  clearTaskCostCache();
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('what a task given to an agy agent cost', () => {
  it('G1, G2. counted from agy\'s own transcript, its cached part and its thoughts once', async () => {
    write(CONV_A, [prompt(0, T0 + 200), reply(1, T0 + 5_000, 1_000_000, 2_000_000, 500_000)]);

    const cost = (await readTaskCosts([task({})], { homeDir: home })).get('task-a')!;

    expect(cost.from).toBe('transcript');
    expect(cost.tokens).toEqual({ input: 1_000_000, output: 500_000, cacheRead: 2_000_000, cacheWrite: 0 });
    // 1 M in at $1, 0.5 M out at $2, 2 M cached at $0.5.
    expect(cost.costUSD).toBeCloseTo(3, 9);
  });

  it('G3. each reply in the task of the conversation it was written in', async () => {
    write(CONV_A, [
      reply(1, T0 - 30_000, 9_000_000, 0, 0),
      prompt(2, T0 + 100),
      reply(3, T0 + 4_000, 1_000_000, 0, 0),
      prompt(4, T0 + 70_000),
      reply(5, T0 + 75_000, 0, 0, 1_000_000),
    ]);
    const tasks = [task({ id: 'a' }), task({ id: 'b', startedAt: T0 + 70_000, endedAt: T0 + 90_000 })];

    const costs = await readTaskCosts(tasks, { homeDir: home });

    expect(costs.get('a')?.tokens).toEqual({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(costs.get('b')?.tokens).toEqual({ input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 });
  });

  it('G3. a reply written in the second its task began is that task\'s', async () => {
    write(CONV_A, [prompt(0, T0 + 400), reply(1, T0 + 700, 1_000_000, 0, 0)]);

    const cost = (await readTaskCosts([task({ startedAt: T0 + 400 })], { homeDir: home })).get('task-a')!;

    expect(cost.tokens?.input).toBe(1_000_000);
  });

  it('G4. the same step in two conversations is two replies', async () => {
    write(CONV_A, [reply(1, T0 + 5_000, 1_000_000, 0, 0)]);
    write(CONV_B, [reply(1, T0 + 5_000, 1_000_000, 0, 0)]);
    const tasks = [task({ id: 'a' }), task({ id: 'b', agentId: 'agy-2', sessionIds: [CONV_B] })];

    const costs = await readTaskCosts(tasks, { homeDir: home });

    expect(costs.get('a')?.tokens?.input).toBe(1_000_000);
    expect(costs.get('b')?.tokens?.input).toBe(1_000_000);
  });

  it('G5. a Gemini model at its own catalogue price, its effort taken off; one the catalogue lacks at no price', async () => {
    write(CONV_A, [reply(1, T0 + 5_000, 1_000_000, 0, 0, 'gemini-3.1-pro-low')]);
    write(CONV_B, [reply(1, T0 + 5_000, 1_000_000, 0, 0, 'gemini-9-unknown-high')]);
    const tasks = [task({ id: 'a' }), task({ id: 'b', sessionIds: [CONV_B] })];

    const costs = await readTaskCosts(tasks, { homeDir: home });

    expect(costs.get('a')?.costUSD).toBeCloseTo(10, 9);
    expect(costs.get('b')?.tokens?.input).toBe(1_000_000);
    expect(costs.get('b')?.costUSD).toBeNull();
    expect(costs.get('b')?.from).toBe('transcript');
  });

  it('G6. only the model\'s replies with tokens, past a line that is not JSON', async () => {
    write(CONV_A, [
      prompt(0, T0 + 100),
      '{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-10T18:00:0',
      { step_index: 2, source: 'SYSTEM', type: 'ERROR_MESSAGE', status: 'DONE', created_at: iso(T0 + 2_000), error: 'API error', input_tokens: 5_000_000 },
      { step_index: 3, source: 'MODEL', type: 'TOOL_CALL', status: 'DONE', created_at: iso(T0 + 3_000), input_tokens: 5_000_000 },
      { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(T0 + 4_000), model: 'gemini-4-neon-high', content: 'no tokens' },
      reply(5, T0 + 5_000, 1_000_000, 0, 0),
    ]);

    const cost = (await readTaskCosts([task({})], { homeDir: home })).get('task-a')!;

    expect(cost.tokens).toEqual({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  it('G7. a conversation still being written: each reply once, the new one too', async () => {
    write(CONV_A, [prompt(0, T0 + 100), reply(1, T0 + 5_000, 1_000_000, 0, 0)]);
    expect((await readTaskCosts([task({})], { homeDir: home })).get('task-a')?.tokens?.input).toBe(1_000_000);

    write(CONV_A, [reply(2, T0 + 9_000, 2_000_000, 0, 0)], true);

    expect((await readTaskCosts([task({})], { homeDir: home })).get('task-a')?.tokens?.input).toBe(3_000_000);
  });

  it('a claude task beside it is read as before', async () => {
    const claudeTask = task({ id: 'c', provider: 'claude', sessionIds: ['sess-1'] });
    const dir = path.join(home, '.claude', 'projects', '-work-tars');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'sess-1.jsonl'), JSON.stringify({
      type: 'assistant', requestId: 'r1', timestamp: new Date(T0 + 1_000).toISOString(),
      message: { id: 'm1', model: 'claude-sonnet-5', usage: { input_tokens: 1_000_000, output_tokens: 0 } },
    }) + '\n');
    write(CONV_A, [reply(1, T0 + 5_000, 1_000_000, 0, 0)]);

    const costs = await readTaskCosts([claudeTask, task({ id: 'a' })], { homeDir: home });

    expect(costs.get('c')?.costUSD).toBeCloseTo(3, 9);
    expect(costs.get('a')?.costUSD).toBeCloseTo(1, 9);
  });
});
