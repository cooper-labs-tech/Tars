import { createHash } from 'crypto';
import * as path from 'path';

/**
 * A packaged Tars runs only its own code (the Audit's H2 and H3 on #591). Run first thing in main.ts, before the
 * first window and before Tars starts anything:
 * - started with a debugging switch (--remote-debugging-port or -pipe, a DevTools by another door; --inspect, one for
 *   the main process, beside the fuse that already refuses it), a packaged build quits;
 * - the files that must stay on disk, outside the archive the asar integrity fuse checks (the shell hooks every CLI
 *   runs, electron/resources, the native modules' packages, the MCP bundles, the state mod), are checked against the
 *   hashes written after packing into Resources/unpacked-manifest.json (scripts/unpacked-manifest.cjs). On macOS
 *   that manifest is itself checked against the hash Info.plist carries (TarsUnpackedManifestSHA256), which the
 *   signature seals, as it seals ElectronAsarIntegrity. One file changed or missing, a manifest that is not there or
 *   not the one built: it quits, saying which.
 * A development build is not checked. Its failures: __tests__/electron/core/packaged-integrity.test.ts.
 */

const DEBUGGING = new Set(['remote-debugging-port', 'remote-debugging-pipe', 'debug', 'debug-brk']);

/** The debugging switch on a command line, as Chromium or Node would read it; null when there is none. */
export function debuggingSwitch(argv: readonly string[], platform: NodeJS.Platform = process.platform): string | null {
  for (const word of argv.slice(1)) {
    if (word === '--') return null;
    const m = (platform === 'win32' ? /^(?:--|-|\/)([^=]+)/ : /^(?:--|-)([^=]+)/).exec(word);
    if (!m) continue;
    const name = m[1].toLowerCase();
    if (DEBUGGING.has(name) || name === 'inspect' || name.startsWith('inspect-')) return word;
  }
  return null;
}

export interface UnpackedManifest { version: 1; files: Record<string, string> }

function isManifest(m: unknown): m is UnpackedManifest {
  return !!m && typeof m === 'object' && (m as UnpackedManifest).version === 1
    && !!(m as UnpackedManifest).files && typeof (m as UnpackedManifest).files === 'object';
}

/** A manifest entry: relative to the resources folder, forward slashes, never climbing out. */
function safeEntry(rel: string): boolean {
  return !!rel && !rel.startsWith('/') && !rel.includes('\\') && !/^[a-zA-Z]:/.test(rel)
    && rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** What differs between the manifest and the unpacked files on disk; empty when they are as built. */
export function unpackedProblems(manifest: unknown, resourcesPath: string, read: (file: string) => Buffer): string[] {
  if (!isManifest(manifest)) return ['no manifest of the unpacked files'];
  const problems: string[] = [];
  for (const [rel, expected] of Object.entries(manifest.files)) {
    if (!safeEntry(rel)) { problems.push(`refused: ${rel}`); continue; }
    let body: Buffer;
    try {
      body = read(path.join(resourcesPath, ...rel.split('/')));
    } catch {
      problems.push(`missing: ${rel}`);
      continue;
    }
    if (createHash('sha256').update(body).digest('hex') !== expected) problems.push(`changed: ${rel}`);
  }
  return problems;
}

export const MANIFEST_FILE = 'unpacked-manifest.json';
const ANCHOR = /<key>TarsUnpackedManifestSHA256<\/key>\s*<string>([0-9a-f]{64})<\/string>/;

/**
 * The manifest beside the archive, and on macOS whether it is the one Info.plist names. `problem` says why it cannot
 * be trusted; then the manifest is null.
 */
export function anchoredManifest(platform: NodeJS.Platform, resourcesPath: string, read: (file: string) => Buffer): { manifest: unknown; problem?: string } {
  let text: Buffer;
  try {
    text = read(path.join(resourcesPath, MANIFEST_FILE));
  } catch {
    return { manifest: null, problem: 'no manifest of the unpacked files' };
  }
  if (platform === 'darwin') {
    let plist = '';
    try { plist = read(path.join(resourcesPath, '..', 'Info.plist')).toString('utf8'); } catch { /* none */ }
    const anchor = ANCHOR.exec(plist)?.[1];
    if (!anchor) return { manifest: null, problem: 'Info.plist names no manifest of the unpacked files' };
    if (createHash('sha256').update(text).digest('hex') !== anchor) {
      return { manifest: null, problem: 'the manifest of the unpacked files is not the one this build was signed with' };
    }
  }
  try {
    return { manifest: JSON.parse(text.toString('utf8')) };
  } catch {
    return { manifest: null, problem: 'the manifest of the unpacked files cannot be read' };
  }
}

export interface IntegrityDeps {
  isPackaged: boolean;
  argv: readonly string[];
  platform: NodeJS.Platform;
  /** The manifest beside the archive (anchoredManifest), or null with why. */
  manifest: unknown;
  manifestProblem?: string;
  resourcesPath: string;
  read: (file: string) => Buffer;
  exit: (code: number) => void;
  showError: (title: string, body: string) => void;
}

const TITLE = 'Tars cannot start';

/** Quits a packaged build started with a debugging switch, or whose unpacked files are not as built. */
export function enforcePackagedIntegrity(deps: IntegrityDeps): void {
  if (!deps.isPackaged) return;
  const sw = debuggingSwitch(deps.argv, deps.platform);
  if (sw) {
    deps.showError(TITLE, `Tars was started with ${sw}, a debugging switch: a packaged Tars never opens a debugging door, so it quits.`);
    deps.exit(1);
    return;
  }
  const problems = deps.manifestProblem ? [deps.manifestProblem] : unpackedProblems(deps.manifest, deps.resourcesPath, deps.read);
  if (problems.length) {
    deps.showError(TITLE, `Some of Tars's own files are not as they were built, so it quits rather than run them:\n${problems.slice(0, 12).join('\n')}${problems.length > 12 ? `\nand ${problems.length - 12} more` : ''}\n\nInstall Tars again from its download.`);
    deps.exit(1);
  }
}
