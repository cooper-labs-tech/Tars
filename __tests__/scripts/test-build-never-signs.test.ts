import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A test build never signs. `npm run electron:pack` makes the "Tars Sandbox" build (`npm run sandbox` runs it beside
 * the real Tars). With no identity named, electron-builder looks for a Developer ID in the login keychain and signs
 * with it: a test build then reaches the owner's keychain, may ask for its password, and leaves a build signed as the
 * release is. `-c.mac.identity=null` tells electron-builder to skip signing (measured by the orchestrator on 01/12).
 * Running electron-builder here to show it would be the very keychain access this guards against, so the witness is
 * the command line each script hands to electron-builder.
 *
 * How it fails, written before the fix:
 * S1. A script that builds the sandbox (its product name "Tars Sandbox", or tarsSandbox=true) calls electron-builder
 *     without `-c.mac.identity=null`, so it signs with whatever Developer ID the keychain holds.
 * S2. The identity is set to something other than null (an explicit identity, or "-" for an ad-hoc signature that
 *     codesign still runs).
 * S3. The release scripts lose their signing: `electron:build` or the release script is told identity=null too.
 */

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };

/** Each electron-builder call of a script: the words after it, up to the next `&&`, `;` or `|`. */
function builderCalls(script: string): string[] {
  return script.split(/&&|;|\|\|?/).map(s => s.trim()).filter(s => /(^|\s)electron-builder(\s|$)/.test(s));
}
const isSandbox = (call: string) => /Tars Sandbox|tarsSandbox=true/.test(call);

describe('a test build never signs', () => {
  const sandboxCalls = Object.entries(pkg.scripts).flatMap(([name, s]) => builderCalls(s).filter(isSandbox).map(call => ({ name, call })));

  it('there is a script that builds the sandbox', () => {
    expect(sandboxCalls.map(c => c.name)).toContain('electron:pack');
  });

  it('S1, S2. every sandbox build tells electron-builder to sign with no identity', () => {
    for (const { name, call } of sandboxCalls) {
      const identities = [...call.matchAll(/-c\.mac\.identity=(\S+)/g)].map(m => m[1]);
      expect(identities, `${name}: ${call}`).toEqual(['null']);
    }
  });

  it('S3. the release build keeps its signing', () => {
    for (const name of ['electron:build', 'release']) {
      const s = pkg.scripts[name];
      if (s === undefined) continue;
      expect(s, name).not.toMatch(/mac\.identity=null/);
    }
  });
});
