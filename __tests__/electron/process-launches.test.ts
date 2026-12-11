import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

/**
 * Every command the main process starts outside an agent's terminal ends with the quit (BAC-670, the class).
 *
 * On Linux, two `codex login status` left running by a quit held the pipes Playwright hands Electron, and app.close()
 * never ended: a command started with a bare execFile, exec or spawn ran on after Tars, its timeout a timer of Tars's,
 * gone with it. Each now goes through electron/core/held-exec.ts (a group of its own, ended whole at its timeout and
 * at the quit, refused once the quit has begun: held-exec-quit.test.ts), or holds its child for the quit itself, or is
 * named below with the reason it may outlive the quit.
 *
 * How it fails, written before the code (11/12):
 * 1. A file of electron/ starts a process with child_process's exec, execFile, spawn or fork (imported, required, or
 *    imported at run time) and is neither held-exec.ts nor named below.
 * 2. A file named below no longer starts one: its entry is stale, and the next launch added there would pass unseen.
 * The sync forms (execFileSync, execSync, spawnSync) block the main process until they end, and cannot outlive it.
 */

const ELECTRON = path.join(__dirname, '../../electron');
const LAUNCHERS = new Set(['exec', 'execFile', 'spawn', 'fork']);

/** Each file allowed its own launch, and why. */
const OWN_LAUNCH: Record<string, string> = {
  'core/held-exec.ts': 'the launch every other command goes through',
  'core/version-probe.ts': 'probeCli: its own group, held for the quit (holdForQuit), refused once it has begun',
  'providers/codex-cli.ts': 'the login shell asked for CODEX_HOME: its own group, held for the quit, refused during it',
  'services/claude-accounts/auth.ts': '`claude auth`: its own group, ended by the quit (endAuthCommands)',
  'services/claude-accounts/usage-probe.ts': 'the usage probe: ended by the quit (endUsageProbes)',
  'services/acp/client.ts': 'the process table the quit itself reads to end the terminals, and the ACP runs the quit ends (endAcpRunsOnQuit)',
  'platform/kill-tree.ts': 'what the quit ends process trees with: refusing it during the quit would leave them',
  'core/pty-kill.ts': 'Windows: the helper a terminal\'s kill forks, the quit\'s own',
  'platform/owner-only.ts': 'Windows: icacls on a file Tars writes, the quit\'s own saves included',
  'services/mcp-shared.ts': 'the shared MCP servers: ended by the quit (stopSharedMcp)',
  'utils/open-terminal.ts': 'the terminal window the user asked for: it outlives Tars by design',
  'services/cli-updater.ts': 'a CLI update ended half way leaves the CLI broken: it finishes, and none starts once the quit has begun',
  'services/worktree-deps.ts': 'a node_modules clone ended half way looks whole and is not: cp finishes, and none starts once the quit has begun',
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'dist' || entry.name === 'node_modules' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

const isChildProcess = (spec: ts.Node | undefined) => !!spec && ts.isStringLiteral(spec) && /^(node:)?child_process$/.test(spec.text);

/** The launchers a file takes from child_process, however it takes them. */
function launchersOf(file: string): string[] {
  const src = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const fromBinding = (name: ts.BindingName | undefined) => {
    if (!name) return;
    if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : '';
        if (LAUNCHERS.has(key)) found.add(key);
      }
    } else {
      found.add('the whole module');
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isChildProcess(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) if (!el.isTypeOnly && LAUNCHERS.has((el.propertyName ?? el.name).text)) found.add((el.propertyName ?? el.name).text);
      } else if (bindings || node.importClause?.name) {
        found.add('the whole module');
      }
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && isChildProcess(node.arguments[0])) {
      let up: ts.Node = node.parent;
      while (up && (ts.isAwaitExpression(up) || ts.isParenthesizedExpression(up))) up = up.parent;
      if (up && ts.isVariableDeclaration(up)) fromBinding(up.name);
      else found.add('the whole module');
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return [...found].sort();
}

const launches = new Map(sources(ELECTRON)
  .map(file => [path.relative(ELECTRON, file).split(path.sep).join('/'), launchersOf(file)] as const)
  .filter(([, names]) => names.length > 0));

describe('every command the main process starts ends with the quit', () => {
  it('1. no file starts one around held-exec.ts but those named with their reason', () => {
    const around = [...launches].filter(([file]) => !(file in OWN_LAUNCH)).map(([file, names]) => `${file}: ${names.join(', ')}`);
    expect(around, 'started with child_process, not held for the quit (use core/held-exec.ts)').toEqual([]);
  });

  it('2. every file named still starts one', () => {
    expect(Object.keys(OWN_LAUNCH).filter(file => !launches.has(file)), 'named, and starting nothing').toEqual([]);
  });
});
