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

  it('6. the scan flags each old call and none of its replacements, nor a comment', () => {
    const planted = [
      // The sealed store's lines as #726's line wrote them.
      'if (!safeStorage.isEncryptionAvailable()) return;',
      'encrypt: plain => safeStorage.encryptString(plain),',
      'decrypt: sealed => safeStorage.decryptString(sealed),',
      'window.webContents.on(\'will-navigate\', (event, url) => {',
      'contents.once("will-redirect", async function (e: Electron.Event, url: string) {',
      'win.webContents.on(\'console-message\', (_e, level, message) => {',
      'const view = new BrowserView();',
      'protocol.registerFileProtocol(\'app\', handler);',
      'if (win.webContents.canGoBack()) win.webContents.goBack();',
      'await session.defaultSession.loadExtension(dir);',
      'ses.setPreloads([file]);',
      'const bitmap = image.getBitmap();',
    ];
    expect(scan([{ name: 'planted.ts', text: planted.join('\n') }])).toHaveLength(planted.length);

    const current = [
      'if (!(await safeStorage.isAsyncEncryptionAvailable())) return;',
      'const sealed = await safeStorage.encryptStringAsync(plain);',
      'const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(sealed);',
      'window.webContents.on(\'will-navigate\', (event) => { const url = event.url; });',
      'win.webContents.on(\'console-message\', (event) => console.log(event.message));',
      'if (win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();',
      'await session.defaultSession.extensions.loadExtension(dir);',
      'protocol.handle(\'app\', handler);',
      '// safeStorage.encryptString(plain) is gone in 46',
      '/**',
      ' * new BrowserView() is deprecated',
      ' */',
      '/* protocol.registerFileProtocol */ protocol.handle(\'app\', handler);',
    ];
    expect(scan([{ name: 'current.ts', text: current.join('\n') }])).toEqual([]);
  });
});
