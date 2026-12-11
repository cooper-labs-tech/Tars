import { execFile } from 'child_process';

/**
 * The models the account agy is signed in with runs (BAC-701).
 *
 * Measured on the owner's real, signed-in agy 1.5.28 on 2026-12-11: a personal account runs Gemini 4 Hydrogen alone,
 * and agy refuses any other slug at its start ("invalid model selection ... not recognized", exit 1), so an agent
 * given one never started, and a task delegated to it waited. `agy models` prints the account's list, one
 * `slug<TAB>name` line per model (a spinner on stderr), in about 2 s: it asks Google's server, so the list is kept,
 * TTL_MS for a list, FAILED_TTL_MS for a failure. With an API key `agy models` refuses ("Please sign in"): the list is
 * then unknown, and any model goes, as before.
 *
 * Read by the window (models:list), by a launch (the provider's prepareLaunch, then buildInteractiveCommand drops a
 * refused model, the agent told why through onAgyModelRefused) and by update_agent, which refuses one.
 */
export type AgyModel = { id: string; name: string };

const TTL_MS = 10 * 60_000;
const FAILED_TTL_MS = 60_000;
const RUN_TIMEOUT_MS = 15_000;
/** A slug as agy prints it: what `--model` takes (antigravity.ts AGY_MODEL_ID is the stricter check at launch). */
const LINE = /^([a-z0-9][a-z0-9.-]*)\t(.+)$/;

let cache: { at: number; models: AgyModel[] } | undefined;
let refusedListener: ((agentId: string, sentence: string) => void) | undefined;

/** `agy models`' stdout, read: a model per `slug<TAB>name` line, nothing else. */
export function parseAgyModels(text: string): AgyModel[] {
  return text.split(/\r?\n/).map((line) => LINE.exec(line.trim())).filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ id: m[1], name: m[2].trim() }));
}

function runModels(binaryPath: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    try {
      execFile(binaryPath, ['models'], {
        timeout: RUN_TIMEOUT_MS, encoding: 'utf8', windowsHide: true,
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      }, (error, stdout) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      });
    } catch {
      resolve({ code: 1, stdout: '' });
    }
  });
}

/** The account's models, from the cache while it holds, else from `agy models`; [] when agy cannot say. */
export async function agyAccountModels(binaryPath: string, deps: { now?: () => number } = {}): Promise<AgyModel[]> {
  const now = (deps.now ?? Date.now)();
  if (cache && now - cache.at < (cache.models.length ? TTL_MS : FAILED_TTL_MS)) return cache.models;
  const { code, stdout } = await runModels(binaryPath);
  const models = code === 0 ? parseAgyModels(stdout) : [];
  cache = { at: now, models };
  return models;
}

/**
 * Why `model` is not one the account runs, in a sentence, or undefined: no model, agy's own choice, a model the
 * account runs, or a list that is unknown (never read, or agy could not say).
 */
export function agyModelRefusal(model: string | undefined): string | undefined {
  if (!model || model === 'default') return undefined;
  const known = cache?.models;
  if (!known?.length || known.some((m) => m.id === model)) return undefined;
  return `the model ${model} is not one this agy account runs (it runs ${known.map((m) => m.id).join(', ')}), so agy starts on its own choice`;
}

/** Told when a launch drops a refused model (agent-manager writes it into the agent's output). */
export function onAgyModelRefused(listener: ((agentId: string, sentence: string) => void) | undefined): void {
  refusedListener = listener;
}

/** A launch dropped `model` for this agent: said in Tars's log, and to the listener. */
export function noteAgyModelRefused(agentId: string | undefined, sentence: string): void {
  console.warn(`[agy] ${agentId ?? 'an agent'}: ${sentence}`);
  if (agentId) {
    try {
      refusedListener?.(agentId, sentence);
    } catch (err) {
      console.warn('[agy] the refused model could not be told:', err instanceof Error ? err.message : err);
    }
  }
}

/** For tests: the list forgotten. */
export function resetAgyModels(): void {
  cache = undefined;
}
