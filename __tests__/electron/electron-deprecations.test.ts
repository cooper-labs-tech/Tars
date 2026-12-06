import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * No Electron call that 45 deprecates or 46 removes, anywhere Tars's own code runs.
 *
 * Read from Electron 45.6.1's typings (each member marked @deprecated) and Electron's breaking-changes.md (46.0
 * removes the sync safeStorage calls; 47.0 removes console-message's positional arguments), 2026-12-06.
 *
 * How it fails, written before the code:
 * 1. A sync safeStorage call (isEncryptionAvailable, encryptString, decryptString) lands in the main process:
 *    deprecated in 45 and gone in 46, where it is not a function, so whatever it seals throws at its first read or
 *    write. The async calls (isAsyncEncryptionAvailable, encryptStringAsync, decryptStringAsync) open what the sync
 *    ones sealed.
 * 2. A listener reads the URL that will-navigate, will-redirect, did-start-navigation or did-redirect-navigation pass
 *    as their second argument, deprecated: an Electron that stops passing it leaves the URL undefined, and the
 *    window's navigation guard throws instead of deciding (hardenWindow, security-hardening.test.ts).
 * 3. console-message's positional level, message, line and sourceId are read: gone in 47.
 * 4. Another member 45.6.1's typings mark deprecated is called: BrowserView and the window's BrowserView methods, the
 *    protocol register and intercept family, webContents' history methods (now navigationHistory), session's
 *    extension and preload methods (now session.extensions and registerPreloadScript), NativeImage.getBitmap,
 *    systemPreferences.accessibilityDisplayShouldReduceTransparency, ServiceWorkers.getFromVersionID, the
 *    enableDeprecatedPaste preference.
 * 5. The scan misses a place Tars's code runs from: electron/ (its compiled dist/ aside), mods/, scripts/ and the
 *    MCP servers' src/.
 * 6. The scan flags the replacements, or a comment that names an old call.
 */

const ROOT = join(__dirname, '..', '..');
const SOURCES = ['electron', 'mods', 'scripts', ...readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => join(d, 'src'))];
const SKIP = new Set(['node_modules', 'dist', '.next', 'out']);
const CODE = /\.(ts|tsx|js|cjs|mjs)$/;

/** What 45 deprecates or 46 and 47 remove, as a call or a listener would name it. */
const DEPRECATED: Array<[string, RegExp]> = [
  ['sync safeStorage, removed in 46', /\bsafeStorage\.(isEncryptionAvailable|encryptString|decryptString)\s*\(/],
  ['a navigation event\'s positional URL, deprecated',
    /\.(?:on|once|addListener|prependListener)\(\s*['"](?:will-navigate|will-redirect|did-start-navigation|did-redirect-navigation)['"]\s*,\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(\s*[\w$]+\s*(?::[^,)]*)?,/],
  ['console-message\'s positional arguments, removed in 47',
    /\.(?:on|once|addListener|prependListener)\(\s*['"]console-message['"]\s*,\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(\s*[\w$]+\s*(?::[^,)]*)?,/],
  ['BrowserView, deprecated', /\b(?:BrowserView|(?:add|remove|set|get|setTop)BrowserViews?|fromBrowserView)\b/],
  ['the protocol register and intercept family, deprecated',
    /\b(?:register|intercept)(?:File|Buffer|String|Http|Stream)Protocol\b|\bisProtocol(?:Registered|Intercepted)\b|\bun(?:register|intercept)Protocol\b/],
  ['webContents\' history methods, deprecated',
    /\.(?<!navigationHistory\.)(?:canGoBack|canGoForward|canGoToOffset|clearHistory|goBack|goForward|goToIndex|goToOffset)\s*\(/],
  ['session\'s extension and preload methods, deprecated',
    /(?<!extensions)\.(?:loadExtension|removeExtension|getExtension|getAllExtensions|setPreloads|getPreloads)\s*\(/],
  ['other members deprecated in 45.6.1',
    /\.getBitmap\s*\(|\baccessibilityDisplayShouldReduceTransparency\b|\bgetFromVersionID\b|\benableDeprecatedPaste\b/],
];

/** The file's code, its comments blanked line for line, so a line number still points at the file. */
function codeOf(text: string): string[] {
  const blanked = text.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '));
  return blanked.split('\n').map(line => (/^\s*\/\//.test(line) ? '' : line));
}

/** Every line of `files` that names a deprecated member, as `file:line: why`. */
function scan(files: Array<{ name: string; text: string }>): string[] {
  const hits: string[] = [];
  for (const { name, text } of files) {
    codeOf(text).forEach((line, i) => {
      for (const [why, pattern] of DEPRECATED) if (pattern.test(line)) hits.push(`${name}:${i + 1}: ${why}`);
    });
  }
  return hits;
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
  it('1 to 5. none in electron/, mods/, scripts/ or the MCP servers\' src/', () => {
    const files = SOURCES.flatMap(filesUnder);
    // The scan reaches the main process, the state mod and the MCP servers (5).
    expect(files).toContain('electron/core/window-manager.ts');
    expect(files.some(f => f.startsWith('mods/'))).toBe(true);
    expect(files.some(f => f.startsWith('mcp-orchestrator/src/'))).toBe(true);
    expect(files.some(f => f.startsWith('electron/dist/'))).toBe(false);
    expect(scan(files.map(name => ({ name, text: readFileSync(join(ROOT, name), 'utf-8') })))).toEqual([]);
  });

  it('6. the scan flags each old call in every form it can take, and none of its replacements, nor a comment', () => {
    const hits = scan(planted(PLANTED_OLD));
    const missed = PLANTED_OLD.filter(([name]) => !hitIn(hits, name)).map(([name, why]) => `${name}: ${why}`);
    expect(missed, 'old calls the scan does not flag').toEqual([]);
    expect(scan(planted(PLANTED_CURRENT)), 'replacements or comments the scan flags').toEqual([]);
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
];

/** The planted files, the prelude in front of each TypeScript one. */
function planted(forms: Array<[string, string, string]>): Array<{ name: string; text: string }> {
  return forms.map(([name, , text]) => ({ name, text: name.endsWith('.ts') ? `${PRELUDE}\n${text}` : text }));
}

/** Whether a hit names `file`. */
function hitIn(hits: string[], file: string): boolean {
  return hits.some(hit => hit.startsWith(`${file}:`));
}
