import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  instructionFilesOf, hashedFiles, startContextOf, injectedEntry, withInjected, appendSystemPromptFileOf,
  notePromptInjection, takePromptInjections, setOpenSessionSink, INJECTED, UNREADABLE, UNRESOLVED,
} from '../../electron/services/start-context';

/**
 * A session's starting context (start-context.ts): the instruction files its harness loads at its start, each by a
 * typed label that names no folder of the owner's and its SHA-256 (null when the file is absent), what Tars injects
 * itself at the start (the agent guide in a first prompt, the bootstrap and the memory a SessionStart hook is served,
 * the orchestrator's instructions file), each hashed as Tars injects it, and one hash over the lot. Recorded in the
 * start of every traced session (`start.startContext`, traces-runtime.ts), in the shape of the load window's
 * `outcome.load.startContext`, never under `outcome.load`, which only a load session has.
 *
 * How it fails, written before the code (10/12):
 * C1. An absent file is left out of the list, or hashed as an empty file, rather than listed with a null hash.
 * C2. A byte changed in one file does not change that file's hash, or does not change the global one; or the global
 *     hash moves when nothing changed (it hashes a time, an order that varies, an absolute path).
 * C3. A harness with no instruction file Tars knows of gives no startContext, or an undefined list, rather than an
 *     empty list and a hash.
 * C4. A label holds a path: the owner's account or folder names go into the trace and its upload. Each is typed:
 *     `repo:` and the file from the session's folder (`repo:AGENTS.md`, `repo:../CLAUDE.md`), `user:` and the CLI's
 *     own file from `~` or from its variable when it points outside the home (`user:~/.codex/AGENTS.md`,
 *     `user:$CODEX_HOME/AGENTS.md`), `tars:` and what Tars has the CLI read or injects (`tars:CLAUDE.md`,
 *     `tars:agent-guide`). Written with `/` on every system, so one file hashes alike on each.
 * C5. A harness's list misses a file it reads at its start: claude's CLAUDE.md and CLAUDE.local.md in the session's
 *     folder and above it, .claude/CLAUDE.md, the user's CLAUDE.md in its config folder (CLAUDE_CONFIG_DIR when set),
 *     ~/.tars/CLAUDE.md when Tars has it read (CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD), the file of
 *     --append-system-prompt-file; codex's AGENTS.override.md and AGENTS.md from the repository's root down and in
 *     CODEX_HOME; gemini's GEMINI.md; qwen's QWEN.md and AGENTS.md; pi's and opencode's (the load window's lists).
 * C6. A folder above the session's is listed by every name the harness could read there, absent ones included: the
 *     list then grows with the depth of the folder. Above the session's folder only the files present are listed.
 * C7. Codex's walk goes above the repository's root (it stops there).
 * C8. --append-system-prompt-file is read from a shell command quoted as the providers quote it ('...', a quote
 *     inside as '\''), or missed; a command without it names none.
 * C9. An injection noted before the spawn is taken by a later spawn than the next one, past its window, or twice.
 * C10. The same injection noted twice is listed twice; a second, different one replaces the first (the start is what
 *      was injected first).
 * Found by the E2E's first run (10/12), written before its fix:
 * C11. The window's Start opens the agent's terminal before it composes the prompt: an injection noted then waits for
 *      the next spawn, so the session it was injected into misses it and the next session takes it. A note goes to
 *      the session already open when that session takes it (it has no entry of that label yet); only otherwise does
 *      it wait for the next spawn (the API's path, which composes the prompt first).
 * Asked by Inference's QA and Audit (11/12), written before their code. The lists are the measure of 11/12
 * (reports/start-context-instr/instr2.sh and results.txt in the project folder): each traced harness at its pinned
 * version (codex 0.163.0, qwen-code 0.25.2, pi 1.5.2, opencode 1.19.6), launched as Tars launches it on an endpoint,
 * a marker in every candidate file, the stand-in endpoint's request log read for them.
 * C12. A skill the harness lists at its start is missing. Its SKILL.md is listed (the file it reads, never the folder
 *      or a file beside it); a folder with no SKILL.md lists nothing. Measured: codex .agents/skills and .codex/skills
 *      in each folder from the repository's root to the session's, $CODEX_HOME/skills, ~/.agents/skills; qwen
 *      .qwen/skills and .agents/skills of the session's folder alone, ~/.qwen/skills, ~/.agents/skills; pi its agent
 *      folder's skills and ~/.agents/skills, none of the project's; opencode .opencode/skills, .opencode/skill,
 *      .agents/skills and .claude/skills from the session's folder to the repository's root, its config folder's
 *      skills and skill, ~/.agents/skills, ~/.claude/skills.
 * C13. A qwen rule is missing: every .md under .qwen/rules, sub-folders included, a conditional rule (paths:) too, from
 *      the repository's root to the session's folder, and under ~/.qwen/rules ($QWEN_HOME/rules).
 * C14. A file qwen imports with @ into QWEN.md or AGENTS.md is missing, or named by its path. It is listed under its
 *      importer's label and its rank (`repo:QWEN.md#import-1`), recursively, once each, and only inside the importer's
 *      repository (qwen refuses one outside it); an @ that names no file lists nothing.
 * C15. qwen's context.fileName in its settings is ignored: it replaces QWEN.md and AGENTS.md, in the project and in
 *      ~/.qwen; an empty list keeps them.
 * C16. codex's config.toml is ignored: project_doc_fallback_filenames are read in each folder after AGENTS.md;
 *      model_instructions_file is hashed under the config's label and its key, never its path; developer_instructions
 *      is hashed as written, under the config's label and its key. A config.toml that is not TOML is `unreadable`.
 * C17. A file the CLI does not read beside the one it reads is listed: codex reads AGENTS.override.md, else AGENTS.md,
 *      else a fallback, one per folder; pi reads AGENTS.md, else CLAUDE.md, in each folder and in its agent folder.
 *      The session's folder and the CLI's own list the names up to the first one there, those before it null (each
 *      of them null when none is there); a folder above lists the one it holds.
 * C18. opencode's fallback to Claude Code's files is missing: CLAUDE.md up to the repository's root when no AGENTS.md
 *      is there, ~/.claude/CLAUDE.md when its config folder has no AGENTS.md. The `instructions` of an opencode config
 *      (opencode.json, opencode.jsonc, .opencode/, its config folder's, OPENCODE_CONFIG) is not followed, and is
 *      listed `unresolved` under the config's label, never left out.
 * C19. A file that is there but cannot be read (a folder in its place, no permission) passes for absent. Null is
 *      absent only (ENOENT, ENOTDIR); anything else is `unreadable`, and so is a skills or rules folder that cannot be
 *      listed, under its own label.
 * C20. A file the measure found unread is listed: pi's .pi/SYSTEM.md, .pi/APPEND_SYSTEM.md and project skills, qwen's
 *      QWEN.md below the session's folder and .qwen/QWEN.md, codex's prompts and ~/.claude/skills.
 */

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

let root: string;
let home: string;
let project: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'start-context-')));
  home = path.join(root, 'home');
  project = path.join(home, 'code', 'app');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** The labels, leaving out a file above the test's own folder (claude and pi read up to the filesystem's root). */
const inSandbox = (labels: string[], cwd: string) => {
  const depth = path.relative(root, cwd).split(path.sep).length;
  return labels.filter(l => !l.startsWith(`repo:${'../'.repeat(depth)}`));
};
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ctxOf = (binary: string, cwd = project, env: Record<string, string | undefined> = {}, args?: string) =>
  startContextOf(binary, hashedFiles(instructionFilesOf({ binary, cwd, home, env, args, dataDir: path.join(home, '.tars') })));

describe('a file absent, present, changed (C1, C2)', () => {
  it('lists an absent file with a null hash, and a present one with the hash of its bytes', () => {
    write(path.join(project, 'AGENTS.md'), 'Run the tests.\n');
    const ctx = ctxOf('codex');
    expect(ctx.files).toContainEqual({ path: 'repo:AGENTS.md', sha256: sha('Run the tests.\n') });
    expect(ctx.files).toContainEqual({ path: 'repo:AGENTS.override.md', sha256: null });
    expect(ctx.files).toContainEqual({ path: 'user:~/.codex/AGENTS.md', sha256: null });
  });

  it('an empty file is not an absent one', () => {
    write(path.join(project, 'AGENTS.md'), '');
    expect(ctxOf('codex').files).toContainEqual({ path: 'repo:AGENTS.md', sha256: sha('') });
  });

  it('a byte changed changes that file\'s hash and the global one, and nothing else', () => {
    write(path.join(project, 'AGENTS.md'), 'Run the tests.\n');
    write(path.join(home, '.codex', 'AGENTS.md'), 'Be brief.\n');
    const before = ctxOf('codex');
    expect(ctxOf('codex')).toEqual(before);
    write(path.join(project, 'AGENTS.md'), 'Run the tests!\n');
    const after = ctxOf('codex');
    expect(after.sha256).not.toBe(before.sha256);
    const changed = after.files.filter((f, i) => f.sha256 !== before.files[i].sha256).map(f => f.path);
    expect(changed).toEqual(['repo:AGENTS.md']);
    expect(after.files.map(f => f.path)).toEqual(before.files.map(f => f.path));
  });

  it('a file appearing changes the global hash', () => {
    const before = ctxOf('codex');
    write(path.join(project, 'AGENTS.override.md'), 'x');
    expect(ctxOf('codex').sha256).not.toBe(before.sha256);
  });

  it('the global hash names the harness: the same files under another harness hash differently', () => {
    const files = [{ path: './AGENTS.md', sha256: null }];
    expect(startContextOf('pi', files).sha256).not.toBe(startContextOf('opencode', files).sha256);
    expect(startContextOf('pi', files).sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a harness with no instruction file (C3)', () => {
  it('gives an empty list and a hash, never nothing', () => {
    write(path.join(project, 'AGENTS.md'), 'x');
    for (const binary of ['grok', 'some-cli-tars-does-not-know']) {
      const ctx = ctxOf(binary);
      expect(ctx.files).toEqual([]);
      expect(ctx.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('no folder of the owner in a label (C4)', () => {
  it('types every label, and none holds a path of this machine', () => {
    write(path.join(project, 'CLAUDE.md'), 'x');
    write(path.join(home, 'code', 'CLAUDE.md'), 'y');
    const outside = path.join(root, 'elsewhere', 'codex');
    const instructions = path.join(root, 'Resources', 'super-agent-instructions.md');
    write(instructions, 'z');
    const all = [
      ctxOf('claude', project, { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' }, `claude --append-system-prompt-file '${instructions}'`),
      ctxOf('codex', project, { CODEX_HOME: outside }), ctxOf('gemini'), ctxOf('qwen'), ctxOf('pi'), ctxOf('opencode'),
    ];
    for (const ctx of all) {
      for (const f of ctx.files) {
        expect(f.path, f.path).toMatch(/^(repo:(\.\.\/)*[^/\\~$][^\\]*|user:(~|\$[A-Z_]+)\/[^\\]+|tars:[a-z-]+(\.md)?|tars:CLAUDE\.md)$/);
        expect(f.path.includes(root), f.path).toBe(false);
        expect(f.path.includes(os.homedir()), f.path).toBe(false);
        expect(path.isAbsolute(f.path.replace(/^[a-z]+:/, '')), f.path).toBe(false);
      }
    }
    expect(ctxOf('codex', project, { CODEX_HOME: outside }).files.map(f => f.path)).toContain('user:$CODEX_HOME/AGENTS.md');
    // A variable pointing under the home is named from ~, as the folder it is.
    expect(ctxOf('codex', project, { CODEX_HOME: path.join(home, '.codex') }).files.map(f => f.path)).toContain('user:~/.codex/AGENTS.md');
  });
});

describe('each harness\'s files (C5, C6, C7)', () => {
  it('claude: its folder\'s three, the user\'s in its config folder, Tars\'s own when it has it read, the folders above when present', () => {
    write(path.join(home, 'code', 'CLAUDE.md'), 'above');
    const env = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' };
    expect(inSandbox(ctxOf('claude', project, env).files.map(f => f.path), project)).toEqual([
      'repo:CLAUDE.md', 'repo:CLAUDE.local.md', 'repo:.claude/CLAUDE.md',
      'repo:../CLAUDE.md',
      'user:~/.claude/CLAUDE.md',
      'tars:CLAUDE.md',
    ]);
    // Not read without the variable; another account's folder for the user's file.
    const account = path.join(home, '.claude-accounts', 'a2');
    const paths = ctxOf('claude', project, { CLAUDE_CONFIG_DIR: account }).files.map(f => f.path);
    expect(paths).toContain('user:~/.claude-accounts/a2/CLAUDE.md');
    expect(paths).not.toContain('user:~/.claude/CLAUDE.md');
    expect(paths).not.toContain('tars:CLAUDE.md');
  });

  it('claude: the file of --append-system-prompt-file, under Tars\'s name', () => {
    const file = path.join(root, 'Resources', 'super-agent-instructions.md');
    write(file, 'You orchestrate.\n');
    const ctx = ctxOf('claude', project, {}, `claude --add-dir '/x' --append-system-prompt-file '${file}' 'go'`);
    expect(ctx.files).toContainEqual({ path: INJECTED.orchestrator, sha256: sha('You orchestrate.\n') });
  });

  it('codex: from the repository\'s root down, never above it, and its own folder', () => {
    const sub = path.join(project, 'pkg');
    fs.mkdirSync(sub);
    write(path.join(project, 'AGENTS.md'), 'root');
    write(path.join(home, 'code', 'AGENTS.md'), 'above the repository');
    expect(ctxOf('codex', sub).files.map(f => f.path)).toEqual([
      'repo:AGENTS.override.md', 'repo:AGENTS.md',
      'repo:../AGENTS.md',
      'user:~/.codex/AGENTS.override.md', 'user:~/.codex/AGENTS.md',
    ]);
  });

  it('gemini, qwen, pi, opencode', () => {
    expect(ctxOf('gemini').files.map(f => f.path)).toEqual(['repo:GEMINI.md', 'user:~/.gemini/GEMINI.md']);
    expect(ctxOf('qwen').files.map(f => f.path)).toEqual([
      'repo:QWEN.md', 'repo:AGENTS.md', 'user:~/.qwen/QWEN.md', 'user:~/.qwen/AGENTS.md',
    ]);
    expect(inSandbox(ctxOf('pi').files.map(f => f.path), project)).toEqual([
      'repo:AGENTS.md', 'repo:CLAUDE.md',
      ...['AGENTS.md', 'CLAUDE.md', 'SYSTEM.md', 'APPEND_SYSTEM.md'].map(f => `user:~/.pi/agent/${f}`),
    ]);
    expect(ctxOf('opencode').files.map(f => f.path)).toEqual([
      'repo:AGENTS.md', 'repo:CLAUDE.md', 'user:~/.config/opencode/AGENTS.md', 'user:~/.claude/CLAUDE.md',
    ]);
  });

  it('a folder above lists only what is there', () => {
    const deep = path.join(project, 'a', 'b', 'c');
    fs.mkdirSync(deep, { recursive: true });
    write(path.join(project, 'a', 'QWEN.md'), 'q');
    expect(ctxOf('qwen', deep).files.map(f => f.path)).toEqual([
      'repo:QWEN.md', 'repo:AGENTS.md', 'repo:../../QWEN.md',
      'user:~/.qwen/QWEN.md', 'user:~/.qwen/AGENTS.md',
    ]);
  });
});

describe('--append-system-prompt-file in a command (C8)', () => {
  it('reads the path as the providers quote it', () => {
    expect(appendSystemPromptFileOf(`claude --append-system-prompt-file '/a/b c/x.md' 'task'`)).toBe('/a/b c/x.md');
    expect(appendSystemPromptFileOf(`claude --append-system-prompt-file '/a/it'\\''s/x.md'`)).toBe("/a/it's/x.md");
    expect(appendSystemPromptFileOf(['-l', '-c', `claude --append-system-prompt-file '/x.md'`])).toBe('/x.md');
    expect(appendSystemPromptFileOf(`claude 'go'`)).toBeUndefined();
    expect(appendSystemPromptFileOf(undefined)).toBeUndefined();
  });
});

describe('what Tars injects (C9, C10)', () => {
  it('is hashed as injected, under its own name', () => {
    expect(injectedEntry('guide', 'How Tars works.')).toEqual({ path: INJECTED.guide, sha256: sha(Buffer.from('How Tars works.', 'utf8')) });
  });

  it('noted before a spawn, is taken by that spawn once, and not past its window', () => {
    notePromptInjection('a1', 'guide', 'G', 1000);
    notePromptInjection('a1', 'memory', 'M', 1000);
    expect(takePromptInjections('a1', 2000)).toEqual([injectedEntry('guide', 'G'), injectedEntry('memory', 'M')]);
    expect(takePromptInjections('a1', 2000)).toEqual([]);
    notePromptInjection('a2', 'guide', 'G', 1000);
    expect(takePromptInjections('a2', 1000 + 61_000)).toEqual([]);
    expect(takePromptInjections('a2', 1000)).toEqual([]);
  });

  it('noted twice before one spawn, keeps the first', () => {
    notePromptInjection('a3', 'guide', 'first', 1000);
    notePromptInjection('a3', 'guide', 'second', 1001);
    expect(takePromptInjections('a3', 1002)).toEqual([injectedEntry('guide', 'first')]);
  });

  it('added to a list, once, the first kept, the global hash moving with it', () => {
    const files = [{ path: './AGENTS.md', sha256: null }];
    const once = withInjected(files, injectedEntry('bootstrap', 'B'));
    expect(once).toEqual([...files, injectedEntry('bootstrap', 'B')]);
    expect(withInjected(once, injectedEntry('bootstrap', 'B2'))).toBe(once);
    expect(startContextOf('claude', once).sha256).not.toBe(startContextOf('claude', files).sha256);
    expect(files).toHaveLength(1);
  });

  it('goes to the session already open when it takes it, else waits for the next spawn (C11)', () => {
    const taken: string[] = [];
    setOpenSessionSink((agentId, entry) => {
      if (agentId !== 'open') return false;
      taken.push(entry.path);
      return true;
    });
    try {
      notePromptInjection('open', 'guide', 'G', 1000);
      expect(taken).toEqual([INJECTED.guide]);
      expect(takePromptInjections('open', 1000)).toEqual([]);
      notePromptInjection('closed', 'guide', 'G', 1000);
      expect(takePromptInjections('closed', 1000)).toEqual([injectedEntry('guide', 'G')]);
    } finally {
      setOpenSessionSink(undefined);
    }
  });
});

const skill = (dir: string, name: string, text = `---\nname: ${name}\ndescription: ${name}\n---\n`) => write(path.join(dir, name, 'SKILL.md'), text);
const labels = (binary: string, cwd = project, env: Record<string, string | undefined> = {}) =>
  inSandbox(ctxOf(binary, cwd, env).files.map(f => f.path), cwd);
const entry = (binary: string, label: string, cwd = project, env: Record<string, string | undefined> = {}) =>
  ctxOf(binary, cwd, env).files.find(f => f.path === label);
/** Whether this process can be refused a read (root reads anything; Windows has no chmod 000). */
const permissionsBite = process.platform !== 'win32' && process.getuid?.() !== 0;

describe('skills, as each CLI lists them at its start (C12, C20)', () => {
  let sub: string;
  beforeEach(() => {
    sub = path.join(project, 'pkg');
    skill(path.join(project, '.agents', 'skills'), 'repo-agents');
    write(path.join(project, '.agents', 'skills', 'repo-agents', 'notes.md'), 'beside the skill');
    fs.mkdirSync(path.join(project, '.agents', 'skills', 'no-skill-file'), { recursive: true });
    skill(path.join(project, '.codex', 'skills'), 'repo-codex');
    skill(path.join(project, '.qwen', 'skills'), 'repo-qwen');
    skill(path.join(project, '.claude', 'skills'), 'repo-claude');
    skill(path.join(project, '.opencode', 'skills'), 'repo-opencode');
    skill(path.join(project, '.opencode', 'skill'), 'repo-opencode1');
    skill(path.join(project, '.pi', 'skills'), 'repo-pi');
    skill(path.join(sub, '.agents', 'skills'), 'sub-agents');
    skill(path.join(home, 'code', '.agents', 'skills'), 'above-repo');
    skill(path.join(home, '.agents', 'skills'), 'home-agents');
    skill(path.join(home, '.claude', 'skills'), 'home-claude');
    skill(path.join(home, '.codex', 'skills'), 'home-codex');
    skill(path.join(home, '.qwen', 'skills'), 'home-qwen');
    skill(path.join(home, '.pi', 'agent', 'skills'), 'home-pi');
    skill(path.join(home, '.config', 'opencode', 'skills'), 'home-opencode');
    skill(path.join(home, '.config', 'opencode', 'skill'), 'home-opencode1');
  });
  const skillsOf = (binary: string, cwd: string) => labels(binary, cwd).filter(l => l.includes('/skills/') || l.includes('/skill/'));

  it('codex: .agents/skills and .codex/skills from the repository\'s root to its folder, its own, ~/.agents/skills', () => {
    expect(skillsOf('codex', sub)).toEqual([
      'repo:.agents/skills/sub-agents/SKILL.md',
      'repo:../.agents/skills/repo-agents/SKILL.md', 'repo:../.codex/skills/repo-codex/SKILL.md',
      'user:~/.codex/skills/home-codex/SKILL.md', 'user:~/.agents/skills/home-agents/SKILL.md',
    ]);
  });

  it('qwen: its folder\'s .qwen/skills and .agents/skills only, ~/.qwen/skills, ~/.agents/skills', () => {
    expect(skillsOf('qwen', project)).toEqual([
      'repo:.qwen/skills/repo-qwen/SKILL.md', 'repo:.agents/skills/repo-agents/SKILL.md',
      'user:~/.qwen/skills/home-qwen/SKILL.md', 'user:~/.agents/skills/home-agents/SKILL.md',
    ]);
    expect(skillsOf('qwen', sub)).toEqual([
      'repo:.agents/skills/sub-agents/SKILL.md',
      'user:~/.qwen/skills/home-qwen/SKILL.md', 'user:~/.agents/skills/home-agents/SKILL.md',
    ]);
  });

  it('pi: its agent folder\'s and ~/.agents/skills, none of the project\'s', () => {
    expect(skillsOf('pi', sub)).toEqual(['user:~/.pi/agent/skills/home-pi/SKILL.md', 'user:~/.agents/skills/home-agents/SKILL.md']);
  });

  it('opencode: four folders from its folder to the repository\'s root, its config\'s two, ~/.agents and ~/.claude', () => {
    expect(skillsOf('opencode', sub)).toEqual([
      'repo:.agents/skills/sub-agents/SKILL.md',
      'repo:../.opencode/skills/repo-opencode/SKILL.md', 'repo:../.opencode/skill/repo-opencode1/SKILL.md',
      'repo:../.agents/skills/repo-agents/SKILL.md', 'repo:../.claude/skills/repo-claude/SKILL.md',
      'user:~/.config/opencode/skills/home-opencode/SKILL.md', 'user:~/.config/opencode/skill/home-opencode1/SKILL.md',
      'user:~/.agents/skills/home-agents/SKILL.md', 'user:~/.claude/skills/home-claude/SKILL.md',
    ]);
  });

  it('hashes the SKILL.md\'s bytes, and a change to it moves the global hash', () => {
    const label = 'user:~/.agents/skills/home-agents/SKILL.md';
    const before = ctxOf('codex');
    expect(before.files.find(f => f.path === label)?.sha256).toBe(sha(fs.readFileSync(path.join(home, '.agents', 'skills', 'home-agents', 'SKILL.md'))));
    skill(path.join(home, '.agents', 'skills'), 'home-agents', 'changed');
    expect(ctxOf('codex').sha256).not.toBe(before.sha256);
  });
});

describe('qwen\'s rules, imports and context.fileName (C13, C14, C15, C20)', () => {
  it('lists every .md of .qwen/rules from the repository\'s root to its folder, and of ~/.qwen/rules, sub-folders included', () => {
    const sub = path.join(project, 'pkg');
    write(path.join(project, '.qwen', 'rules', 'base.md'), 'b');
    write(path.join(project, '.qwen', 'rules', 'deep', 'n.md'), 'n');
    write(path.join(project, '.qwen', 'rules', 'cond.md'), '---\npaths:\n  - "**/*.ts"\n---\nc');
    write(path.join(home, '.qwen', 'rules', 'r.md'), 'r');
    const rules = labels('qwen', sub).filter(l => l.includes('/rules/'));
    expect(rules).toEqual([
      'repo:../.qwen/rules/base.md', 'repo:../.qwen/rules/cond.md', 'repo:../.qwen/rules/deep/n.md',
      'user:~/.qwen/rules/r.md',
    ]);
    const qwenHome = path.join(root, 'qwen-home');
    write(path.join(qwenHome, 'rules', 'x.md'), 'x');
    expect(labels('qwen', project, { QWEN_HOME: qwenHome })).toContain('user:$QWEN_HOME/rules/x.md');
  });

  it('lists what QWEN.md and AGENTS.md import with @, under the importer\'s label, once, inside its repository', () => {
    write(path.join(project, 'QWEN.md'), 'Read @docs/style.md and @missing.md and mail@example.com, then @../../outside.md\n');
    write(path.join(project, 'docs', 'style.md'), 'Style. See @./deeper.md\n');
    write(path.join(project, 'docs', 'deeper.md'), 'Deeper. Back to @style.md\n');
    write(path.join(home, 'outside.md'), 'outside the repository');
    const files = ctxOf('qwen').files;
    expect(files.filter(f => f.path.includes('#import'))).toEqual([
      { path: 'repo:QWEN.md#import-1', sha256: sha('Style. See @./deeper.md\n') },
      { path: 'repo:QWEN.md#import-1#import-1', sha256: sha('Deeper. Back to @style.md\n') },
    ]);
  });

  it('reads context.fileName from its settings: it replaces QWEN.md and AGENTS.md; an empty list keeps them', () => {
    write(path.join(project, 'CONTEXT.md'), 'c');
    write(path.join(home, '.qwen', 'settings.json'), JSON.stringify({ context: { fileName: ['CONTEXT.md'] } }));
    expect(labels('qwen').filter(l => !l.includes('/rules/') && !l.includes('/skills/'))).toEqual(['repo:CONTEXT.md', 'user:~/.qwen/CONTEXT.md']);
    write(path.join(home, '.qwen', 'settings.json'), JSON.stringify({ context: { fileName: [] } }));
    expect(labels('qwen')).toEqual(['repo:QWEN.md', 'repo:AGENTS.md', 'user:~/.qwen/QWEN.md', 'user:~/.qwen/AGENTS.md']);
  });

  it('lists no QWEN.md below its folder, nor .qwen/QWEN.md', () => {
    write(path.join(project, 'other', 'QWEN.md'), 'below');
    write(path.join(project, '.qwen', 'QWEN.md'), 'dot');
    expect(labels('qwen')).toEqual(['repo:QWEN.md', 'repo:AGENTS.md', 'user:~/.qwen/QWEN.md', 'user:~/.qwen/AGENTS.md']);
  });
});

describe('codex\'s config.toml, and one file per folder (C16, C17, C20)', () => {
  it('reads the fallback names after AGENTS.md, and hashes the instructions file and developer_instructions under the config\'s keys', () => {
    write(path.join(project, 'CONTEXT.md'), 'fallback');
    const instructions = path.join(root, 'elsewhere', 'base.md');
    write(instructions, 'base instructions');
    write(path.join(home, '.codex', 'config.toml'), [
      'project_doc_fallback_filenames = ["CONTEXT.md"]',
      'developer_instructions = "Be careful."',
      `model_instructions_file = ${JSON.stringify(instructions)}`,
      '',
    ].join('\n'));
    const files = ctxOf('codex').files;
    expect(files).toContainEqual({ path: 'repo:CONTEXT.md', sha256: sha('fallback') });
    expect(files).toContainEqual({ path: 'repo:AGENTS.md', sha256: null });
    expect(files).toContainEqual({ path: 'user:~/.codex/config.toml#model_instructions_file', sha256: sha('base instructions') });
    expect(files).toContainEqual({ path: 'user:~/.codex/config.toml#developer_instructions', sha256: sha(Buffer.from('Be careful.', 'utf8')) });
    for (const f of files) expect(f.path.includes(root), f.path).toBe(false);
  });

  it('a config.toml that is not TOML is unreadable', () => {
    write(path.join(home, '.codex', 'config.toml'), 'this is = = not toml [');
    expect(entry('codex', 'user:~/.codex/config.toml')).toEqual({ path: 'user:~/.codex/config.toml', sha256: UNREADABLE });
  });

  it('codex reads AGENTS.override.md alone when it is there; pi AGENTS.md, else CLAUDE.md, in each folder', () => {
    write(path.join(project, 'AGENTS.override.md'), 'o');
    write(path.join(project, 'AGENTS.md'), 'a');
    expect(labels('codex').slice(0, 1)).toEqual(['repo:AGENTS.override.md']);
    expect(labels('codex')).not.toContain('repo:AGENTS.md');
    write(path.join(project, 'CLAUDE.md'), 'c');
    write(path.join(home, 'code', 'CLAUDE.md'), 'above');
    write(path.join(home, '.pi', 'agent', 'CLAUDE.md'), 'pi claude');
    expect(labels('pi')).toEqual([
      'repo:AGENTS.md', 'repo:../CLAUDE.md',
      'user:~/.pi/agent/AGENTS.md', 'user:~/.pi/agent/CLAUDE.md', 'user:~/.pi/agent/SYSTEM.md', 'user:~/.pi/agent/APPEND_SYSTEM.md',
    ]);
    expect(entry('pi', 'user:~/.pi/agent/AGENTS.md')?.sha256).toBeNull();
  });

  it('lists none of what the measure found unread: pi\'s .pi/SYSTEM.md, codex\'s prompts and ~/.claude/skills', () => {
    write(path.join(project, '.pi', 'SYSTEM.md'), 's');
    write(path.join(project, '.pi', 'APPEND_SYSTEM.md'), 'a');
    write(path.join(home, '.codex', 'prompts', 'p.md'), 'p');
    skill(path.join(home, '.claude', 'skills'), 'home-claude');
    expect(labels('pi').some(l => l.includes('.pi/SYSTEM') || l.includes('.pi/APPEND'))).toBe(false);
    expect(labels('codex').some(l => l.includes('prompts') || l.includes('.claude'))).toBe(false);
  });
});

describe('opencode\'s Claude Code fallback and its config\'s instructions (C18)', () => {
  it('reads CLAUDE.md when no AGENTS.md is there, and ~/.claude/CLAUDE.md when its config folder has none', () => {
    write(path.join(project, 'CLAUDE.md'), 'c');
    write(path.join(home, '.claude', 'CLAUDE.md'), 'hc');
    expect(labels('opencode')).toEqual(['repo:AGENTS.md', 'repo:CLAUDE.md', 'user:~/.config/opencode/AGENTS.md', 'user:~/.claude/CLAUDE.md']);
    expect(entry('opencode', 'repo:CLAUDE.md')?.sha256).toBe(sha('c'));
    write(path.join(project, 'AGENTS.md'), 'a');
    write(path.join(home, '.config', 'opencode', 'AGENTS.md'), 'ga');
    expect(labels('opencode')).toEqual(['repo:AGENTS.md', 'user:~/.config/opencode/AGENTS.md']);
  });

  it('lists a config\'s instructions as unresolved, under the config\'s label', () => {
    write(path.join(project, 'opencode.json'), JSON.stringify({ instructions: ['extra/*.md'] }));
    write(path.join(home, '.config', 'opencode', 'opencode.jsonc'), '{\n  // mine\n  "instructions": ["~/notes.md"]\n}\n');
    const outside = path.join(root, 'elsewhere', 'oc.json');
    write(outside, JSON.stringify({ instructions: ['x.md'] }));
    const files = ctxOf('opencode', project, { OPENCODE_CONFIG: outside }).files;
    expect(files).toContainEqual({ path: 'repo:opencode.json#instructions', sha256: UNRESOLVED });
    expect(files).toContainEqual({ path: 'user:~/.config/opencode/opencode.jsonc#instructions', sha256: UNRESOLVED });
    expect(files).toContainEqual({ path: 'user:$OPENCODE_CONFIG#instructions', sha256: UNRESOLVED });
    write(path.join(project, 'opencode.json'), JSON.stringify({ model: 'x' }));
    expect(ctxOf('opencode').files.map(f => f.path)).not.toContain('repo:opencode.json#instructions');
  });
});

describe('absent or unreadable (C19)', () => {
  it('a folder in a file\'s place is unreadable, never absent; a path through a file is absent', () => {
    fs.mkdirSync(path.join(project, 'AGENTS.md'));
    expect(entry('codex', 'repo:AGENTS.md')).toEqual({ path: 'repo:AGENTS.md', sha256: UNREADABLE });
    const notADir = path.join(root, 'codex-home-is-a-file');
    write(notADir, 'x');
    expect(entry('codex', 'user:$CODEX_HOME/AGENTS.md', project, { CODEX_HOME: notADir })?.sha256).toBeNull();
  });

  it.skipIf(!permissionsBite)('a file or a skills folder it may not read is unreadable', () => {
    write(path.join(project, 'AGENTS.md'), 'secret');
    fs.chmodSync(path.join(project, 'AGENTS.md'), 0o000);
    const skills = path.join(home, '.agents', 'skills');
    skill(skills, 'locked');
    fs.chmodSync(skills, 0o000);
    try {
      expect(entry('codex', 'repo:AGENTS.md')?.sha256).toBe(UNREADABLE);
      expect(entry('codex', 'user:~/.agents/skills')?.sha256).toBe(UNREADABLE);
    } finally {
      fs.chmodSync(path.join(project, 'AGENTS.md'), 0o644);
      fs.chmodSync(skills, 0o755);
    }
  });

  it('every hash is 64 hex, null, unreadable or unresolved, and every label is typed, in a full tree', () => {
    write(path.join(project, 'QWEN.md'), 'See @a.md\n');
    write(path.join(project, 'a.md'), 'a');
    write(path.join(project, 'opencode.json'), '{"instructions":["x"]}');
    write(path.join(home, '.codex', 'config.toml'), 'developer_instructions = "d"\n');
    skill(path.join(home, '.agents', 'skills'), 's');
    write(path.join(home, '.qwen', 'rules', 'r.md'), 'r');
    fs.mkdirSync(path.join(project, 'CLAUDE.md'));
    for (const binary of ['claude', 'codex', 'gemini', 'qwen', 'pi', 'opencode']) {
      for (const f of ctxOf(binary).files) {
        expect(f.sha256 === null || /^[0-9a-f]{64}$/.test(f.sha256) || f.sha256 === UNREADABLE || f.sha256 === UNRESOLVED, `${binary} ${f.path} ${f.sha256}`).toBe(true);
        expect(f.path, f.path).toMatch(/^(repo:(\.\.\/)*[^/\\~$][^\\]*|user:(~\/|\$[A-Z_]+[/#])[^\\]+|tars:[a-z-]+(\.md)?|tars:CLAUDE\.md)$/);
        expect(f.path.includes(root), f.path).toBe(false);
      }
    }
    expect(UNREADABLE).not.toBe(UNRESOLVED);
  });
});
