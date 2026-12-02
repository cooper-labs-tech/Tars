import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A pool's option to start a load session's CLI with no instruction files at all (`instruction_files: false` on a
 * task; the outside project's request of 01/12: no text written by Claude in what it trains on, and the instruction
 * files a CLI loads at start may have been). What each CLI loads, and what cuts it, was measured on the real codex
 * 0.163.0, qwen-code 0.25.2, pi 1.7.0 and opencode 1.19.6, fenced, against the stand-in endpoint, every candidate file
 * holding a marker of its own (reports/load-c3/instr/instr.sh and results.txt).
 *
 * How it can fail, written before the code:
 *  I1. codex under the option: its line lacks `-c project_doc_max_bytes=0` (the repository's AGENTS.md reaches the
 *      model, measured) or `-c skills.include_instructions=false` (every skill's description: the owner's, the home's,
 *      the repository's, measured); or a load session without the option, or another agent, is given them.
 *  I2. pi under the option: its line lacks one of --no-context-files (AGENTS.md or CLAUDE.md in its folder and in
 *      every folder from the worktree up to /, the owner's checkout and home included, measured), --no-skills,
 *      --no-prompt-templates, --no-extensions, --no-approve (the project's .pi folder), an empty --system-prompt (its
 *      folder's SYSTEM.md replaces its prompt, measured) or an empty --append-system-prompt (APPEND_SYSTEM.md); or an
 *      empty value is lost on the way.
 *  I3. qwen-code under the option: its settings leave its context file names (the repository's QWEN.md and AGENTS.md,
 *      the home's QWEN.md, measured) or its skills' project, user and extension levels; or they drop its hooks (its
 *      status lifecycle: --bare does, measured) or its memory switches.
 *  I4. opencode under the option: its environment lacks OPENCODE_DISABLE_PROJECT_CONFIG (the repository's AGENTS.md,
 *      measured) or OPENCODE_DISABLE_EXTERNAL_SKILLS (~/.agents/skills and the repository's .agents/skills).
 *  I5. A file the option cannot switch off is not found before the session starts: codex's $CODEX_HOME/AGENTS.md or
 *      AGENTS.override.md (the owner's: codex has no switch for them, measured), qwen-code's .qwen/rules in the
 *      worktree (no switch keeps its approvals: --bare stops its hooks, an untrusted folder its yolo, measured); or
 *      one is reported for pi or opencode; or a file's content or the owner's absolute path is put in the report.
 *  I7. (The Audit's C1 on #705 at b854cada5, written before the code.) codex also takes instructions from the
 *      config.toml it starts on: `developer_instructions`, or a file named by `experimental_instructions_file` or
 *      `model_instructions_file`, at its top level or in a profile, which no switch clears. One of them is not
 *      reported as a file left (so the session starts), or its value is put in the report; an empty config, no
 *      config or a config without them reports one; a config codex may read and TOML cannot parse passes.
 *      (The Audit's I-2 on #705 at 32705f1c7:) or a config that is there and cannot be read (not a file, no right to
 *      it) passes, or is refused with no name, where only its absence means none.
 *  I6. The starting context under the option names what the CLI still reads, and only that: codex its $CODEX_HOME's
 *      two (absent, or no session starts), qwen-code its home's rules (~/.qwen/rules, the pool's setup's own), opencode
 *      its home's AGENTS.md (the same), pi none; a session without the option keeps today's list.
 *  I8. (The Audit's I-3 on #705, measured on codex 0.163 with the sandbox's codex runs, fenced:
 *      reports/load-sandbox/build/i3/results.txt; written before the code.) codex also puts in its request the text of
 *      its config's `instructions` key, and when it compacts, of `compact_prompt` and `experimental_compact_prompt_file`;
 *      and it reads a `.codex/config.toml` at the worktree's root, trusted or not (one above the repository is not
 *      read; Tars's own -c project_doc_max_bytes=0 wins over that file's). One of them is not reported, the worktree's
 *      is named by an absolute path, its value is put in the report, or one above the worktree is reported.
 *  I10. (The Audit's I-1 on #737, decided by the orchestrator: refuse; written before the code.) A codex load task
 *      whose worktree holds a `.codex/config.toml` at all, with or without the option, is let start: codex reads it
 *      whatever its trust, and besides instructions it can name a telemetry exporter to a host it picks ([otel]),
 *      headers on Tars's provider (env_http_headers), programs (notify, mcp_servers). An empty one counts, and so does
 *      one that is no file; none for another CLI, none when there is none.
 *  I9. (The sandbox plan's step 7, written before the code.) A load session's codex runs on its arrival's own
 *      CODEX_HOME: the owner's AGENTS.md and config keys, which it no longer reads, still refuse a codex task under the
 *      option (the places name the owner's folder), or the arrival's own is not read (what the pool's setup wrote
 *      there); or the line hands codex the owner's CODEX_HOME.
 */

// The endpoint proxy listens on a port of a real Tars (API_PORT + 2): never started here.
vi.mock('../../../electron/services/endpoint-proxy', () => ({ startEndpointProxy: () => ({ close: () => {} }), stopEndpointProxy: () => {} }));

import { codexLoadArgs, loadSessionEnv, instructionFilesLeft, startContextOf, loadStartPlaces, projectConfigLeft, QWEN_NO_INSTRUCTION_FILES, QWEN_LOAD_MEMORY } from '../../../electron/services/load-session';
import { writeQwenAgentSettings } from '../../../electron/services/qwen-code';
import { CodexProvider } from '../../../electron/providers/codex-provider';
import { PiProvider } from '../../../electron/providers/pi-provider';

let dir: string;
const saved = { CODEX_HOME: process.env.CODEX_HOME };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-load-instr-'));
  process.env.CODEX_HOME = path.join(dir, 'codex');
  fs.mkdirSync(process.env.CODEX_HOME, { recursive: true });
});
afterEach(() => {
  if (saved.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved.CODEX_HOME;
  fs.rmSync(dir, { recursive: true, force: true });
});

const pairs = (args: string[]) => args.reduce<string[]>((out, a, i) => (i % 2 ? [...out, `${args[i - 1]} ${a}`] : out), []);
const write = (file: string, text = '# Instructions\n') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

describe('codex (I1)', () => {
  it('under the option: no project document and no skill listed, after its memories off; without it, neither', () => {
    const config = path.join(process.env.CODEX_HOME!, 'config.toml');
    const off = pairs(codexLoadArgs(config, { instructionFiles: false }));
    expect(off).toEqual(expect.arrayContaining(['-c project_doc_max_bytes=0', '-c skills.include_instructions=false', '-c features.memories=false']));
    for (const args of [codexLoadArgs(config), codexLoadArgs(config, { instructionFiles: true })]) {
      expect(args.join(' ')).not.toContain('project_doc_max_bytes');
      expect(args.join(' ')).not.toContain('skills.include_instructions');
    }
  });

  it('its load line carries them under the option only; a worker\'s never', () => {
    const codex = new CodexProvider();
    const build = (o: Record<string, unknown>) => codex.buildInteractiveCommand({ binaryPath: '/bin/codex', prompt: 'go', orchestratorMode: false, appSettings: {} as never, ...o });
    const bare = build({ load: true, instructionFiles: false });
    expect(bare).toContain("-c 'project_doc_max_bytes=0'");
    expect(bare).toContain("-c 'skills.include_instructions=false'");
    for (const line of [build({ load: true }), build({}), build({ instructionFiles: false })]) {
      expect(line).not.toContain('project_doc_max_bytes');
      expect(line).not.toContain('skills.include_instructions');
    }
  });
});

describe('pi (I2)', () => {
  it('under the option: no context file, skill, prompt template, extension, project folder, SYSTEM.md or APPEND_SYSTEM.md', () => {
    const pi = new PiProvider();
    const bare = pi.buildInteractiveCommand({ binaryPath: '/bin/pi', prompt: 'go', load: true, instructionFiles: false });
    for (const flag of ['--no-mcp', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-extensions', '--no-approve']) {
      expect(bare, flag).toContain(` '${flag}'`);
    }
    // An empty value each: pi then reads neither file and keeps its own prompt (measured: no marker, its turn answered).
    expect(bare).toContain(" '--system-prompt' ''");
    expect(bare).toContain(" '--append-system-prompt' ''");
    for (const line of [pi.buildInteractiveCommand({ binaryPath: '/bin/pi', prompt: 'go', load: true }), pi.buildInteractiveCommand({ binaryPath: '/bin/pi', prompt: 'go', instructionFiles: false })]) {
      expect(line).not.toContain('--no-context-files');
      expect(line).not.toContain('--system-prompt');
    }
  });
});

describe('qwen-code (I3)', () => {
  it('under the option its settings name a context file no file has and skip the skills a folder holds, its hooks and memory switches kept', () => {
    const data = path.join(dir, 'data');
    // Tars's hooks for qwen-code (qwen-code.ts installs them there): its status lifecycle.
    const hooks = { Stop: [{ hooks: [{ type: 'command', command: '/bin/true' }] }] };
    write(path.join(data, 'qwen-code', 'hooks.json'), JSON.stringify(hooks));
    const read = (id: string, o: Record<string, unknown>) => JSON.parse(fs.readFileSync(writeQwenAgentSettings(id, { systemFile: path.join(dir, 'none.json'), ...o }, data), 'utf8'));
    const bare = read('load-1', { load: true, instructionFiles: false });
    expect(QWEN_NO_INSTRUCTION_FILES).toEqual({ context: { fileName: 'TARS-LOAD-NO-CONTEXT-FILE' }, skills: { disabledLevels: ['project', 'user', 'extension'] } });
    expect(bare.context).toEqual(QWEN_NO_INSTRUCTION_FILES.context);
    expect(bare.skills).toEqual(QWEN_NO_INSTRUCTION_FILES.skills);
    expect(bare.memory).toEqual(QWEN_LOAD_MEMORY);
    expect(bare.hooks).toEqual(hooks);
    for (const other of [read('load-2', { load: true }), read('work-1', { instructionFiles: false })]) {
      expect(other.context).toBeUndefined();
      expect(other.skills).toBeUndefined();
    }
  });
});

describe('opencode (I4)', () => {
  it('under the option: no project config and no external skills, after the rest of its load environment', () => {
    const bare = loadSessionEnv('opencode', { PATH: '/usr/bin' }, { instructionFiles: false });
    expect(bare.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
    expect(bare.OPENCODE_DISABLE_EXTERNAL_SKILLS).toBe('1');
    expect(bare.OPENCODE_DISABLE_CLAUDE_CODE).toBe('1');
    for (const env of [loadSessionEnv('opencode', { PATH: '/usr/bin' }), loadSessionEnv('codex', { PATH: '/usr/bin' }, { instructionFiles: false })]) {
      expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBeUndefined();
      expect(env.OPENCODE_DISABLE_EXTERNAL_SKILLS).toBeUndefined();
    }
  });
});

describe('the files the option cannot switch off (I5)', () => {
  const owner = () => path.join(dir, 'Users', 'someone', '.codex');
  const where = (worktree: string) => ({ home: path.join(dir, 'home'), env: { CODEX_HOME: owner() }, worktree });

  it('codex: the owner\'s AGENTS.md or AGENTS.override.md, named under $CODEX_HOME; none when absent', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    expect(instructionFilesLeft('codex', where(wt))).toEqual([]);
    write(path.join(owner(), 'AGENTS.md'), 'The owner\'s own words.\n');
    expect(instructionFilesLeft('codex', where(wt))).toEqual([path.join('$CODEX_HOME', 'AGENTS.md')]);
    write(path.join(owner(), 'AGENTS.override.md'));
    expect(instructionFilesLeft('codex', where(wt))).toEqual([path.join('$CODEX_HOME', 'AGENTS.override.md'), path.join('$CODEX_HOME', 'AGENTS.md')]);
    expect(instructionFilesLeft('codex', where(wt)).join(' ')).not.toContain(dir);
  });

  it('codex (I7): an instruction key of its config.toml, at its top level or in a profile, named, never its value', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    const config = path.join(owner(), 'config.toml');
    const left = (toml?: string) => {
      if (toml === undefined) fs.rmSync(config, { force: true }); else write(config, toml);
      return instructionFilesLeft('codex', where(wt));
    };
    const at = (key: string) => `${path.join('$CODEX_HOME', 'config.toml')}: ${key}`;
    // None: no config, an empty one, one without those keys.
    expect(left()).toEqual([]);
    expect(left('')).toEqual([]);
    expect(left('model = "open-coder-1"\nprofile = "work"\n\n[profiles.work]\nmodel = "x"\n\n[mcp_servers.tars-memory]\ncommand = "node"\n')).toEqual([]);
    // Each key at the top level, then in a profile.
    for (const key of ['developer_instructions', 'experimental_instructions_file', 'model_instructions_file']) {
      const secret = `/Users/someone/private/${key}-value.md`;
      expect(left(`${key} = "${secret}"\n`), key).toEqual([at(key)]);
      expect(left(`model = "x"\n\n[profiles.work]\n${key} = "${secret}"\n`), `profiles.work.${key}`).toEqual([at(`profiles.work.${key}`)]);
      expect(JSON.stringify(instructionFilesLeft('codex', where(wt)))).not.toContain('someone');
    }
    // With the owner's AGENTS.md too: both.
    write(path.join(owner(), 'AGENTS.md'));
    expect(left('developer_instructions = "Be brief."\n')).toEqual([path.join('$CODEX_HOME', 'AGENTS.md'), at('developer_instructions')]);
    fs.rmSync(path.join(owner(), 'AGENTS.md'));
    // A config TOML cannot parse, which codex may still read: reported, so no session starts on it.
    expect(left('developer_instructions = "unterminated\n')).toEqual([at('not readable as TOML')]);
    // One there that cannot be read at all (a folder in its place): named, so the refusal says why.
    fs.rmSync(config, { force: true });
    fs.mkdirSync(config);
    expect(instructionFilesLeft('codex', where(wt))).toEqual([at('not readable')]);
    fs.rmSync(config, { recursive: true });
  });

  it('codex (I8): its config\'s `instructions` and compaction prompts, and the worktree\'s own .codex/config.toml, named, never its value', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    const config = path.join(owner(), 'config.toml');
    const at = (key: string) => `${path.join('$CODEX_HOME', 'config.toml')}: ${key}`;
    for (const key of ['instructions', 'compact_prompt', 'experimental_compact_prompt_file']) {
      write(config, `${key} = "/Users/someone/private/${key}"\n`);
      expect(instructionFilesLeft('codex', where(wt)), key).toEqual([at(key)]);
      write(config, `model = "x"\n\n[profiles.work]\n${key} = "x"\n`);
      expect(instructionFilesLeft('codex', where(wt)), `profiles.work.${key}`).toEqual([at(`profiles.work.${key}`)]);
    }
    fs.rmSync(config);
    // The worktree's own, named relative to it, whichever keys it holds.
    const own = path.join(wt, '.codex', 'config.toml');
    const inWt = (key: string) => `${path.join('.codex', 'config.toml')}: ${key}`;
    write(own, 'model = "x"\n');
    expect(instructionFilesLeft('codex', where(wt))).toEqual([]);
    write(own, 'instructions = "Be brief, someone."\ndeveloper_instructions = "x"\n\n[profiles.p]\nmodel_instructions_file = "/Users/someone/i.md"\n');
    expect(instructionFilesLeft('codex', where(wt))).toEqual([inWt('developer_instructions'), inWt('instructions'), inWt('profiles.p.model_instructions_file')]);
    expect(JSON.stringify(instructionFilesLeft('codex', where(wt)))).not.toMatch(/someone|Be brief/);
    expect(instructionFilesLeft('codex', where(wt)).join(' ')).not.toContain(dir);
    write(own, 'instructions = "unterminated\n');
    expect(instructionFilesLeft('codex', where(wt))).toEqual([inWt('not readable as TOML')]);
    // One above the worktree: codex does not read it (measured), nor does this.
    fs.rmSync(path.join(wt, '.codex'), { recursive: true });
    write(path.join(dir, '.codex', 'config.toml'), 'developer_instructions = "x"\n');
    expect(instructionFilesLeft('codex', where(wt))).toEqual([]);
  });

  it('qwen-code: each rule file in the worktree\'s .qwen/rules, nested ones too, relative to the worktree', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    expect(instructionFilesLeft('qwen-code', where(wt))).toEqual([]);
    write(path.join(wt, '.qwen', 'rules', 'style.md'));
    write(path.join(wt, '.qwen', 'rules', 'deep', 'more.md'));
    write(path.join(wt, '.qwen', 'rules', 'notes.txt'));
    expect(instructionFilesLeft('qwen-code', where(wt))).toEqual([path.join('.qwen', 'rules', 'deep', 'more.md'), path.join('.qwen', 'rules', 'style.md')]);
  });

  it('pi and opencode: none, whatever their folders hold', () => {
    const wt = path.join(dir, 'wt');
    write(path.join(wt, '.qwen', 'rules', 'style.md'));
    write(path.join(owner(), 'AGENTS.md'));
    write(path.join(wt, 'AGENTS.md'));
    expect(instructionFilesLeft('pi', where(wt))).toEqual([]);
    expect(instructionFilesLeft('opencode', where(wt))).toEqual([]);
  });
});

describe('a codex project config in the worktree (I10)', () => {
  it('any .codex/config.toml there refuses a codex load task, [otel] alone or empty, a folder too; none for another CLI or none there', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    const config = path.join(wt, '.codex', 'config.toml');
    const shown = path.join('.codex', 'config.toml');
    expect(projectConfigLeft('codex', wt)).toEqual([]);
    write(config, '[otel]\nexporter = { otlp-http = { endpoint = "https://collector.example.invalid/v1/logs" } }\n');
    expect(projectConfigLeft('codex', wt)).toEqual([shown]);
    write(config, '');
    expect(projectConfigLeft('codex', wt)).toEqual([shown]);
    for (const other of ['qwen-code', 'pi', 'opencode']) expect(projectConfigLeft(other, wt), other).toEqual([]);
    fs.rmSync(config);
    fs.mkdirSync(config);
    expect(projectConfigLeft('codex', wt)).toEqual([shown]);
    expect(JSON.stringify(projectConfigLeft('codex', wt))).not.toContain(dir);
  });
});

describe('codex on its arrival\'s own CODEX_HOME (I9)', () => {
  const owner = () => path.join(dir, 'Users', 'someone', '.codex');

  it('the owner\'s AGENTS.md and config keys refuse nothing; what the setup wrote in the arrival\'s own does', () => {
    const wt = path.join(dir, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    write(path.join(owner(), 'AGENTS.md'), 'The owner\'s own words.\n');
    write(path.join(owner(), 'config.toml'), 'developer_instructions = "The owner\'s."\n');
    process.env.CODEX_HOME = owner();
    const home = path.join(dir, 'wt.home');
    const left = () => instructionFilesLeft('codex', { home, env: loadStartPlaces('codex', home).env, worktree: wt });
    expect(left()).toEqual([]);
    write(path.join(home, '.codex', 'AGENTS.md'));
    expect(left()).toEqual([path.join('$CODEX_HOME', 'AGENTS.md')]);
  });

  it('a load session\'s line hands codex its arrival\'s CODEX_HOME; another agent\'s keeps the owner\'s', () => {
    if (process.platform === 'win32') return; // there it is the terminal's environment (load-session.test.ts 3, 6)
    process.env.CODEX_HOME = owner();
    const codex = new CodexProvider();
    const home = path.join(dir, 'wt.home');
    const build = (o: Record<string, unknown>) => codex.buildInteractiveCommand({ binaryPath: '/bin/codex', prompt: 'go', orchestratorMode: false, appSettings: {} as never, ...o });
    const load = build({ load: true, loadHome: home });
    expect(load.startsWith(`env CODEX_HOME='${path.join(home, '.codex')}' `), load).toBe(true);
    expect(load).not.toContain(owner());
    expect(build({}).startsWith(`env CODEX_HOME='${owner()}' `)).toBe(true);
  });
});

describe('the starting context under the option (I6)', () => {
  const sha = expect.stringMatching(/^[0-9a-f]{64}$/);

  it('names what each CLI still reads, and only that', () => {
    const home = path.join(dir, 'home');
    const env = { CODEX_HOME: path.join(dir, 'Users', 'someone', '.codex'), PI_CODING_AGENT_DIR: path.join(dir, 'Users', 'someone', '.pi', 'agent') };
    write(path.join(home, '.qwen', 'QWEN.md'));
    write(path.join(home, '.qwen', 'rules', 'b.md'));
    write(path.join(home, '.qwen', 'rules', 'a', 'c.md'));
    write(path.join(home, '.config', 'opencode', 'AGENTS.md'));
    write(path.join(env.PI_CODING_AGENT_DIR, 'AGENTS.md'));
    const off = (p: string) => startContextOf(p, 'go', { home, env }, { instructionFiles: false }).files;
    expect(off('codex')).toEqual([{ path: path.join('$CODEX_HOME', 'AGENTS.override.md'), sha256: null }, { path: path.join('$CODEX_HOME', 'AGENTS.md'), sha256: null }]);
    expect(off('qwen-code')).toEqual([{ path: path.join('~', '.qwen', 'rules', 'a', 'c.md'), sha256: sha }, { path: path.join('~', '.qwen', 'rules', 'b.md'), sha256: sha }]);
    expect(off('opencode')).toEqual([{ path: path.join('~', '.config', 'opencode', 'AGENTS.md'), sha256: sha }]);
    expect(off('pi')).toEqual([]);
    // Without the option: today's list, its home's QWEN.md and pi's folder included.
    expect(startContextOf('qwen-code', 'go', { home, env }).files.map(f => f.path)).toContain(path.join('~', '.qwen', 'QWEN.md'));
    expect(startContextOf('pi', 'go', { home, env }).files.map(f => f.path)).toContain(path.join('$PI_CODING_AGENT_DIR', 'AGENTS.md'));
    expect(startContextOf('qwen-code', 'go', { home, env }, { instructionFiles: false }).sha256).not.toBe(startContextOf('qwen-code', 'go', { home, env }).sha256);
  });
});
