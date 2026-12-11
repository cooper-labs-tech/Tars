import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { launchSandboxed, recordValues, removeHome, writeNodeCli } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The machine's alerts, always on (3.0.0, BAC-643): the disk, the memory and the swap told to every project's
 * orchestrator at any time, once per crossing of a level, outside any heavy run, and Tars stops nothing. A test cannot
 * fill a real disk or memory: the figures are read from a file this spec writes (DOROTHY_E2E_MACHINE_FILE, under
 * DOROTHY_E2E only, never in a packaged build), every 300 ms (DOROTHY_MACHINE_ALERTS_EVERY_MS). Everything else is the
 * real app: the pass, the hysteresis, the note typed as Tars into an orchestrator running a stand-in CLI that logs
 * what is typed into it (memory-guard.spec.ts's).
 *
 * How it can fail, written before the run:
 * 1. Nothing is told outside a heavy run (main, 2a1e39ae1e: the slot's watch only);
 * 2. said again while the disk wavers around the level (9.8, 10.5, 11.9, 9.5 GB): no hysteresis;
 * 3. never said again once the disk recovered past the margin (12.5 GB) and fell back under;
 * 4. a deeper level (6 GB) not said;
 * 5. a figure the machine could not give (null) taken for a recovery: the disk back at 5.5 GB said again;
 * 6. the memory (8 % free) not said;
 * 7. the swap growing fast not said, or said at every pass while it keeps growing;
 * 8. a note that does not say Tars stops nothing.
 * Red on main 2a1e39ae1e: no note at all. Skipped on Windows, where the stand-in orchestrator starts through ConPTY
 * (the unit, machine-alerts.test.ts, holds every rule on every platform). The artefact: values.json (each note typed,
 * with the figures written before it), and the app's trace with E2E_TRACE=on.
 */

test.skip(process.platform === 'win32', 'the stand-in orchestrator starts through ConPTY there; the rules are held by the unit on every platform');

test('the machine\'s disk, memory and swap are told to the orchestrator once per level crossed, outside any heavy run', async () => {
  test.setTimeout(240_000);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-machine-alerts-')));
  const project = path.join(home, 'projects', 'harbor');
  fs.mkdirSync(project, { recursive: true });
  const dir = path.join(home, '.tars');
  fs.mkdirSync(dir, { recursive: true });
  const figures = path.join(home, 'machine.json');
  const write = (f: { diskFreeGb: number | null; memFreePct: number | null; swapUsedMb: number | null }) => fs.writeFileSync(figures, JSON.stringify(f));
  let machine = { diskFreeGb: 50 as number | null, memFreePct: 50 as number | null, swapUsedMb: 0 as number | null };
  write(machine);
  const typed = path.join(home, 'typed.jsonl');
  const ready = path.join(home, 'ready');
  // A claude that registers its session, logs every write into its terminal, and says a turn began when a line is
  // submitted and ended a moment later: a note from Tars is typed only into an orchestrator at rest.
  const cli = writeNodeCli(path.join(home, 'cli-orchestrator.cjs'), [
    "const fs = require('fs');",
    "if (process.argv.includes('--version')) { console.log('2.1.312 (Claude Code)'); process.exit(0); }",
    "const session = require('crypto').randomUUID();",
    "const post = body => fetch(process.env.CLAUDE_MGR_API_URL + '/api/hooks/status', {",
    "  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.CLAUDE_MGR_API_TOKEN },",
    "  body: JSON.stringify({ agent_id: process.env.CLAUDE_AGENT_ID, session_id: session, ...body }),",
    "}).catch(() => {});",
    'let pasting = false;',
    'process.stdin.on(\'data\', b => {',
    `  fs.appendFileSync(${JSON.stringify(typed)}, JSON.stringify(b.toString('utf8')) + '\\n');`,
    '  let enter = false;',
    "  for (const piece of b.toString('utf8').split(/(\\x1b\\[20[01]~)/)) {",
    "    if (piece === '\\x1b[200~') pasting = true;",
    "    else if (piece === '\\x1b[201~') pasting = false;",
    '    else if (!pasting && /[\\r\\n]/.test(piece)) enter = true;',
    '  }',
    '  if (!enter) return;',
    "  void post({ hook: 'UserPromptSubmit', event: 'UserPromptSubmit', status: 'running' }).then(() => setTimeout(() => void post({ hook: 'Stop', status: 'idle' }), 300));",
    '});',
    `void post({ status: 'idle', source: 'startup' }).then(() => fs.writeFileSync(${JSON.stringify(ready)}, 'ready'));`,
    "process.stdout.write('stand-in ready\\r\\n');",
    'process.stdin.resume();', '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify([{
    id: 'o1', name: 'Harbor Lead', character: 'robot', provider: 'claude', status: 'idle', role: 'orchestrator', projectPath: project,
    skills: [], cliPath: cli, createdAt: '2026-12-11T08:00:00.000Z', lastActivity: '2026-12-11T08:00:00.000Z',
  }], null, 2));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([project]));
  fs.writeFileSync(path.join(dir, 'app-settings.json'), JSON.stringify({ autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9' }));
  const values: Record<string, unknown> = { steps: [] as unknown[] };
  const steps = values.steps as unknown[];
  const notes = () => (fs.existsSync(typed) ? fs.readFileSync(typed, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as string) : [])
    .join('').split('Message from Tars').slice(1);
  /** The figures written, held for `ms` (several passes), and the notes typed by then. */
  const hold = async (f: Partial<typeof machine>, ms: number) => {
    machine = { ...machine, ...f };
    write(machine);
    await new Promise(res => setTimeout(res, ms));
    steps.push({ figures: machine, notes: notes().length });
  };
  // The note is read once its body is in: the sender line is its own paste, before the body's.
  const nth = (n: number, message: string) => expect.poll(() => notes()[n] ?? '', { timeout: 30_000, message }).toContain('Tars stops nothing by itself');

  const app = await launchSandboxed(electron, home, {
    env: {
      NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31515),
      DOROTHY_E2E: '1', DOROTHY_MACHINE_ALERTS_EVERY_MS: '300', DOROTHY_E2E_MACHINE_FILE: figures,
    },
  });
  try {
    const page = await app.firstWindow();
    await page.goto(`${DEV_URL}/agents`, { waitUntil: 'domcontentloaded' });
    type Api = { electronAPI: { agent: { start(p: { id: string; prompt: string }): Promise<unknown> } } };
    await page.waitForFunction(() => !!(window as unknown as Partial<Api>).electronAPI);
    await page.evaluate(() => (window as unknown as Api).electronAPI.agent.start({ id: 'o1', prompt: '' }));
    await expect.poll(() => fs.existsSync(ready), { timeout: 60_000, message: 'the stand-in orchestrator registered its session' }).toBe(true);
    await hold({}, 1_500);
    expect(notes()).toHaveLength(0);

    // 1. The disk under 10 GB: told once.
    await hold({ diskFreeGb: 9.8 }, 0);
    await nth(0, 'the disk under 10 GB told to the orchestrator');
    expect(notes()[0]).toContain("The machine's disk is filling: 9.8 GB free on the disk of the home folder, under 10 GB.");
    // 2. Wavering around the level, under the margin: nothing more.
    for (const gb of [10.5, 9.8, 11.9, 9.5]) await hold({ diskFreeGb: gb }, 1_500);
    expect(notes()).toHaveLength(1);
    // 3. Recovered past the margin, then under again: told again.
    await hold({ diskFreeGb: 12.5 }, 1_500);
    expect(notes()).toHaveLength(1);
    await hold({ diskFreeGb: 9 }, 0);
    await nth(1, 'the disk under 10 GB again after it recovered');
    expect(notes()[1]).toContain('9 GB free on the disk of the home folder, under 10 GB.');
    // 4. A deeper level.
    await hold({ diskFreeGb: 5.5 }, 0);
    await nth(2, 'the disk under 6 GB');
    expect(notes()[2]).toContain('5.5 GB free on the disk of the home folder, under 6 GB.');
    // 5. An unknown disk is no recovery: back at 5.5 GB, nothing more.
    await hold({ diskFreeGb: null }, 1_500);
    await hold({ diskFreeGb: 5.5 }, 1_500);
    expect(notes()).toHaveLength(3);
    // 6. The memory.
    await hold({ memFreePct: 8 }, 0);
    await nth(3, 'the memory under 10 % told');
    expect(notes()[3]).toContain("The machine's memory is nearly full: 8 % free, under 10 %.");
    // 7. The swap growing fast: told once while it keeps growing.
    for (let mb = 2_000; mb <= 8_000; mb += 2_000) await hold({ swapUsedMb: mb }, 700);
    await nth(4, 'the swap growing fast told');
    expect(notes()[4]).toContain('The machine is swapping fast: the swap grew by');
    await hold({ swapUsedMb: 10_000 }, 1_500);
    expect(notes()).toHaveLength(5);
    // 8. Every note says Tars stops nothing.
    for (const note of notes()) expect(note).toContain('Tars stops nothing by itself');
    values.notes = notes();
  } finally {
    values.notes ??= notes();
    recordValues(values);
    await app.close().catch(() => undefined);
    await removeHome(home);
  }
});
