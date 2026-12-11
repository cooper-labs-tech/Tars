import * as fs from 'fs';
import { DISK_ALERTS_GB, SWAP_FAST_MB_PER_MIN as SLOT_SWAP_FAST } from './heavy-slot';
import { swapGrowthPerMin } from './health/machine';
import { LAUNCH_MIN_FREE_BYTES } from '../core/disk-space';

/**
 * The machine's alerts, always on (3.0.0, BAC-643, the owner's decision of 10/12): the disk, the memory and the swap,
 * told to every project's orchestrator at any time, once per crossing of a level, and Tars stops nothing. Until then
 * the disk and the swap were said only during a heavy run (heavy-slot.ts watch), which still says them, naming the
 * run, to its holder; and the memory never. The plan: reports/machine-alerts/PLAN.md in the project's folder.
 *
 * - The disk: GB free on the home folder's volume (~/.tars, ~/.claude, the worktrees), at the slot's 10, 6 and 3 GB;
 *   a level is said again once the disk went back 2 GB above it. A project on another volume is not watched.
 * - The memory: the share free (memory_pressure on macOS, MemAvailable on Linux, os.freemem on Windows) at 10 and 5 %;
 *   said again once 5 points above.
 * - The swap: its growth between two passes, said at the slot's 1 GB a minute, and again only after 5 calm minutes
 *   (under 250 MB a minute). Not its size: macOS grows its swap files as it needs them, Linux often has none. Unknown
 *   on Windows: nothing is said of it there.
 * A figure the system could not give is neither an alert nor a recovery. Nothing says a recovery to the orchestrators.
 *
 * Read from the slot's shared reading (heavy-slot-runtime.ts machineNow, 5 s cache) every 30 s. An alert is owed to
 * each project's orchestrator until it is typed (tellOrchestratorAsTars: only into a CLI that runs, never mid-turn,
 * never started for it); one mid-turn is given at a later pass, while its level is still said.
 */

export type AlertSignal = 'disk' | 'memory' | 'swap';

export interface AlertReading {
  /** When the figures were read, in ms. */
  at: number;
  diskFreeGb: number | null;
  memFreePct: number | null;
  swapUsedMb: number | null;
}

export interface MachineAlert {
  signal: AlertSignal;
  /** The level crossed: GB, % free, or MB a minute. */
  level: number;
  /** The figure that crossed it. */
  value: number;
}

export interface AlertState {
  /** The levels said and not yet rearmed. */
  disk: number[];
  memory: number[];
  swap: { said: boolean; calmSince: number | null; previous?: { at: number; swapUsedMb: number } };
}

export const DISK_LEVELS_GB: readonly number[] = DISK_ALERTS_GB;
export const DISK_MARGIN_GB = 2;
export const MEMORY_LEVELS_PCT: readonly number[] = [10, 5];
export const MEMORY_MARGIN_PCT = 5;
export const SWAP_FAST_MB_PER_MIN = SLOT_SWAP_FAST;
export const SWAP_CALM_MB_PER_MIN = 250;
export const SWAP_CALM_MS = 5 * 60_000;
const EVERY_MS = 30_000;

export function freshAlertState(): AlertState {
  return { disk: [], memory: [], swap: { said: false, calmSince: null } };
}

/** A figure falling under levels: rearmed above level + margin, said once on crossing, one alert at the lowest crossed. */
function under(said: number[], value: number | null, levels: readonly number[], margin: number): { said: number[]; crossed: number | null } {
  if (value === null) return { said, crossed: null };
  const kept = said.filter(l => value < l + margin);
  const crossed = levels.filter(l => value < l && !kept.includes(l));
  return { said: [...kept, ...crossed], crossed: crossed.length ? Math.min(...crossed) : null };
}

/** One reading's step: the new state and the alerts it says. Pure. */
export function alertStep(state: AlertState, r: AlertReading): { state: AlertState; alerts: MachineAlert[] } {
  const alerts: MachineAlert[] = [];
  const disk = under(state.disk, r.diskFreeGb, DISK_LEVELS_GB, DISK_MARGIN_GB);
  if (disk.crossed !== null) alerts.push({ signal: 'disk', level: disk.crossed, value: r.diskFreeGb! });
  const memory = under(state.memory, r.memFreePct, MEMORY_LEVELS_PCT, MEMORY_MARGIN_PCT);
  if (memory.crossed !== null) alerts.push({ signal: 'memory', level: memory.crossed, value: r.memFreePct! });

  let swap = state.swap;
  if (r.swapUsedMb !== null) {
    const growth = swapGrowthPerMin(swap.previous, { at: r.at, swapUsedMb: r.swapUsedMb });
    // A reading no later than the last one (the shared reading, cached) leaves the previous one where it was.
    const previous = !swap.previous || r.at > swap.previous.at ? { at: r.at, swapUsedMb: r.swapUsedMb } : swap.previous;
    swap = { ...swap, previous };
    if (growth !== null) {
      if (!swap.said && growth >= SWAP_FAST_MB_PER_MIN) {
        swap = { ...swap, said: true, calmSince: null };
        alerts.push({ signal: 'swap', level: SWAP_FAST_MB_PER_MIN, value: growth });
      } else if (swap.said && growth < SWAP_CALM_MB_PER_MIN) {
        const calmSince = swap.calmSince ?? r.at;
        swap = r.at - calmSince >= SWAP_CALM_MS ? { ...swap, said: false, calmSince: null } : { ...swap, calmSince };
      } else if (swap.said) {
        swap = { ...swap, calmSince: null };
      }
    }
  }
  return { state: { disk: disk.said, memory: memory.said, swap }, alerts };
}

/** Whether an alert's level is still said: what is owed of it is given, else dropped. */
function stillSaid(state: AlertState, a: MachineAlert): boolean {
  if (a.signal === 'swap') return state.swap.said;
  return state[a.signal].includes(a.level);
}

const num = (n: number) => String(Math.round(n * 10) / 10);
/** MB a minute as said: 1.4 GB, 980 MB (the slot's 1000 MB is its "1 GB"). */
const perMinute = (mb: number) => (mb >= 1000 ? `${num(mb / 1000)} GB a minute` : `${Math.round(mb)} MB a minute`);
const STOPS_NOTHING = 'Tars stops nothing by itself';

/** What the orchestrators are told. */
export function alertText(a: MachineAlert): string {
  if (a.signal === 'disk') {
    const floor = num(LAUNCH_MIN_FREE_BYTES / 1024 ** 3);
    return `The machine's disk is filling: ${num(a.value)} GB free on the disk of the home folder, under ${num(a.level)} GB. ${STOPS_NOTHING}: free space (old worktrees, node_modules, build output; disk_scan lists the largest folders) or hold the heavy runs. Under ${floor} GB Tars starts no agent.`;
  }
  if (a.signal === 'memory') {
    return `The machine's memory is nearly full: ${Math.round(a.value)} % free, under ${num(a.level)} %. ${STOPS_NOTHING}: the agents, dev servers and runs of your project are yours to pause or stop.`;
  }
  return `The machine is swapping fast: the swap grew by ${perMinute(a.value)} (the alert is at ${perMinute(a.level)}). ${STOPS_NOTHING}: the agents, dev servers and runs of your project are yours to pause or stop.`;
}

export interface MachineAlertEntry {
  at: string;
  signal: AlertSignal;
  level: number;
  value: number;
  text: string;
  /** Whom it reached: each project's orchestrator, or why not. */
  sentTo: string[];
}

export interface MachineAlertsStatus {
  /** The levels said now, not yet rearmed: the lowest disk and memory level, and whether the swap is. */
  said: { diskGb: number | null; memoryPct: number | null; swap: boolean };
  /** Since local midnight, oldest first. */
  alerts: MachineAlertEntry[];
}

export interface MachineAlertsDeps {
  /** The machine's figures, or null when they could not be read. */
  read: () => Promise<AlertReading | null>;
  /** Every project with an agent in the fleet. */
  projects: () => string[];
  /** Tars's note to the project's orchestrator (kanban-routes.ts tellOrchestratorAsTars): 'typed', or why not. */
  tell: (projectPath: string, text: string) => Promise<string>;
  /**
   * Tars's log (~/.tars/logs/machine-alerts.log in the app): each alert, whom it reached, whom not and why. Until the
   * window shows them, what an owner can read after a night of alerts nobody heard (the Audit's gate of #883).
   */
  log?: (line: string) => void;
}

type Owed = { project: string; alert: MachineAlert; entry: MachineAlertEntry };

/** An alert as the log names it: `disk under 6 GB`, and with its figure, `(5.5 GB free)`. */
function logHead(a: MachineAlert): { head: string; figure: string } {
  if (a.signal === 'disk') return { head: `disk under ${num(a.level)} GB`, figure: `${num(a.value)} GB free` };
  if (a.signal === 'memory') return { head: `memory under ${num(a.level)} %`, figure: `${Math.round(a.value)} % free` };
  return { head: `swap over ${perMinute(a.level)}`, figure: perMinute(a.value) };
}

export function createMachineAlerts(deps: MachineAlertsDeps): { pass(): Promise<void>; status(): MachineAlertsStatus } {
  let state = freshAlertState();
  const owed = new Map<string, Owed>();
  const onTheWay = new Set<string>();
  const day: MachineAlertEntry[] = [];
  let unreadSaid = false;
  const log = deps.log ?? ((line: string) => console.log(`[machine-alerts] ${line}`));
  /** Whom it reached, or why not: on the day's list and in the log. */
  const said = (o: Owed, outcome: string) => {
    const to = `${o.project}'s orchestrator`;
    o.entry.sentTo.push(outcome === 'told' ? to : `${to}: ${outcome}`);
    log(`${logHead(o.alert).head}: ${to} ${outcome}`);
  };
  const drop = (key: string, why: string) => {
    const o = owed.get(key);
    if (!o) return;
    owed.delete(key);
    // One on its way says its own outcome when it comes back (give).
    if (!onTheWay.has(key)) said(o, `not told (dropped: ${why})`);
  };

  const give = (key: string, o: Owed) => {
    onTheWay.add(key);
    deps.tell(o.project, o.entry.text).catch(() => 'failed').then(delivery => {
      onTheWay.delete(key);
      const still = owed.get(key) === o;
      if (delivery === 'not-now' || delivery === 'failed') {
        if (!still) said(o, `not told (${delivery}, then dropped)`);
        return;
      }
      if (still) owed.delete(key);
      said(o, delivery === 'typed' ? 'told' : `not told (${delivery})`);
    });
  };

  return {
    async pass() {
      let reading: AlertReading | null = null;
      try {
        reading = await deps.read();
      } catch (err) {
        if (!unreadSaid) console.warn('[machine-alerts] the machine could not be read:', (err as Error).message);
        unreadSaid = true;
      }
      if (reading) {
        unreadSaid = false;
        const step = alertStep(state, reading);
        state = step.state;
        for (const alert of step.alerts) {
          const entry: MachineAlertEntry = { at: new Date().toISOString(), ...alert, text: alertText(alert), sentTo: [] };
          day.push(entry);
          const projects = [...new Set(deps.projects())];
          const { head, figure } = logHead(alert);
          log(`${head} (${figure}), owed to ${projects.length ? projects.join(', ') : 'no project'}`);
          // A deeper alert replaces the one still owed of the same signal.
          for (const project of projects) {
            const key = `${project}\0${alert.signal}`;
            drop(key, 'a deeper alert');
            owed.set(key, { project, alert, entry });
          }
        }
        for (const [key, o] of owed) if (!stillSaid(state, o.alert)) drop(key, 'the level rearmed');
      }
      for (const [key, o] of owed) if (!onTheWay.has(key)) give(key, o);
    },
    status() {
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      while (day.length && Date.parse(day[0].at) < midnight.getTime()) day.shift();
      const lowest = (l: number[]) => (l.length ? Math.min(...l) : null);
      return { said: { diskGb: lowest(state.disk), memoryPct: lowest(state.memory), swap: state.swap.said }, alerts: day.map(e => ({ ...e, sentTo: [...e.sentTo] })) };
    },
  };
}

let running: { pass(): Promise<void>; status(): MachineAlertsStatus } | undefined;

/** A pass every `everyMs`, one at a time; the timer never holds the app open. */
export function startMachineAlerts(everyMs: number, deps: MachineAlertsDeps): { stop(): void } {
  const alerts = createMachineAlerts(deps);
  running = alerts;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    alerts.pass().catch(err => console.warn('[machine-alerts] a pass failed:', err)).finally(() => { busy = false; });
  }, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/** The present state and the day's alerts: what the window (once its frame is drawn) and BAC-639 read. */
export function machineAlertsStatus(): MachineAlertsStatus | null {
  return running?.status() ?? null;
}

type Env = Record<string, string | undefined>;

/** Every 30 s; a test's own period only under DOROTHY_E2E, 200 ms at least. */
export function machineAlertsEveryMs(env: Env): number {
  const asked = Number(env.DOROTHY_MACHINE_ALERTS_EVERY_MS);
  return env.DOROTHY_E2E === '1' && Number.isFinite(asked) && asked >= 200 ? asked : EVERY_MS;
}

/**
 * The figures the alerts read: the machine's, or under DOROTHY_E2E only and never in a packaged build, a file the test
 * writes (DOROTHY_E2E_MACHINE_FILE), since a test cannot fill a real disk or memory. A file not there or broken is no
 * reading; a field that is not a number is unknown.
 */
export function machineAlertsReader(
  env: Env, isPackaged: boolean, real: () => Promise<AlertReading | null>,
  readFile: (p: string) => string = p => fs.readFileSync(p, 'utf8'),
): () => Promise<AlertReading | null> {
  const file = env.DOROTHY_E2E_MACHINE_FILE;
  if (env.DOROTHY_E2E !== '1' || isPackaged || !file) return real;
  return async () => {
    let figures: unknown;
    try {
      figures = JSON.parse(readFile(file));
    } catch {
      return null;
    }
    if (!figures || typeof figures !== 'object') return null;
    const f = figures as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return { at: Date.now(), diskFreeGb: n(f.diskFreeGb), memFreePct: n(f.memFreePct), swapUsedMb: n(f.swapUsedMb) };
  };
}
