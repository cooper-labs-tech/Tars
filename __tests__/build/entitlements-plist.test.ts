import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * The macOS entitlements file codesign reads at signing (build/entitlements.mac.plist, electron-builder's
 * mac.entitlements). codesign parses it with AMFIUnserializeXML, which holds to XML 1.0: "--" may not occur inside a
 * comment (§ 2.5). Measured on 01/12: a comment holding "--dangerously-skip-permissions" stopped the signing with
 * "Failed to parse entitlements: AMFIUnserializeXML: syntax error near line 27", so `npm run release` failed. plutil
 * -lint takes the same file as OK: it is not the parser codesign uses, so it is no witness.
 *
 * How it fails, written before the fix:
 * P1. A comment of an entitlements plist holds "--" (a CLI flag quoted, a `--dir` build named) or ends on "-" (which
 *     makes "--->"): codesign refuses the file and the release cannot be signed.
 * P2. On a machine that has it, xmllint's strict parse refuses the file.
 * P3. The file loses the warning that the DYLD entitlement must never be granted again, or grants it.
 */

const BUILD = path.resolve(__dirname, '..', '..', 'build');
const plists = fs.readdirSync(BUILD).filter(f => f.endsWith('.plist')).map(f => path.join(BUILD, f));

/** Every comment's body, with the line it starts on. */
function comments(xml: string): Array<{ line: number; body: string }> {
  const out: Array<{ line: number; body: string }> = [];
  for (const m of xml.matchAll(/<!--([\s\S]*?)-->/g)) {
    out.push({ line: xml.slice(0, m.index).split('\n').length, body: m[1] });
  }
  return out;
}

function hasXmllint(): boolean {
  try {
    execFileSync('xmllint', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('the entitlements plists parse as codesign reads them', () => {
  it('there is at least the macOS entitlements file', () => {
    expect(plists.map(p => path.basename(p))).toContain('entitlements.mac.plist');
  });

  for (const file of plists) {
    const name = path.basename(file);

    it(`P1. ${name}: no comment holds "--" or ends on "-"`, () => {
      const bad = comments(fs.readFileSync(file, 'utf8'))
        .filter(c => c.body.includes('--') || c.body.endsWith('-'))
        .map(c => `line ${c.line}: ${c.body.split('\n').find(l => l.includes('--'))?.trim() ?? c.body.slice(-20)}`);
      expect(bad).toEqual([]);
    });

    it.skipIf(!hasXmllint())(`P2. ${name}: xmllint's strict parse takes it`, () => {
      expect(() => execFileSync('xmllint', ['--noout', file], { stdio: 'pipe' })).not.toThrow();
    });
  }

  it('P3. the DYLD entitlement is not granted, and the warning against it stays', () => {
    const xml = fs.readFileSync(path.join(BUILD, 'entitlements.mac.plist'), 'utf8');
    const keys = [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<key>([^<]+)<\/key>/g)].map(m => m[1]);
    expect(keys).not.toContain('com.apple.security.cs.allow-dyld-environment-variables');
    expect(xml).toMatch(/NOT present: com\.apple\.security\.cs\.allow-dyld-environment-variables/);
    expect(xml).toMatch(/Do not re-add it/);
  });
});
