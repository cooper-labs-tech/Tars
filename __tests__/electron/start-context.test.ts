import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  instructionFilesOf, hashedFiles, startContextOf, injectedEntry, withInjected, appendSystemPromptFileOf,
  notePromptInjection, takePromptInjections, setOpenSessionSink, INJECTED,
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
      'repo:AGENTS.md', 'repo:CLAUDE.md', 'user:~/.config/opencode/AGENTS.md',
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
