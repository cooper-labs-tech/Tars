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
 */

const ROOT = path.resolve(__dirname, '..', '..');
const build = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build as {
  extraResources: (string | { from: string; to?: string; filter?: string[] })[];
};
const entries = build.extraResources.map(e => (typeof e === 'string' ? { from: e, to: e } : { ...e, to: e.to ?? e.from }));
const notice = (): string => fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');

/** Where a vendored file says so, in its first lines. */
const VENDORED = /Ported from |Licensed under the Apache License|SPDX-License-Identifier|Copyright \(c\) \d{4}(?!.*(Cooper Labs|Claude Manager Contributors))/;
const SCANNED = ['electron', 'scripts', 'hooks', 'mods', 'src', 'landing/src', ...fs.readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => `${d}/src`)];
const SKIPPED = new Set(['node_modules', 'dist', '.next', 'out']);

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
    const vendored = SCANNED.flatMap(sourceFiles).filter(f => {
      // A header's sentence wraps ("Licensed under the Apache\n * License"): read its lines as one, comment marks dropped.
      const head = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').slice(0, 12)
        .map(l => l.replace(/^\s*(\/\*\*?|\*\/?|\/\/|#)?\s*/, '')).join(' ');
      return VENDORED.test(head);
    });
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
});
