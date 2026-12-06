import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

/**
 * No Electron call that 45 deprecates or 46 removes, anywhere Tars's own code runs.
 *
 * Read from Electron 45.6.1's typings (each member marked @deprecated) and Electron's breaking-changes.md (46.0
 * removes the sync safeStorage calls; 47.0 removes console-message's positional arguments), 2026-12-06.
 *
 * How it reads: by the compiler, never by line (the Audit's M1 and M2 on #791, which planted fourteen forms a line
 * regex let through, and found 175 lines of code a hand-made comment stripper never read).
 * - A member: TypeScript's own deprecation diagnostics (6385, 6387) on the installed Electron's typings, for every
 *   reference that resolves to a declaration of electron.d.ts, however it is reached: destructured, aliased, renamed,
 *   `?.`, brackets, over several lines, in a .js, .cjs or .mjs file too (checkJs). The next Electron's new @deprecated
 *   members are flagged with no list to edit.
 * - A listener: a parameter is not a reference, so the compiler says nothing of a positional one. Every on, once,
 *   addListener, prependListener or prependOnceListener call whose event, a literal or a constant, is one whose
 *   positional arguments 45.6.1 deprecates must be given an inline function of at most one parameter, not a rest:
 *   anything else (two parameters, a rest, a named handler, a call) is flagged.
 * - BrowserView by name: the class is deprecated, its constructor carries no mark.
 *
 * How it fails, written before the code:
 * 1. A sync safeStorage call (isEncryptionAvailable, encryptString, decryptString) lands in the main process:
 *    deprecated in 45 and gone in 46, where it is not a function, so whatever it seals throws at its first read or
 *    write. The async calls (isAsyncEncryptionAvailable, encryptStringAsync, decryptStringAsync) open what the sync
 *    ones sealed.
 * 2. A listener reads the URL that will-navigate, will-redirect, did-start-navigation or did-redirect-navigation pass
 *    as their second argument, deprecated: an Electron that stops passing it leaves the URL undefined, and the
 *    window's navigation guard throws instead of deciding (hardenWindow, security-hardening.test.ts).
 * 3. console-message's positional level, message, line and sourceId are read: gone in 47. Or Notification's action
 *    (actionIndex, selectionIndex) and reply (reply), deprecated too (the Audit's N1).
 * 4. Another member 45.6.1's typings mark deprecated is called: BrowserView and the window's BrowserView methods, the
 *    protocol register and intercept family, webContents' history methods (now navigationHistory), session's
 *    extension and preload methods (now session.extensions and registerPreloadScript), NativeImage.getBitmap,
 *    systemPreferences.accessibilityDisplayShouldReduceTransparency, ServiceWorkers.getFromVersionID, the
 *    enableDeprecatedPaste preference.
 * 5. The scan misses a place Tars's code runs from: electron/ (its compiled dist/ aside), mods/, scripts/ and the
 *    MCP servers' src/.
 * 6. The scan flags the replacements, or a comment that names an old call. Or it misses an old call in a form a line
 *    does not show: destructured, aliased, a renamed import, `?.`, brackets, over several lines, a destructured or
 *    rest event, a named handler, a template literal event, code after a comment or a string holding `/*`.
 * 7. The listener rule's edges (the Audit's N3 and N4 on #791). It flags an emitter that is not Electron's: 'reply'
 *    and 'action' are common event names, and a socket's or an EventEmitter's `.on('reply', (a, b) => ...)` is no
 *    deprecated call (P6). Or, fixed, it lets through a receiver the compiler cannot type, which may be Electron's. Or
 *    it misses a listener in two shapes written on purpose: a callee in brackets, `webContents['on'](...)` (P7), and a
 *    function of one parameter that reads the rest through `arguments`, its own or from an arrow inside it (P8).
 *    Or it takes a nested function's own `arguments`, or a property named arguments, for the listener's.
 * 8. The receiver rule reads only the type's own declaration (the Audit's N5 on #791): a class of Tars's own that
 *    extends one of Electron's emitters, `class Shout extends Notification {}` (P9), declares its type in Tars's file,
 *    and its 'reply' passes. So do a class that extends that one, a generic class over one, an interface that extends
 *    one, and a type parameter constrained to one. Or, fixed, the same reading flags a class or a type parameter whose
 *    bases are not Electron's (EventEmitter).
 */

const ROOT = join(__dirname, '..', '..');
const SOURCES = ['electron', 'mods', 'scripts', ...readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => join(d, 'src'))];
const SKIP = new Set(['node_modules', 'dist', '.next', 'out']);
const CODE = /\.(ts|tsx|js|cjs|mjs)$/;

/** The Electron the tree is built against: its typings say what is deprecated. */
const ELECTRON_DTS = join(ROOT, 'node_modules', 'electron', 'electron.d.ts');

/** The events whose positional arguments, after the event, 45.6.1's typings mark deprecated (Notification, WebContents). */
const POSITIONAL_EVENTS = new Set([
  'will-navigate', 'will-redirect', 'did-start-navigation', 'did-redirect-navigation', 'console-message', 'action', 'reply',
]);
const LISTENS = new Set(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']);

/** TypeScript's "'{0}' is deprecated." and "The signature '{0}' of '{1}' is deprecated." */
const DEPRECATED_CODES = new Set([6385, 6387]);

/** The main process's compiler options, JavaScript read and checked too, nothing written. */
function compilerOptions(): ts.CompilerOptions {
  const config = ts.readConfigFile(join(ROOT, 'electron', 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, join(ROOT, 'electron'));
  delete options.rootDir;
  delete options.outDir;
  return { ...options, allowJs: true, checkJs: true, noEmit: true, sourceMap: false, incremental: false };
}

/**
 * Whether a file can reach Electron's API: the main process's, and any other that imports Electron, as TypeScript
 * reads its imports (import, export from, require, import()). The MCP servers, the state mod and the scripts run in
 * Node or in Claude Code, where there is no Electron to call; type-checking them all would also take minutes (the
 * MCP SDK's types).
 */
function reachesElectron({ name, text }: { name: string; text: string }): boolean {
  return name.startsWith('electron/') || ts.preProcessFile(text, true, true).importedFiles.some(f => /^electron(\/|$)/.test(f.fileName));
}

/** Every place in `files` (paths from the repo's root) that calls what Electron deprecates, as `file:line: why`. */
function scan(files: Array<{ name: string; text: string }>): string[] {
  const texts = new Map(files.filter(reachesElectron).map(({ name, text }) => [join(ROOT, name), text]));
  const options = compilerOptions();
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => [...texts.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: file => {
      const text = texts.get(file) ?? ts.sys.readFile(file);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => options,
    getDefaultLibFileName: o => ts.getDefaultLibFilePath(o),
    fileExists: file => texts.has(file) || ts.sys.fileExists(file),
    readFile: file => texts.get(file) ?? ts.sys.readFile(file),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = service.getProgram()!;
  const checker = program.getTypeChecker();
  // What Electron declares is what this file declares, compared as the compiler's own file, never by path: its paths
  // are written with `/` on every system, join()'s with `\` on Windows.
  const electronDts = program.getSourceFile(ELECTRON_DTS);
  if (!electronDts) throw new Error(`the scan cannot read the installed Electron's typings (${ELECTRON_DTS})`);
  const hits: string[] = [];
  for (const [file] of texts) {
    const source = program.getSourceFile(file)!;
    const at = (pos: number) => `${relative(ROOT, file)}:${source.getLineAndCharacterOfPosition(pos).line + 1}`;
    // Members: what the compiler says is deprecated, when what it names is declared by Electron.
    for (const d of service.getSuggestionDiagnostics(file)) {
      if (!DEPRECATED_CODES.has(d.code) || d.start === undefined) continue;
      const declared = service.getDefinitionAtPosition(file, d.start) ?? [];
      if (!declared.some(definition => program.getSourceFile(definition.fileName) === electronDts)) continue;
      hits.push(`${at(d.start)}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    }
    // Listeners, and BrowserView by name.
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === 'BrowserView') hits.push(`${at(node.getStart())}: BrowserView is deprecated`);
      const call = ts.isCallExpression(node) ? listenerCall(node, checker) : undefined;
      if (call?.event) {
        const type = checker.getTypeAtLocation(call.event);
        const name = type.isStringLiteral() ? type.value : undefined;
        if (name && POSITIONAL_EVENTS.has(name) && mayBeElectrons(checker.getTypeAtLocation(call.receiver), electronDts, checker)) {
          const { listener } = call;
          const inline = listener && (ts.isArrowFunction(listener) || ts.isFunctionExpression(listener)) ? listener : undefined;
          const eventAlone = inline && inline.parameters.length <= 1 && !inline.parameters.some(p => p.dotDotDotToken)
            && !(ts.isFunctionExpression(inline) && readsOwnArguments(inline));
          if (!eventAlone) hits.push(`${at(node.getStart())}: '${name}' handed a listener that may read its deprecated positional arguments`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return hits;
}

/**
 * A listener being added: on, once, addListener, prependListener or prependOnceListener, named after a dot or in
 * brackets by a literal or a constant (`x['on'](...)`, the Audit's N4, P7), with what it is called on.
 */
function listenerCall(call: ts.CallExpression, checker: ts.TypeChecker) {
  const callee = call.expression;
  let method: string | undefined;
  if (ts.isPropertyAccessExpression(callee)) method = callee.name.text;
  else if (ts.isElementAccessExpression(callee)) {
    const key = checker.getTypeAtLocation(callee.argumentExpression);
    method = key.isStringLiteral() ? key.value : undefined;
  } else return undefined;
  if (!method || !LISTENS.has(method)) return undefined;
  const [event, listener] = call.arguments;
  return { receiver: callee.expression, event, listener };
}

/**
 * Whether a listener's receiver may be one of Electron's emitters (the Audit's N3, P6): a type electron.d.ts declares,
 * or one the compiler cannot name (any, unknown), which may be one. A socket's or an EventEmitter's 'reply' is not.
 * A class or an interface of Tars's own is Electron's when one of its bases is, however far down, and a type parameter
 * when its constraint is (the Audit's N5, P9).
 */
function mayBeElectrons(type: ts.Type, electronDts: ts.SourceFile, checker: ts.TypeChecker, seen = new Set<ts.Type>()): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  const again = (t: ts.Type) => mayBeElectrons(t, electronDts, checker, seen);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  if (type.isUnionOrIntersection()) return type.types.some(again);
  // By its flag: isTypeParameter() would narrow every other type to never, TypeParameter having Type's shape.
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(type);
    return !!constraint && again(constraint);
  }
  const declarations = (type.getSymbol() ?? type.aliasSymbol)?.declarations ?? [];
  if (declarations.some(d => d.getSourceFile() === electronDts)) return true;
  // A generic class's instance is a reference to it: its bases are the generic class's.
  const declared = (type as ts.TypeReference).target ?? type;
  return declared.isClassOrInterface() && checker.getBaseTypes(declared).some(again);
}

/**
 * Whether a function expression reads its own `arguments` (the Audit's N4, P8): in its body, or in an arrow inside it,
 * whose `arguments` is the function's. Not a nested function's own, nor a property that is named so.
 */
function readsOwnArguments(fn: ts.FunctionExpression): boolean {
  const look = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return false;
    if (ts.isIdentifier(node) && node.text === 'arguments') {
      const { parent } = node;
      if (!((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node)) return true;
    }
    return ts.forEachChild(node, look) ?? false;
  };
  return look(fn.body);
}

function filesUnder(dir: string): string[] {
  const abs = join(ROOT, dir);
  let entries: string[];
  try { entries = readdirSync(abs); } catch { return []; }
  return entries.flatMap(entry => {
    if (SKIP.has(entry)) return [];
    const path = join(abs, entry);
    if (statSync(path).isDirectory()) return filesUnder(relative(ROOT, path));
    return CODE.test(entry) ? [relative(ROOT, path)] : [];
  });
}

describe('Electron calls that 45 deprecates or 46 removes', () => {
  // A type check of the whole main process: about 45 s on a loaded machine.
  it('1 to 5. none in electron/, mods/, scripts/ or the MCP servers\' src/', { timeout: 600_000 }, () => {
    const files = SOURCES.flatMap(filesUnder).map(name => ({ name, text: readFileSync(join(ROOT, name), 'utf-8') }));
    // The scan looks at the main process, the state mod, the scripts and the MCP servers, and reads with the compiler
    // the main process and whatever of the rest imports Electron (5; case 6's planted script shows the second).
    const names = files.map(f => f.name);
    expect(names).toContain('electron/core/window-manager.ts');
    expect(names.some(f => f.startsWith('mods/'))).toBe(true);
    expect(names.some(f => f.startsWith('scripts/'))).toBe(true);
    expect(names.some(f => f.startsWith('mcp-orchestrator/src/'))).toBe(true);
    expect(names.some(f => f.startsWith('electron/dist/'))).toBe(false);
    expect(scan(files)).toEqual([]);
  });

  it('6. the scan flags each old call in every form it can take, and none of its replacements, nor a comment', { timeout: 300_000 }, () => {
    const hits = scan(planted(PLANTED_OLD));
    const missed = PLANTED_OLD.filter(([name]) => !hitIn(hits, name)).map(([name, why]) => `${name}: ${why}`);
    // Both said in one run: what it misses and what it flags wrongly.
    expect.soft(missed, 'old calls the scan does not flag').toEqual([]);
    expect.soft(scan(planted(PLANTED_CURRENT)), 'replacements or comments the scan flags').toEqual([]);
  });
});

/** What every planted file starts with: what its lines name, declared, so the compiler reads them as Tars's code would. */
const PRELUDE = [
  "import { safeStorage, Notification, protocol, session, type BrowserWindow, type NativeImage, type Session } from 'electron';",
  'declare const plain: string; declare const sealed: Buffer; declare const win: BrowserWindow; declare const notification: Notification;',
  'declare const image: NativeImage; declare const ses: Session; declare const dir: string; declare const handler: () => Response;',
  'void safeStorage; void Notification; void protocol; void session; void plain; void sealed; void win; void notification;',
  'void image; void ses; void dir; void handler;',
].join('\n');

/** Each old call, one planted file each, by the form it takes. `scripts/` files are plain JavaScript, with no prelude. */
const PLANTED_OLD: Array<[string, string, string]> = [
  // The plain forms. The sealed store's lines as #726's line wrote them.
  ['electron/planted/sync-available.ts', 'sync safeStorage', 'export function f() { if (!safeStorage.isEncryptionAvailable()) return; }'],
  ['electron/planted/sync-encrypt.ts', 'sync safeStorage', 'export const s = { encrypt: (p: string) => safeStorage.encryptString(p) };'],
  ['electron/planted/sync-decrypt.ts', 'sync safeStorage', 'export const s = { decrypt: (b: Buffer) => safeStorage.decryptString(b) };'],
  ['electron/planted/navigate.ts', 'a positional URL', "win.webContents.on('will-navigate', (event, url) => { void event; void url; });"],
  ['electron/planted/redirect.ts', 'a positional URL', "win.webContents.once(\"will-redirect\", async function (e: Electron.Event, url: string) { void e; void url; });"],
  ['electron/planted/console.ts', 'console-message\'s positions', "win.webContents.on('console-message', (_e, level, message) => { void level; void message; });"],
  ['electron/planted/browser-view.ts', 'BrowserView', "import { BrowserView } from 'electron';\nexport const view = new BrowserView();"],
  ['electron/planted/protocol.ts', 'the protocol family', "protocol.registerFileProtocol('app', () => {});"],
  ['electron/planted/history.ts', 'webContents\' history', 'if (win.webContents.canGoBack()) win.webContents.goBack();'],
  ['electron/planted/extension.ts', 'session\'s extensions', 'export async function f() { await session.defaultSession.loadExtension(dir); }'],
  ['electron/planted/preloads.ts', 'session\'s preloads', "ses.setPreloads(['file']);"],
  ['electron/planted/bitmap.ts', 'getBitmap', 'export const bitmap = image.getBitmap();'],
  // The forms a line could not read (the Audit's M1 on #791, E1 to E14), the comment that hid code (M2), and N1.
  ['electron/planted/e1-destructured.ts', 'E1 destructured', 'const { encryptString } = safeStorage;\nencryptString(plain);'],
  ['electron/planted/e2-aliased.ts', 'E2 aliased', 'const ss = safeStorage;\nss.encryptString(plain);'],
  ['electron/planted/e3-renamed.ts', 'E3 a renamed import', "import { safeStorage as vault } from 'electron';\nvault.decryptString(sealed);"],
  ['electron/planted/e4-optional.ts', 'E4 optional chaining', 'safeStorage?.encryptString(plain);'],
  ['electron/planted/e5-brackets.ts', 'E5 brackets', "safeStorage['encryptString'](plain);"],
  ['electron/planted/e6-two-lines.ts', 'E6 a call over two lines', 'export const p = safeStorage\n  .decryptString(sealed);'],
  ['electron/planted/e7-three-lines.ts', 'E7 a listener over three lines', "win.webContents.on(\n  'will-navigate',\n  (event, url) => { void event; void url; });"],
  ['electron/planted/e8-destructured-event.ts', 'E8 a destructured event', "win.webContents.on('will-navigate', ({ preventDefault }, url) => { void preventDefault; void url; });"],
  ['electron/planted/e9-named.ts', 'E9 a named handler', "function guard(event: Electron.Event, url: string) { void event; void url; }\nwin.webContents.on('will-navigate', guard);"],
  ['electron/planted/e10-rest.ts', 'E10 rest arguments', "win.webContents.on('will-navigate', (...args) => { void args[1]; });"],
  ['electron/planted/e11-template.ts', 'E11 a template literal event', 'win.webContents.on(`will-navigate`, (event, url) => { void event; void url; });'],
  ['electron/planted/e12-history-destructured.ts', 'E12 a destructured history method', 'const { goBack } = win.webContents;\ngoBack();'],
  ['electron/planted/e13-action.ts', 'E13 Notification action', "notification.on('action', (event, index) => { void event; void index; });"],
  ['electron/planted/e14-glob.ts', 'E14 a glob string before a doc comment', "export const glob = 'scripts/*.mjs';\nsafeStorage.encryptString(plain);\n/** the next doc comment */\nexport const after = 1;"],
  ['electron/planted/m2-line-comment.ts', 'M2 a line comment holding /*', '// posts to /api/hooks/*\nsafeStorage.encryptString(plain);\n/** the next doc comment */\nexport const after = 1;'],
  ['electron/planted/n1-reply.ts', 'N1 Notification reply', "notification.on('reply', (event, reply) => { void event; void reply; });"],
  ['scripts/planted-sync.cjs', 'sync safeStorage in a script', "const { safeStorage } = require('electron');\nsafeStorage.encryptString('x');"],
  // The listener rule's edges (7, the Audit's N3 and N4 on #791).
  ['electron/planted/n3-untyped.ts', 'N3 a receiver the compiler cannot type', "(win as any).webContents.on('will-navigate', (event: unknown, url: unknown) => { void event; void url; });"],
  ['electron/planted/n4-brackets.ts', 'N4 a callee in brackets (P7)', "win.webContents['on']('will-navigate', (e, u) => { void e; void u; });"],
  ['electron/planted/n4-arguments.ts', 'N4 arguments read (P8)', "win.webContents.on('will-navigate', function (e) { void e; void arguments[1]; });"],
  ['electron/planted/n4-arguments-arrow.ts', 'N4 arguments read from an arrow inside', "win.webContents.on('will-navigate', function (e) { const url = () => arguments[1]; void e; void url; });"],
  // The receiver's bases and constraints (8, the Audit's N5 on #791).
  ['electron/planted/n5-subclass.ts', 'N5 a class of Tars\'s own over Notification (P9)', "class Shout extends Notification {}\nnew Shout({}).on('reply', (e, reply) => { void e; void reply; });"],
  ['electron/planted/n5-grandchild.ts', 'N5 a class over a class over Notification', "class Shout extends Notification {}\nclass Louder extends Shout {}\nnew Louder({}).on('reply', (e, reply) => { void e; void reply; });"],
  ['electron/planted/n5-generic-class.ts', 'N5 a generic class over Notification', "class Boxed<T> extends Notification { held?: T }\nnew Boxed<string>({}).on('action', (e, index) => { void e; void index; });"],
  ['electron/planted/n5-interface.ts', 'N5 an interface over Notification', "interface Labelled extends Notification { label: string }\ndeclare const labelled: Labelled;\nlabelled.on('reply', (e, reply) => { void e; void reply; });"],
  ['electron/planted/n5-constraint.ts', 'N5 a type parameter constrained to Notification', "export function watch<T extends Notification>(n: T) { n.on('reply', (e, reply) => { void e; void reply; }); }"],
];

/** Each replacement, and comments that name an old call: none flagged. */
const PLANTED_CURRENT: Array<[string, string, string]> = [
  ['electron/planted/async.ts', 'async safeStorage', [
    'export async function f() {',
    '  if (!(await safeStorage.isAsyncEncryptionAvailable())) return;',
    '  const s = await safeStorage.encryptStringAsync(plain);',
    '  const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(s);',
    '  return [result, shouldReEncrypt];',
    '}',
  ].join('\n')],
  ['electron/planted/listeners.ts', 'listeners on the event alone', [
    "win.webContents.on('will-navigate', (event) => { const url = event.url; void url; });",
    "win.webContents.once('will-redirect', function (event) { void event.url; });",
    "win.webContents.on('did-start-navigation', async ({ url }) => { void url; });",
    "win.webContents.on('console-message', (event) => console.log(event.message));",
    "win.webContents.on('will-frame-navigate', (details) => { void details.url; });",
    "win.webContents.on('did-finish-load', () => {});",
  ].join('\n')],
  ['electron/planted/history-now.ts', 'navigationHistory', 'if (win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();'],
  ['electron/planted/extensions-now.ts', 'session.extensions', 'export async function f() { await session.defaultSession.extensions.loadExtension(dir); }'],
  ['electron/planted/protocol-now.ts', 'protocol.handle', "protocol.handle('app', handler);"],
  ['electron/planted/comments.ts', 'comments', [
    '// safeStorage.encryptString(plain) is gone in 46',
    '/**',
    ' * new BrowserView() is deprecated',
    ' */',
    "/* protocol.registerFileProtocol */ protocol.handle('app', handler);",
    "export const text = 'safeStorage.encryptString(plain)';",
  ].join('\n')],
  ['scripts/planted-async.cjs', 'async safeStorage in a script', "const { safeStorage } = require('electron');\nvoid safeStorage.encryptStringAsync('x');"],
  // The listener rule's edges (7): emitters that are not Electron's, P6 as the Audit planted it.
  ['electron/planted/n3-not-electron.ts', 'N3 emitters that are not Electron\'s', [
    "import { EventEmitter } from 'node:events';",
    "new (require('events') as typeof import('events')).EventEmitter().on('reply', (a: unknown, b: unknown) => { void a; void b; });",
    'class Courier extends EventEmitter {}',
    "new Courier().on('action', (kind: string, detail: unknown) => { void kind; void detail; });",
  ].join('\n')],
  ['electron/planted/n5-not-electron.ts', 'N5 bases and constraints that are not Electron\'s', [
    "import { EventEmitter } from 'node:events';",
    'class Courier extends EventEmitter {}',
    'class Runner extends Courier {}',
    "new Runner().on('reply', (a: unknown, b: unknown) => { void a; void b; });",
    "export function relay<T extends EventEmitter>(e: T) { e.on('action', (kind: unknown, detail: unknown) => { void kind; void detail; }); }",
  ].join('\n')],
  ['electron/planted/n4-not-its-arguments.ts', 'N4 arguments that are not the listener\'s', [
    "win.webContents.on('will-navigate', function (event) { const count = function () { return arguments.length; }; void count; void event.url; });",
    "win.webContents.on('will-redirect', function (event) { const call = { arguments: [event.url] }; void call.arguments; });",
  ].join('\n')],
];

/** The planted files, the prelude in front of each TypeScript one. */
function planted(forms: Array<[string, string, string]>): Array<{ name: string; text: string }> {
  return forms.map(([name, , text]) => ({ name, text: name.endsWith('.ts') ? `${PRELUDE}\n${text}` : text }));
}

/** Whether a hit names `file`. */
function hitIn(hits: string[], file: string): boolean {
  return hits.some(hit => hit.startsWith(`${file}:`));
}
