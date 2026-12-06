import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * The NOTICE a packaged Tars carries: the third-party code it includes, each part's licence, and each upstream's own
 * NOTICE text (the owner's decision of 04/12, for the Apache License 2.0 code taken from Codex).
 *
 * How it fails, written before the NOTICE and the build entry:
 *  1. The packaged app carries no NOTICE: package.json's build.extraResources has no entry putting it at the root of
 *     the app's resources folder, or it was renamed or moved.
 *  2. It carries NOTICE but not what NOTICE points to: Tars's own LICENSE, or the licenses/ folder with the Apache
 *     License's text, which the Apache License requires a copy of.
 *  3. An entry names a source that is not in the tree (NOTICE deleted or moved, licenses/ renamed): electron-builder
 *     packs nothing for it, and nothing fails.
 *  4. A source file says it is taken from another project under its licence (a header "Ported from", "Licensed under
 *     the Apache License", an SPDX line, a copyright of someone other than Tars's), and NOTICE does not name it or its
 *     folder: code vendored later goes unattributed.
 *  5. NOTICE names a part under the Apache License, and licenses/Apache-2.0.txt is missing or is not the licence's
 *     whole text.
 *  And how 4 itself failed, found on #741's Codex file before the PR opened: its header wraps "Licensed under the
 *  Apache" onto two lines, so a scan line by line never saw it; and "electron/services/" read as its folder named,
 *  though it only began another path in NOTICE. Either way an unnamed file passed.
 *  And, from the Audit's gate of #754:
 *  6. Test 4 reads too little: not __tests__ or e2e, where Orca's ported cases live (protocol.test.ts, named nowhere),
 *     and not a header worded "Adapted from", "Copied from", "Derived from", "verbatim", "MIT License", a BSD licence,
 *     or a copyright with no "(c)" ("Copyright 2025 OpenAI"). The next vendored file worded so would pass.
 *  7. Its wider words take Tars's own files for vendored ones, and the list that says which are Tars's own goes stale:
 *     an entry whose file is gone, or no longer reads as vendored, stays and excuses whatever comes next under its name.
 *  8. The packaged app carries neither Electron's licence nor Chromium's (measured on the installed 2.0.6: neither is
 *     in Tars.app). Both are in node_modules/electron/dist, and NOTICE must say where they land.
 *  And, from the Audit's gate of #755 (S2): the fonts next/font downloads at build and the app serves keep their
 *  copyright and their licence's URL, but not its text.
 *  9. A font family the app loads (next/font/google in src/) is named nowhere in NOTICE: a family added later ships
 *     unattributed.
 * 10. NOTICE names a font under the SIL Open Font License, and licenses/OFL-1.1.txt is missing or is not its whole text.
 *  And, from the generated list (scripts/third-party/, the follow-up this PR named):
 * 12. The packaged app carries the list of the npm packages and fonts it ships, generated at build into licenses/, and
 *     NOTICE does not point at it, or points at another file than the one the build writes.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const build = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build as {
  extraResources: (string | { from: string; to?: string; filter?: string[] })[];
};
const entries = build.extraResources.map(e => (typeof e === 'string' ? { from: e, to: e } : { ...e, to: e.to ?? e.from }));
const notice = (): string => fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');

/**
 * Where a vendored file says so, in its first lines: a header's phrase, capitalised ("Copied from", not a settings
 * file "copied from a Mac"), "verbatim" either way, a BSD licence by its name (not a BSD tool).
 */
const VENDORED = new RegExp([
  /\bPorted (from|with)\b/, /\bAdapted from\b/, /\bCopied from\b/, /\bDerived from\b/, /\b[Vv]erbatim\b/,
  /Licensed under the Apache License/, /\bMIT License\b/, /\bBSD[- ](\d-Clause|License|[Ll]icen[cs]ed)\b/, /SPDX-License-Identifier/,
  /Copyright (\(c\) )?\d{4}(?!.*(Cooper Labs|Claude Manager Contributors))/,
].map(r => r.source).join('|'));
const SCANNED = ['electron', 'scripts', 'hooks', 'mods', 'src', 'landing/src', '__tests__', 'e2e',
  ...fs.readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => `${d}/src`)];
const SKIPPED = new Set(['node_modules', 'dist', '.next', 'out']);

/** Tars's own files whose first lines use those words of something of Tars's, each with what it says. */
const OWN: Record<string, string> = {
  'scripts/sandbox-icon.mjs': 'its icon is derived from Tars\'s own mark, public/icon.svg',
  '__tests__/electron/services/api-routes/session-id-shape.test.ts': 'the hooks forward a session id verbatim',
};

/** Electron's licence and Chromium's, from the Electron Tars is built with. */
const ELECTRON_LICENCES = [
  { from: 'node_modules/electron/dist/LICENSE', to: 'licenses/Electron-LICENSE' },
  { from: 'node_modules/electron/dist/LICENSES.chromium.html', to: 'licenses/LICENSES.chromium.html' },
];

function headOf(f: string): string {
  // A header's sentence wraps ("Licensed under the Apache\n * License"): read its lines as one, comment marks dropped.
  return fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').slice(0, 12)
    .map(l => l.replace(/^\s*(\/\*\*?|\*\/?|\/\/|#)?\s*/, '')).join(' ');
}

function sourceFiles(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap(d => {
    if (SKIPPED.has(d.name)) return [];
    const rel = path.posix.join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(rel);
    return /\.(ts|tsx|js|mjs|cjs|sh|go|rs)$/.test(d.name) ? [rel] : [];
  });
}

describe('the third-party NOTICE', () => {
  it('1. the packaged app carries NOTICE at the root of its resources folder', () => {
    expect(entries).toContainEqual(expect.objectContaining({ from: 'NOTICE', to: 'NOTICE' }));
  });

  it('2. and what it points to: LICENSE, and the licenses/ folder', () => {
    expect(entries).toContainEqual(expect.objectContaining({ from: 'LICENSE', to: 'LICENSE' }));
    expect(entries).toContainEqual(expect.objectContaining({ from: 'licenses', to: 'licenses' }));
  });

  it('3. each of those sources is in the tree', () => {
    for (const from of ['NOTICE', 'LICENSE', 'licenses']) expect(fs.existsSync(path.join(ROOT, from)), from).toBe(true);
  });

  it('4. every source file taken from another project is named in NOTICE, or its folder is', () => {
    const vendored = SCANNED.flatMap(sourceFiles).filter(f => !(f in OWN) && VENDORED.test(headOf(f)));
    expect(vendored.length, 'the scan finds the files it is meant to (program-status, ported from Orca)').toBeGreaterThan(0);
    const text = notice();
    // A path counts as named when it stands whole: "electron/services/" inside "electron/services/load-sandbox.ts"
    // names neither the folder nor anything else in it. A full stop after a path ends the sentence, not the path.
    const names = (p: string): boolean => new RegExp(`${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-]|\\.\\w)`).test(text);
    const unnamed = vendored.filter(f => !names(f) && !names(`${path.posix.dirname(f)}/`));
    expect(unnamed).toEqual([]);
  });

  it('5. an Apache License part comes with the licence\'s whole text', () => {
    if (!/Apache License, Version 2\.0/.test(notice())) return;
    const licence = fs.readFileSync(path.join(ROOT, 'licenses', 'Apache-2.0.txt'), 'utf8');
    expect(licence).toMatch(/^\s*Apache License\s+Version 2\.0, January 2004/);
    expect(licence).toContain('END OF TERMS AND CONDITIONS');
  });

  it('6. the scan reads the tests and every way a header says it was taken', () => {
    const words = ['Ported with the code from Orca', 'Adapted from x', 'Copied from x', 'Derived from x', 'kept Verbatim',
      'the MIT License', 'BSD-3-Clause', 'the BSD License', 'Copyright 2025 OpenAI', 'Copyright (c) 2026 Lovecast Inc.'];
    expect(words.filter(w => !VENDORED.test(w))).toEqual([]);
    expect(['a BSD tool', 'BSD stat\'s form', 'a settings file copied from a Mac', 'Copyright (c) 2026 Cooper Labs']
      .filter(w => VENDORED.test(w))).toEqual([]);
    expect(SCANNED).toEqual(expect.arrayContaining(['__tests__', 'e2e']));
  });

  it('7. each of Tars\'s own files excused from the scan is there, and still reads as vendored', () => {
    const stale = Object.keys(OWN).filter(f => !fs.existsSync(path.join(ROOT, f)) || !VENDORED.test(headOf(f)));
    expect(stale).toEqual([]);
  });

  it('8. Electron\'s licence and Chromium\'s are packaged, and NOTICE says where', () => {
    for (const e of ELECTRON_LICENCES) {
      expect(entries).toContainEqual(expect.objectContaining(e));
      expect(fs.existsSync(path.join(ROOT, e.from)), e.from).toBe(true);
      expect(notice()).toContain(e.to);
    }
  });

  it('9. every font family the app loads is named in NOTICE', () => {
    const families = sourceFiles('src').flatMap(f => {
      const m = fs.readFileSync(path.join(ROOT, f), 'utf8').match(/import\s*\{([^}]*)\}\s*from\s*['"]next\/font\/google['"]/);
      return m ? m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0].replace(/_/g, ' ')).filter(Boolean) : [];
    });
    expect(families.length, 'the scan finds the app\'s fonts (src/app/layout.tsx)').toBeGreaterThan(0);
    // Its own line, "Family: copyright": a name inside another's copyright ("The Instrument Serif Project Authors") is
    // no line of its own.
    expect(families.filter(f => !new RegExp(`^${f}: `, 'm').test(notice()))).toEqual([]);
  });

  it('12. NOTICE points at the generated list, where the build writes it', async () => {
    // @ts-expect-error: an .mjs script of the repo, no types
    const { LIST_NAME, listPath } = await import('../../scripts/third-party/licences.mjs');
    const written = listPath({ appOutDir: '/o', electronPlatformName: 'darwin', productFilename: 'Tars' });
    expect(path.basename(path.dirname(written))).toBe('licenses');
    expect(notice()).toMatch(/^npm packages and fonts \(generated\)$/m);
    expect(notice()).toContain(`licenses/${LIST_NAME}`);
  });

  it('10. a font under the SIL Open Font License comes with the licence\'s whole text', () => {
    if (!/SIL Open Font License/.test(notice())) return;
    const licence = fs.readFileSync(path.join(ROOT, 'licenses', 'OFL-1.1.txt'), 'utf8');
    expect(licence).toMatch(/SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/);
    expect(licence).toContain('OTHER DEALINGS IN THE FONT SOFTWARE.');
  });
});
