import { test, expect, _electron as electron } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { launchSandboxed, recordValues, removeHome } from './fixture.mjs';
import { DEV_URL, apiPort } from './ports.mjs';

/**
 * The hooks Tars wires run when the app's folder and the HOME have a space in
 * their path, in the real app (the owner's test of 2.0.7: in a sandbox build
 * under ".../Tars Sandbox.app/...", every prompt and every tool of a claude
 * agent printed "UserPromptSubmit hook failed /bin/sh: .../Tars: No such file
 * or directory").
 *
 * Tars is started from a link named "Tars Sandbox.app" to this checkout, which
 * the app takes for its own folder (its hooks folder is under it), on a HOME
 * named "home with space" (its status line, statusline.sh, is under it). Once
 * it has wired the CLIs at launch, every command it wrote is run the way the
 * CLIs run one, `/bin/sh -c <command>`, with the hook's JSON on stdin: Claude
 * Code's hooks and status line, Gemini CLI's hooks, Qwen Code's hooks. Each
 * script is a bash script, and bash reads BASH_ENV as it starts: a probe there
 * writes the command line of the bash that reads it, script path included
 * ($0 is still bash's own name at that point, measured), which proves the
 * script itself ran, not a shell's error about it.
 *
 * Red on main: the shell cuts the bare path at the space, 127, no script runs.
 * Artefact: values.json, every command, its exit code, the start of its
 * stderr, and the script the probe saw. To run it again:
 *   npx playwright test e2e/hooks-path-with-space.spec.ts
 *
 * Not on Windows: there the CLIs run `node "<script>" <event>` (hook-command.ts),
 * which the unit tests run through Git Bash and PowerShell.
 */

test.skip(process.platform === 'win32', 'Windows runs the Node runner, not /bin/sh (hook-command.ts)');

type Hook = { command?: string };
type Table = Record<string, Array<{ hooks?: Hook[] }> | undefined>;

const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const commandsOf = (table: Table | undefined) =>
  Object.entries(table ?? {}).flatMap(([event, entries]) =>
    (entries ?? []).flatMap(entry => (entry.hooks ?? []).map(hook => ({ event, command: String(hook.command) }))));

test('every hook and the status line Tars wires run from an app folder and a HOME with a space in their path', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dorothy-e2e-hooks-space-'));
  const home = path.join(root, 'home with space');
  const appDir = path.join(root, 'Tars Sandbox.app');
  const data = path.join(home, '.tars');
  fs.mkdirSync(data, { recursive: true });
  fs.symlinkSync(process.cwd(), appDir);
  fs.writeFileSync(path.join(data, 'app-settings.json'), JSON.stringify({
    statusLineEnabled: true, autoStartAgentsOnLaunch: false, ollamaBaseUrl: 'http://127.0.0.1:9',
  }));
  fs.writeFileSync(path.join(data, 'hermes-connection.json'), JSON.stringify({ mode: 'local', localPort: 9, authMode: 'token' }));

  const probeLog = path.join(root, 'started.log');
  const probe = path.join(root, 'probe.bash');
  fs.writeFileSync(probe, '{ ps -ww -o args= -p $$ 2>/dev/null || tr \'\\0\' \' \' < /proc/$$/cmdline; echo; } >> "$TARS_E2E_PROBE_LOG"\n');

  const claudeFile = path.join(home, '.claude', 'settings.json');
  const geminiFile = path.join(home, '.gemini', 'settings.json');
  const qwenFile = path.join(data, 'qwen-code', 'hooks.json');

  const app = await launchSandboxed(electron, home, {
    appDir,
    env: { NODE_ENV: 'development', DOROTHY_DEV_URL: DEV_URL, DOROTHY_API_PORT: apiPort(31521), DOROTHY_E2E: '1' },
  });
  let appPath = '';
  try {
    appPath = await app.evaluate(({ app: running }) => running.getAppPath());
    // Wired at launch: each CLI's hooks, and the status line, which is on.
    await expect.poll(() => [
      !!readJson(claudeFile)?.hooks?.UserPromptSubmit,
      !!readJson(claudeFile)?.statusLine?.command,
      !!readJson(geminiFile)?.hooks?.BeforeAgent,
      !!readJson(qwenFile)?.UserPromptSubmit,
    ], { timeout: 90_000 }).toEqual([true, true, true, true]);
  } finally {
    await app.close();
  }

  const hooksDir = path.join(appPath, 'hooks');
  const statusLineScript = path.join(data, 'statusline.sh');
  const wired = [
    ...commandsOf(readJson(claudeFile).hooks).map(c => ({ cli: 'claude', ...c })),
    { cli: 'claude', event: 'statusLine', command: String(readJson(claudeFile).statusLine.command) },
    ...commandsOf(readJson(geminiFile).hooks).map(c => ({ cli: 'gemini', ...c })),
    ...commandsOf(readJson(qwenFile)).map(c => ({ cli: 'qwen-code', ...c })),
  ];

  const runs = wired.map(({ cli, event, command }) => {
    fs.writeFileSync(probeLog, '');
    const r = spawnSync('/bin/sh', ['-c', command], {
      input: JSON.stringify({ session_id: 'e2e-hooks-space', hook_event_name: event, cwd: home }),
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        PATH: process.env.PATH, HOME: home, BASH_ENV: probe, TARS_E2E_PROBE_LOG: probeLog,
        // Nowhere to post to: a hook that would reach Tars finds a closed port at once.
        CLAUDE_MGR_API_URL: 'http://127.0.0.1:9',
      },
    });
    const started = fs.readFileSync(probeLog, 'utf8').split('\n').filter(Boolean);
    return { cli, event, command, status: r.status, signal: r.signal, stderr: (r.stderr ?? '').slice(0, 400), started: started[0] ?? null };
  });

  recordValues({ appPath, hooksDir, home, statusLineScript, runs });
  fs.mkdirSync(test.info().outputPath('wired'), { recursive: true });
  for (const [name, file] of [['claude-settings.json', claudeFile], ['gemini-settings.json', geminiFile], ['qwen-hooks.json', qwenFile]]) {
    fs.copyFileSync(file, test.info().outputPath('wired', name));
  }

  // The precondition: the app took the link, a space in it, for its own folder.
  expect(appPath).toBe(appDir);
  expect(runs.filter(r => r.cli === 'claude' && r.event !== 'statusLine')).toHaveLength(9);
  expect(runs.filter(r => r.cli === 'gemini')).toHaveLength(6);
  expect(runs.filter(r => r.cli === 'qwen-code')).toHaveLength(8);
  for (const run of runs) {
    const what = `${run.cli} ${run.event}: ${run.command}\n${run.stderr}`;
    // The shell's own complaint (bash as sh, or dash): the command never reached a script. What a script says once
    // it runs (a jq the machine lacks, a closed port) is the script's, and not this spec's subject.
    expect(run.stderr, what).not.toMatch(/^(\/bin\/)?sh: /m);
    expect(run.signal, what).toBeNull();
    // "/bin/bash <script>": the script, at the path Tars meant.
    if (run.event === 'statusLine') expect(run.started, what).toMatch(new RegExp(`bash ${escape(statusLineScript)}$`));
    else expect(run.started, what).toMatch(new RegExp(`bash ${escape(hooksDir + path.sep)}\\S`));
  }
  await removeHome(root);
});
