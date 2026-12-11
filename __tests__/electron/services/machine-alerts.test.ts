import { describe, it, expect } from 'vitest';
import {
  alertStep, alertText, freshAlertState, createMachineAlerts, machineAlertsEveryMs, machineAlertsReader,
  DISK_LEVELS_GB, MEMORY_LEVELS_PCT, SWAP_FAST_MB_PER_MIN, SWAP_CALM_MS,
  type AlertReading, type AlertState, type MachineAlert,
} from '../../../electron/services/machine-alerts';
import { readMachine } from '../../../electron/services/health/machine';

/**
 * The machine's alerts, always on (3.0.0, BAC-643, the owner's decision of 10/12): the disk, the memory and the swap,
 * told to every project's orchestrator at any time, once per crossing of a level, and Tars stops nothing. Until now
 * the disk and the swap were said only during a heavy run (HeavySlot.watch), and the memory never.
 * The plan: ~/.tars/project-files/tars-510d6f6b18/reports/machine-alerts/PLAN.md.
 *
 * How it fails, written before the code (11/12):
 * A1. Said at every pass while the disk stays under a level: nothing remembers what was said.
 * A2. A figure that wavers around a level (9.9, 10.1, 9.9 GB) says it again: no hysteresis. A level is said again
 *     only once the figure went back above it by the margin (2 GB for the disk, 5 points for the memory).
 * A3. Never said again: a disk that recovered past the margin and falls again is not told.
 * A4. A fall across several levels at once (12 to 2.5 GB) gives one alert per level, not one at the lowest.
 * A5. A deeper level after a higher one (10, then 6 GB) is not said, or is taken for the same alert.
 * A6. The memory's levels (10 and 5 % free) and its margin are not the disk's model.
 * A7. The swap: a growth of 1 GB a minute or more is not said; a dip and a new peak within 5 minutes says it again;
 *     5 calm minutes (under 250 MB a minute) and a new peak do not say it again.
 * A8. A figure the system could not give (null) is taken for 0 (an alert) or for a recovery (a rearm); a machine
 *     with no swap (Linux at SwapTotal 0, always 0 used) or none known (Windows, null) is said to swap.
 * A9. The swap's growth read from two readings out of order, or the same reading twice (the shared reading is cached
 *     5 s): a growth made up.
 * A10. The words: the figure, the level, "Tars stops nothing by itself", what to do; the disk's name the floor under
 *     which no agent starts; no em or en dash.
 * A11. Who is told: every project's orchestrator; one mid-turn (not-now) is told at a later pass while the level is
 *     still said; one typed is not told again; none running or none at all is not told, and not started for it, and
 *     the day's list says so; a level rearmed drops what was owed of it; a deeper alert replaces the one owed; no
 *     second note while one is on its way; a delivery held behind a draft does not stop the pass.
 * A12. A read that throws or gives nothing stops the alerts for good, or tells something.
 * A13. The test seams reach a real Tars: the figures from a file only under DOROTHY_E2E and never in a packaged
 *     build; the period 30 s, a test's own only under DOROTHY_E2E and 200 ms at least.
 * A14. A disk that does not answer (a network home whose server is gone): statfs blocks the main process, so the whole
 *     window; or a read is started at every pass, each holding one of libuv's four threads. The disk is read off the
 *     loop, at most one read at a time, given up after its wait, unknown then.
 * And from the Audit's gate of #883 at eba68110d9 (11/12), written before the change:
 * A15. Two callers at once (the slot's reading and the health sample): the second gets the disk unknown at once, and
 *     the slot holds every further run back as unreadable. Both await the read on its way and get its figure; unknown
 *     only past the wait.
 * A16. An alert that reached nobody (every orchestrator asleep, or none) leaves no trace an owner can read after a
 *     night: each alert is written to Tars's log (~/.tars/logs/machine-alerts.log), then whom it reached, whom it did
 *     not and why, and what was owed and dropped (its level rearmed, or a deeper alert said).
 */

const GB = (diskFreeGb: number | null, at = 0): AlertReading => ({ at, diskFreeGb, memFreePct: 50, swapUsedMb: 0 });
const MEM = (memFreePct: number | null, at = 0): AlertReading => ({ at, diskFreeGb: 100, memFreePct, swapUsedMb: 0 });
const SWAP = (swapUsedMb: number | null, at: number): AlertReading => ({ at, diskFreeGb: 100, memFreePct: 50, swapUsedMb });

/** The alerts of a series of readings, from a fresh state. */
function run(readings: AlertReading[], state: AlertState = freshAlertState()): { alerts: MachineAlert[][]; state: AlertState } {
  const alerts: MachineAlert[][] = [];
  for (const r of readings) {
    const step = alertStep(state, r);
    state = step.state;
    alerts.push(step.alerts);
  }
  return { alerts, state };
}
const levels = (alerts: MachineAlert[][]) => alerts.map(a => a.map(x => `${x.signal}:${x.level}`).join(','));

describe('the disk', () => {
  it('A1. said once while it stays under a level', () => {
    expect(levels(run([GB(9.5), GB(9.4), GB(9.3), GB(9.5)]).alerts)).toEqual(['disk:10', '', '', '']);
  });

  it('A2. a figure wavering around the level says nothing more', () => {
    expect(levels(run([GB(9.9), GB(10.1), GB(9.9), GB(11.9), GB(9.8)]).alerts)).toEqual(['disk:10', '', '', '', '']);
  });

  it('A3. said again once it recovered past the margin and fell again', () => {
    expect(levels(run([GB(9.9), GB(12), GB(9.9)]).alerts)).toEqual(['disk:10', '', 'disk:10']);
    // A lower level rearms on its own margin, the levels above it still said.
    expect(levels(run([GB(2.5), GB(5.1), GB(2.9), GB(7.9)]).alerts)).toEqual(['disk:3', '', 'disk:3', '']);
  });

  it('A4. a fall across several levels is one alert, at the lowest', () => {
    const { alerts } = run([GB(12), GB(2.5)]);
    expect(levels(alerts)).toEqual(['', 'disk:3']);
    expect(alerts[1][0].value).toBe(2.5);
  });

  it('A5. a deeper level after a higher one is a new alert', () => {
    expect(levels(run([GB(9), GB(5.8), GB(2.9), GB(2)]).alerts)).toEqual(['disk:10', 'disk:6', 'disk:3', '']);
    expect(DISK_LEVELS_GB).toEqual([10, 6, 3]);
  });

  it('A8. an unknown disk neither alerts nor rearms', () => {
    expect(levels(run([GB(null), GB(9), GB(null), GB(9)]).alerts)).toEqual(['', 'disk:10', '', '']);
  });
});

describe('the memory', () => {
  it('A6. 10 and 5 % free, rearmed 5 points above', () => {
    expect(MEMORY_LEVELS_PCT).toEqual([10, 5]);
    expect(levels(run([MEM(30), MEM(9), MEM(11), MEM(4), MEM(9), MEM(10), MEM(4)]).alerts)).toEqual(['', 'memory:10', '', 'memory:5', '', '', 'memory:5']);
    expect(levels(run([MEM(9), MEM(14.9), MEM(9), MEM(15), MEM(9)]).alerts)).toEqual(['memory:10', '', '', '', 'memory:10']);
  });

  it('A8. an unknown memory neither alerts nor rearms', () => {
    expect(levels(run([MEM(9), MEM(null), MEM(9)]).alerts)).toEqual(['memory:10', '', '']);
  });
});

describe('the swap', () => {
  const MIN = 60_000;

  it('A7. a growth of 1 GB a minute is said, once while it keeps growing', () => {
    expect(SWAP_FAST_MB_PER_MIN).toBe(1000);
    const { alerts } = run([SWAP(0, 0), SWAP(600, 0.5 * MIN), SWAP(1200, MIN), SWAP(2000, 1.5 * MIN)]);
    expect(levels(alerts)).toEqual(['', 'swap:1000', '', '']);
    expect(alerts[1][0].value).toBe(1200);
  });

  it('A7. a dip and a new peak within 5 minutes say nothing more; after 5 calm minutes, a new peak is said', () => {
    expect(SWAP_CALM_MS).toBe(5 * MIN);
    const readings = [SWAP(0, 0), SWAP(600, 0.5 * MIN), SWAP(600, MIN), SWAP(1200, 1.5 * MIN)];
    expect(levels(run(readings).alerts)).toEqual(['', 'swap:1000', '', '']);
    const calm = [SWAP(0, 0), SWAP(600, 0.5 * MIN)];
    for (let t = 1; t <= 6.5; t += 0.5) calm.push(SWAP(600, t * MIN));
    calm.push(SWAP(1200, 7 * MIN));
    const out = levels(run(calm).alerts);
    expect(out[1]).toBe('swap:1000');
    expect(out.slice(2, -1).every(a => a === '')).toBe(true);
    expect(out[out.length - 1]).toBe('swap:1000');
  });

  it('A7. a growth between 250 and 1000 MB a minute is not calm', () => {
    const r = [SWAP(0, 0), SWAP(600, 0.5 * MIN)];
    for (let t = 1; t <= 8; t += 0.5) r.push(SWAP(600 + (t - 0.5) * 300, t * MIN));
    r.push(SWAP(600 + 7.5 * 300 + 600, 8.5 * MIN));
    expect(levels(run(r).alerts).filter(Boolean)).toEqual(['swap:1000']);
  });

  it('A8. no swap (0 used, Linux at SwapTotal 0) and unknown swap (Windows) say nothing', () => {
    expect(levels(run([SWAP(0, 0), SWAP(0, MIN), SWAP(0, 2 * MIN)]).alerts).filter(Boolean)).toEqual([]);
    expect(levels(run([SWAP(null, 0), SWAP(null, MIN)]).alerts).filter(Boolean)).toEqual([]);
    // An unknown reading between two known ones: the growth is read over the whole gap.
    expect(levels(run([SWAP(0, 0), SWAP(null, MIN), SWAP(1500, 2 * MIN)]).alerts).filter(Boolean)).toEqual([]);
    expect(levels(run([SWAP(0, 0), SWAP(null, MIN), SWAP(2500, 2 * MIN)]).alerts).filter(Boolean)).toEqual(['swap:1000']);
  });

  it('A9. the same reading twice, or one out of order, makes no growth', () => {
    expect(levels(run([SWAP(0, MIN), SWAP(5000, MIN)]).alerts).filter(Boolean)).toEqual([]);
    expect(levels(run([SWAP(0, 2 * MIN), SWAP(5000, MIN)]).alerts).filter(Boolean)).toEqual([]);
  });
});

describe('the words', () => {
  it('A10. the figure, the level, what to do, and that Tars stops nothing', () => {
    const disk = alertText({ signal: 'disk', level: 6, value: 5.8 });
    expect(disk).toContain('5.8 GB free');
    expect(disk).toContain('under 6 GB');
    expect(disk).toContain('Tars stops nothing by itself');
    expect(disk).toContain('disk_scan');
    expect(disk).toContain('Under 2 GB Tars starts no agent');
    const memory = alertText({ signal: 'memory', level: 10, value: 8 });
    expect(memory).toContain('8 % free, under 10 %');
    expect(memory).toContain('Tars stops nothing by itself');
    const swap = alertText({ signal: 'swap', level: 1000, value: 1400 });
    expect(swap).toContain('1.4 GB a minute');
    expect(swap).toContain('1 GB a minute');
    expect(swap).toContain('Tars stops nothing by itself');
    expect(alertText({ signal: 'swap', level: 1000, value: 980.4 })).toContain('980 MB a minute');
    for (const text of [disk, memory, swap]) expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});

type Told = { project: string; text: string };

/** The alerts' runner over readings given one by one, and orchestrators that answer as told. */
function runner(answers: Record<string, string | (() => Promise<string>)>) {
  let reading: AlertReading | null = null;
  const told: Told[] = [];
  const logged: string[] = [];
  const alerts = createMachineAlerts({
    log: line => { logged.push(line); },
    read: async () => reading,
    projects: () => Object.keys(answers),
    tell: (project, text) => {
      told.push({ project, text });
      const a = answers[project];
      return typeof a === 'function' ? a() : Promise.resolve(a);
    },
  });
  const pass = async (r: AlertReading | null) => { reading = r; await alerts.pass(); await new Promise(res => setImmediate(res)); };
  return { alerts, told, pass, logged };
}

describe('who is told', () => {
  it('A11. every project\'s orchestrator, once when typed', async () => {
    const { told, pass, alerts } = runner({ '/p/harbor': 'typed', '/p/meridian': 'typed' });
    await pass(GB(9));
    await pass(GB(9));
    expect(told.map(t => t.project)).toEqual(['/p/harbor', '/p/meridian']);
    expect(told[0].text).toContain('under 10 GB');
    const day = alerts.status().alerts;
    expect(day).toHaveLength(1);
    expect(day[0].sentTo).toEqual(["/p/harbor's orchestrator", "/p/meridian's orchestrator"]);
  });

  it('A11. one mid-turn is told at a later pass, while the level is still said', async () => {
    let busy = true;
    const { told, pass } = runner({ '/p/harbor': () => Promise.resolve(busy ? 'not-now' : 'typed') });
    await pass(GB(9));
    await pass(GB(9.5));
    busy = false;
    await pass(GB(9.5));
    await pass(GB(9.5));
    expect(told.map(t => t.project)).toEqual(['/p/harbor', '/p/harbor', '/p/harbor']);
  });

  it('A11. none running, or none at all, is not told again, and the day says why', async () => {
    const { told, pass, alerts } = runner({ '/p/harbor': 'not-running', '/p/meridian': 'no-orchestrator' });
    await pass(GB(9));
    await pass(GB(9));
    expect(told).toHaveLength(2);
    expect(alerts.status().alerts[0].sentTo).toEqual(["/p/harbor's orchestrator: not told (not-running)", "/p/meridian's orchestrator: not told (no-orchestrator)"]);
  });

  it('A11. a rearmed level drops what was owed; a deeper alert replaces it', async () => {
    let answer = 'not-now';
    const { told, pass } = runner({ '/p/harbor': () => Promise.resolve(answer) });
    await pass(GB(9));
    await pass(GB(12.5));
    answer = 'typed';
    await pass(GB(12.5));
    expect(told).toHaveLength(1);
    answer = 'not-now';
    await pass(GB(9));
    await pass(GB(5));
    answer = 'typed';
    await pass(GB(5));
    await pass(GB(5));
    expect(told.map(t => /under (\d+) GB/.exec(t.text)?.[1])).toEqual(['10', '10', '6', '6']);
  });

  it('A11. no second note while one is on its way, and a held one does not stop the pass', async () => {
    let release: (d: string) => void = () => undefined;
    const { told, pass } = runner({ '/p/harbor': () => new Promise<string>(res => { release = res; }) });
    await pass(GB(9));
    await pass(GB(9));
    await pass(GB(9));
    expect(told).toHaveLength(1);
    release('typed');
    await pass(GB(9));
    expect(told).toHaveLength(1);
  });

  it('A16. each alert, whom it reached, whom not and why, and what was dropped, in Tars\'s log', async () => {
    let answer = 'not-now';
    const { pass, logged } = runner({ '/p/harbor': () => Promise.resolve(answer), '/p/meridian': 'not-running' });
    await pass(GB(9));
    expect(logged[0]).toBe('disk under 10 GB (9 GB free), owed to /p/harbor, /p/meridian');
    expect(logged).toContain("disk under 10 GB: /p/meridian's orchestrator not told (not-running)");
    await pass(GB(12.5));
    expect(logged).toContain("disk under 10 GB: /p/harbor's orchestrator not told (dropped: the level rearmed)");
    await pass(GB(9));
    await pass(GB(5));
    expect(logged).toContain("disk under 10 GB: /p/harbor's orchestrator not told (dropped: a deeper alert)");
    answer = 'typed';
    await pass(GB(5));
    expect(logged).toContain("disk under 6 GB: /p/harbor's orchestrator told");
  });

  it('A12. a read that throws or gives nothing tells nothing, and the next pass still works', async () => {
    const told: Told[] = [];
    let n = 0;
    const alerts = createMachineAlerts({
      read: async () => { n++; if (n === 1) throw new Error('vm_stat: gone'); return n === 2 ? null : GB(9); },
      projects: () => ['/p/harbor'],
      tell: (project, text) => { told.push({ project, text }); return Promise.resolve('typed'); },
    });
    await alerts.pass();
    await alerts.pass();
    expect(told).toHaveLength(0);
    await alerts.pass();
    expect(told).toHaveLength(1);
  });
});

describe('the seams', () => {
  it('A13. the period: 30 s, a test\'s own only under DOROTHY_E2E and 200 ms at least', () => {
    expect(machineAlertsEveryMs({})).toBe(30_000);
    expect(machineAlertsEveryMs({ DOROTHY_MACHINE_ALERTS_EVERY_MS: '500' })).toBe(30_000);
    expect(machineAlertsEveryMs({ DOROTHY_E2E: '1', DOROTHY_MACHINE_ALERTS_EVERY_MS: '500' })).toBe(500);
    expect(machineAlertsEveryMs({ DOROTHY_E2E: '1', DOROTHY_MACHINE_ALERTS_EVERY_MS: '50' })).toBe(30_000);
  });

  it('A13. the figures from a file only under DOROTHY_E2E, never in a packaged build', async () => {
    const real = async () => GB(42);
    const files: Record<string, string> = { '/e2e/machine.json': JSON.stringify({ diskFreeGb: 9, memFreePct: 50, swapUsedMb: null }) };
    const readFile = (p: string) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; };
    const env = { DOROTHY_E2E: '1', DOROTHY_E2E_MACHINE_FILE: '/e2e/machine.json' };
    expect((await machineAlertsReader(env, false, real, readFile)())?.diskFreeGb).toBe(9);
    expect((await machineAlertsReader(env, true, real, readFile)())?.diskFreeGb).toBe(42);
    expect((await machineAlertsReader({ DOROTHY_E2E_MACHINE_FILE: '/e2e/machine.json' }, false, real, readFile)())?.diskFreeGb).toBe(42);
    // A file the test has not written yet, or a broken one: no reading, not a made-up one.
    expect(await machineAlertsReader({ ...env, DOROTHY_E2E_MACHINE_FILE: '/e2e/none.json' }, false, real, readFile)()).toBeNull();
    files['/e2e/machine.json'] = '{"diskFreeGb": "nine"';
    expect(await machineAlertsReader(env, false, real, readFile)()).toBeNull();
    files['/e2e/machine.json'] = JSON.stringify({ diskFreeGb: 'nine', memFreePct: 50 });
    expect((await machineAlertsReader(env, false, real, readFile)())).toMatchObject({ diskFreeGb: null, memFreePct: 50, swapUsedMb: null });
  });
});

describe('two callers of the disk at once', () => {
  it('A15. both get the figure of the one read on its way', async () => {
    let calls = 0;
    const statfs = () => { calls++; return new Promise<{ bavail: number; bsize: number }>(res => setTimeout(() => res({ bavail: 7 * 1024 * 1024, bsize: 1024 }), 20)); };
    const [a, b] = await Promise.all([
      readMachine({ platform: 'win32', statfs, diskWaitMs: 2_000 }),
      readMachine({ platform: 'win32', statfs, diskWaitMs: 2_000 }),
    ]);
    expect([a.diskFreeGb, b.diskFreeGb]).toEqual([7, 7]);
    expect(calls).toBe(1);
  });
});

describe('a disk that does not answer', () => {
  it('A14. given up after its wait, and never a second read while the first hangs', async () => {
    let calls = 0;
    let answer: (s: { bavail: number; bsize: number }) => void = () => undefined;
    const statfs = () => { calls++; return new Promise<{ bavail: number; bsize: number }>(res => { answer = res; }); };
    const started = Date.now();
    const first = await readMachine({ platform: 'win32', statfs, diskWaitMs: 50 });
    expect(first.diskFreeGb).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((await readMachine({ platform: 'win32', statfs, diskWaitMs: 50 })).diskFreeGb).toBeNull();
    expect(calls).toBe(1);
    answer({ bavail: 10 * 1024 * 1024, bsize: 1024 });
    await new Promise(res => setImmediate(res));
    expect((await readMachine({ platform: 'win32', statfs: async () => { calls++; return { bavail: 5 * 1024 * 1024, bsize: 1024 }; }, diskWaitMs: 50 })).diskFreeGb).toBe(5);
    expect(calls).toBe(2);
  });
});
