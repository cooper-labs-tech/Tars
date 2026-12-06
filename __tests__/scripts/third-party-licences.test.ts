import { describe, it, expect, afterAll, vi } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import fsModule from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
// @ts-expect-error: an .mjs script of the repo, no types
import * as tp from '../../scripts/third-party/licences.mjs';

/**
 * The generated list of the third-party code Tars ships beyond NOTICE's hand-written parts (scripts/third-party/, the
 * follow-up #754 named): the npm packages bundled into the renderer's export, into each of the six MCP bundles, and
 * packed with the main process, plus the fonts the export serves. Generated at build from what was built, never by
 * hand, with each package's licence text and copyright, and refused on a copyleft or unknown licence, listed for review.
 *
 * How it fails, written before the code:
 *  1. A package bundled into a part is left out, or one that is not is put in: each part's list comes from its own
 *     graph (esbuild's metafile for an MCP bundle, Turbopack's module graph for the renderer's chunks, the packed
 *     app.asar's node_modules for the main process), never from package.json or the lockfile.
 *  2. A package's folder is misread from a module's path: a scoped package (@scope/name), one nested in another's
 *     node_modules, a Windows path, a path the graph prefixes with "[project]/"; or a file of Tars's own is taken for
 *     a package.
 *  3. The renderer's graph is not the export's (another build, another config). Rewritten as 14 on 06/12: the chunk by
 *     chunk check this item asked for cannot hold, since Turbopack's graph names the chunks before their final names.
 *  4. A licence is misjudged: an SPDX expression (OR, AND, WITH, parentheses, -or-later, +) or the legacy `licenses`
 *     array is misread; a copyleft licence (GPL, LGPL, AGPL, MPL, EPL, CDDL, EUPL, CC-BY-SA) or an unknown one (none,
 *     "SEE LICENSE IN", "UNLICENSED", anything not on the list) passes. `A OR B` passes on a permissive alternative;
 *     `A AND B` needs both.
 *  5. A copyleft or unknown package fails the build without saying which: every one is listed at once, with its name,
 *     version, licence and the parts that ship it, for review. A reviewed one (scripts/third-party/reviewed.json) passes
 *     only at the version and licence reviewed, and the list says it was reviewed and what was decided.
 *  6. A licence is shortened or lost: a package's licence files go in whole (LICENSE, LICENCE, COPYING, UNLICENSE,
 *     with or without an extension), its NOTICE files with them. A package that ships no licence file gets its declared
 *     licence's standard text from licenses/, saying so; one whose licence has no standard text there is refused.
 *  7. A copyright is lost: the copyright lines of its files (the word followed by a (c), a © or a year, or a (c) or ©
 *     and a year; never a template's), else the package.json author, said so, else "not stated".
 *  8. A font the export serves is left out, or its licence misjudged: each @font-face's woff2 is read (name ID 0, its
 *     copyright; ID 14, its licence's URL, since the files carry no licence text), its family named, its licence's
 *     text carried from licenses/. An unknown licence URL, or a font with no copyright, is refused.
 *  9. Two builds write different lists (the order of the packages or the parts, a date).
 * 10. A licence's own text splits the list or forges a section of it: the titles are marked, as cliproxy's notice's,
 *     and a carried text holding a line of that form is refused.
 * 11. A package shipped by several parts at one version is listed twice, or two versions of one package are merged.
 * 12. The list does not reach the package: electron-builder's afterPack hook, which sees what was packed, writes it
 *     into the resources folder's licenses/, and a refusal fails the pack.
 * 13. (the Audit on #783, the orchestrator's decision: do not ship code Tars does not run) sharp and its native
 *     packages (@img/*, libvips under LGPL-3.0-or-later) are packed because `files` takes all of node_modules, though
 *     nothing the app runs loads them: left out of `files` they must be, at the top and nested under another package,
 *     folders included, without dropping a neighbour (@imgix, sharp-x), unpacked by nothing; and left out only while
 *     nothing the app runs loads sharp and the export serves its images unoptimized.
 * 14. (06/12, two real runs and the orchestrator's decision) The renderer's packages are under-listed, or taken from a
 *     graph that is not the export's, or refused on what cannot be checked:
 *     a. under-listed: read from each chunk's module list alone. Turbopack hoists modules into one another, so a chunk
 *        lists the module the others were merged into: on 06/12's graph, 13 packages that way, against 28 by the
 *        parts' source paths and 31 on the client layer (zustand, @dnd-kit, @sentry/browser among the missing). A
 *        licence list's risk is listing too little: every package the graph names is listed, its module records of
 *        every layer, its parts' source paths and its chunks' modules, a superset of what the export ships;
 *     b. not the export's graph: build:renderer's stamp (renderer-graph.json) missing, a stamp whose build ran
 *        without --analyze, a graph of another snapshot than the stamp names, a graph with no module record, or an
 *        out/ that changed since the graph was taken (its digest differs from the stamp's): each is refused;
 *     c. refused on names, counts or sizes: the graph names the chunks before their final file names (06/12: 63 of
 *        the 64 shipped under other names, the same 67 files within about 40 bytes each), so a chunk count or a total
 *        size that differs from out/'s is a warning, given with the list, never a refusal;
 *     d. out/'s digest blind to a change: a file's bytes, a file added or removed, a file renamed; or different for
 *        the same tree, by the order its files were written in.
 *     e. (the Audit on #783, S1) a graph that is not the one build:renderer took, though it names the same snapshot:
 *        `next analyze export` run again into the same file and stopped (a disk full, a kill) leaves a graph cut
 *        short that passes every other check, and lists too little. The stamp holds the graph's sha256: a graph cut
 *        short or rewritten, or a stamp with no digest, is refused.
 * 15. (06/12, the orchestrator's decision) Next's vendored packages lose their licences: next ships packages of others
 *     inside its own folder (node_modules/next/dist/compiled/<name>, 153 in next 16.4.2; the renderer's graph names
 *     20, and app.asar packs them all), which the last node_modules on the path takes for next itself. Ways it fails:
 *     a. a vendored module's folder read as next's, a scoped one (@edge-runtime/cookies) cut short, a file of next
 *        that sits beside them taken for one, or a vendored folder of app.asar with no package.json (next-server)
 *        not listed;
 *     b. its own licence files not carried, or its copyright not read from them;
 *     c. one with no package.json, or a package.json that declares no licence (react's is "react-builtin"), refused
 *        as unknown: the reviewed table (scripts/third-party/next-vendored.json: name, SPDX licence, copyright,
 *        and where each came from) answers it; one the table does not answer is refused, named; a table that says
 *        another licence than the package.json declares is refused;
 *     d. one with no licence file: its licence's standard text from licenses/ and the table's copyright, said so;
 *     e. the table used for another next than the one packed: it is reviewed for one exact version, so a next bump
 *        refuses the pack, naming both versions, once, until the table is reviewed again;
 *     f. not said to be next's: each is listed as "<name> (vendored by next <version>)", once per folder and version,
 *        with the parts that ship it.
 *     g. the table in the repo out of step with the next installed: reviewed for another version, an entry for a
 *        folder that is not there or says enough on its own, a licence that is not permissive, a fact with no source.
 *        Whether it answers every vendored folder that ships is the pack's own check (c), on the graph of the build.
 * 16. (06/12, the orchestrator's decision, as for sharp: do not ship code Tars does not run) next itself is packed into
 *     app.asar because `files` takes all of node_modules, though the main process never loads it and the renderer is a
 *     static export: about 7,700 files, among them 153 vendored packages, @vercel/og under MPL-2.0. Ways it fails:
 *     left in `files` (the folder, its package.json, a vendored file deep inside), a neighbour dropped with it
 *     (next-x, @next/x), unpacked by asarUnpack; or left out while the main process or an MCP server loads next (an
 *     import, a require, a dynamic import of next or next/<path>, in electron/, electron/dist when it is built, or an
 *     mcp-* server's src).
 * 17. (the Audit on #783, M1) a file of next that is not under dist/compiled bundles packages of others: next's
 *     nomodule polyfill (dist/build/polyfills/polyfill-nomodule.js), which out/index.html loads as its noModule
 *     script, holds core-js 3.38.1, whatwg-fetch 3.0.0 and object-assign 4.1.1 (the devDependencies of
 *     @next/polyfill-nomodule 16.4.2). Read as next's, their copyright lines are missing. Ways it fails:
 *     a. rendererPackages does not hand over the files the graph names, so nothing can tell the polyfill shipped;
 *     b. the polyfill ships and its packages are not listed, each as "<name> <version> (bundled in next <v>'s
 *        <what>)", with the parts that ship it, the table's copyright lines, its licence's standard text from
 *        licenses/ and where its facts came from; or listed once per part that ships the file, not once;
 *     c. listed when the polyfill does not ship (another file of next does);
 *     d. held to no next version: the bundles are in scripts/third-party/next-vendored.json, reviewed for one next,
 *        and another next stops the pack;
 *     e. the table in the repo out of step with the bundle installed: a bundle file next does not hold, or a package
 *        whose evidence (a string of its own code, its version where the bundle records one) the bundle does not
 *        hold, or one with no copyright line or no source, or not permissive;
 *     f. (the Audit's M2) the bundle shipped and not listed because the graph does not name it: out/'s noModule chunk
 *        is next's file byte for byte, which a module graph may leave out as a raw asset. The renderer's part takes a
 *        bundle when a file of out/ (at any depth) has its exact bytes or holds one of its packages' evidence
 *        strings, besides the graph naming it; not when no file of out/ does and the graph does not name it; and says
 *        which file of out/ it found, and how.
 * 18. (run 3 on a real pack, 06/12) The main process's packages are read from the checkout, not from what was packed.
 *     electron-builder's npm collector lays app.asar's node_modules out its own way: it hoists one version of a
 *     package and nests another under its dependent. So a path app.asar holds names, in the checkout, no folder (4 on
 *     run 3, a refusal) or another version (7, listed under a version and a licence that do not ship). Ways it fails:
 *     a. a package of app.asar read from the checkout's folder at the same path, not from app.asar itself: its
 *        package.json and its own files, an unpacked one from app.asar.unpacked;
 *     b. a part's folders read from the project's root when the part has a root of its own;
 *     c. an app packed without asar (resources/app) not read from that folder.
 */

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'third-party-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = path.join(scratch, `${name}-${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };
const ROOT = path.resolve(__dirname, '..', '..');
const BUILD = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build as { files: string[]; asarUnpack: string[] };
const LICENCES = path.join(ROOT, 'licenses');

const MIT = (who: string) => `MIT License\n\nCopyright (c) 2020 ${who}\n\nPermission is hereby granted, free of charge.\nEND OF ${who}\n`;

/** A node_modules tree: each entry `path/in/node_modules` → its package.json fields and files. */
function tree(pkgs: Record<string, { json: Record<string, unknown>; files?: Record<string, string> }>): string {
  const root = fresh('project');
  for (const [rel, { json, files }] of Object.entries(pkgs)) {
    const dir = path.join(root, rel);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
    for (const [name, text] of Object.entries(files ?? {})) fs.writeFileSync(path.join(dir, name), text);
  }
  return root;
}

const pkg = (name: string, version: string, license: unknown, files: Record<string, string> = { LICENSE: MIT(name) }, extra: Record<string, unknown> = {}) =>
  ({ json: { name, version, license, ...extra }, files });

function list(root: string, parts: Array<{ label: string; dirs: string[]; files?: string[] }>, opts: { fonts?: unknown[]; reviewed?: unknown[]; vendored?: unknown } = {}): string {
  return tp.thirdPartyList({ root, parts, fonts: opts.fonts ?? [], reviewed: opts.reviewed ?? [], licencesDir: LICENCES, vendored: opts.vendored });
}

describe('2. a package\'s folder, from a module\'s path', () => {
  it.for([
    ['node_modules/react/index.js', 'node_modules/react'],
    ['node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js', 'node_modules/@modelcontextprotocol/sdk'],
    ['node_modules/a/node_modules/b/lib/x.js', 'node_modules/a/node_modules/b'],
    ['node_modules\\@scope\\pkg\\lib\\x.js', 'node_modules/@scope/pkg'],
    ['[project]/node_modules/next/dist/client/index.js', 'node_modules/next'],
    ['../node_modules/zod/index.mjs', '../node_modules/zod'],
    ['src/app/page.tsx', null],
    ['electron/core/agent-manager.ts', null],
  ])('%s → %s', ([file, want]) => {
    expect(tp.packageDir(file)).toBe(want);
  });
});

describe('1. each part\'s packages come from its own graph', () => {
  it('an MCP bundle\'s are the node_modules inputs of its esbuild metafile, relative to its folder', () => {
    const meta = { inputs: {
      'src/index.ts': { bytes: 1 },
      '../node_modules/zod/v3/index.js': { bytes: 1 },
      'node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js': { bytes: 1 },
      'node_modules/@modelcontextprotocol/sdk/dist/esm/types.js': { bytes: 1 },
    } };
    expect(tp.packagesFromMetafile(meta, 'mcp-x')).toEqual(['mcp-x/node_modules/@modelcontextprotocol/sdk', 'node_modules/zod']);
  });

  it('the main process\'s are the packages app.asar holds, unpacked ones included, nested ones included', () => {
    const files = [
      '/electron/dist/main.js', '/node_modules/react/package.json', '/node_modules/react/index.js',
      '/node_modules/@sentry/electron/package.json', '/node_modules/node-pty/package.json',
      '/node_modules/a/node_modules/b/package.json', '/node_modules/a/package.json',
      '/node_modules/react/node_modules', '/node_modules/x/lib/package.json',
    ];
    expect(tp.packagesFromAsar(files)).toEqual(['node_modules/@sentry/electron', 'node_modules/a', 'node_modules/a/node_modules/b', 'node_modules/node-pty', 'node_modules/react']);
  });
});

/** What `next analyze export` writes: its meta, its module records, each route's output records and their parts. */
function graph(modules: Array<[string, string]>, outputs: Array<[string, string[]]>, parts: Array<[string, string, number]> = [], snapshot = 'snap-1'): string {
  const lines: unknown[] = [{ type: 'meta', schema_version: 1, snapshot_name: snapshot }];
  for (const [ident, p] of modules) lines.push({ type: 'module', ident, path: p, dependencies: { sync: [], async: [], traced: [] } });
  for (const [filename, mods] of outputs) lines.push({ type: 'output', route: '/', filename, modules: mods, coverage: 'exact' });
  for (const [filename, source, size] of parts) lines.push({ type: 'part', route: '/', filename, source_path: source, size, compressed_size: size });
  return lines.map(l => JSON.stringify(l)).join('\n') + '\n';
}

const C = (f: string) => `[client-fs]/_next/static/chunks/${f}`;
const M = (p: string, layer = 'app-client') => [`[project]/${p} [${layer}] (ecmascript)`, `[project]/${p}`] as [string, string];

describe('14. the renderer\'s packages: every one its export\'s own graph names, a superset', () => {
  // The chunk aaa.js lists one module, react-dom's, the module zustand's and @dnd-kit's were hoisted into: only its
  // parts name them. clsx is a client module no output lists; server-pkg a server one; src/ is Tars's own.
  const G = graph(
    [M('node_modules/react-dom/cjs/react-dom-client.production.js'), M('node_modules/clsx/dist/clsx.mjs'), M('src/app/page.tsx'), M('node_modules/server-pkg/index.js', 'app-ssr')],
    [[C('aaa.js'), [M('node_modules/react-dom/cjs/react-dom-client.production.js')[0]]], [C('bbb.js'), [M('src/app/page.tsx')[0]]]],
    [
      [C('aaa.js'), '[project]/node_modules/react-dom/cjs/react-dom-client.production.js', 600],
      [C('aaa.js'), '[project]/node_modules/zustand/esm/index.mjs', 200],
      [C('aaa.js'), '[project]/node_modules/@dnd-kit/core/dist/core.esm.js', 200],
      [C('bbb.js'), '[project]/src/app/page.tsx', 500],
    ],
  );
  const stamp = { build: ['build', '--analyze'], snapshot: 'snap-1', out: 'digest-1' };
  const shipped = [{ name: 'f1.js', size: 1000 }, { name: 'f2.js', size: 500 }];
  const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
  const read = (over: Record<string, unknown> = {}) => {
    const g = (over.graph ?? G) as string;
    const s = ('stamp' in over ? over.stamp : stamp) as Record<string, unknown> | null;
    return tp.rendererPackages({ graph: g, outDigest: 'digest-1', shipped, ...over, stamp: s && !('graph' in s) ? { ...s, graph: sha(g) } : s });
  };

  it('a. lists the packages hoisted into another\'s module, the client modules no chunk lists, and the server\'s', () => {
    expect(read().dirs).toEqual(['node_modules/@dnd-kit/core', 'node_modules/clsx', 'node_modules/react-dom', 'node_modules/server-pkg', 'node_modules/zustand']);
  });

  it('a. reads a module\'s folder from its record, or from its ident up to the first space, a transform\'s ident included', () => {
    // As 06/12's graph lists Next's client proxies: no module record, a transform after the file.
    const proxy = '[project]/node_modules/next/dist/esm/client/components/layout-router.js/__nextjs-internal-proxy.cjs { server => "[project]/node_modules/next/dist/esm/client/components/layout-router.js [app-rsc] (ecmascript)" } [app-client] (ecmascript)';
    const g = graph([M('node_modules/clsx/dist/clsx.mjs')], [[C('aaa.js'), [proxy]]]);
    expect(read({ graph: g }).dirs).toEqual(['node_modules/clsx', 'node_modules/next']);
    // And as its parts name them: the same transform after the source path.
    const partProxy = '[project]/node_modules/next/dist/esm/client/components/layout-router.js/__nextjs-internal-proxy.cjs { server => "[project]/node_modules/next/dist/esm/client/components/layout-router.js" }';
    const h = graph([M('node_modules/clsx/dist/clsx.mjs')], [], [['[output]/.next/server/chunks/ssr/x.js', partProxy, 141]]);
    expect(read({ graph: h, shipped: [] }).dirs).toEqual(['node_modules/clsx', 'node_modules/next']);
  });

  it('c. chunk names that differ from out/\'s are no refusal, and no warning when the counts and sizes agree', () => {
    expect(read().warnings).toEqual([]);
  });

  it('c. a chunk count or a total size that differs from out/\'s is a warning, given with the list', () => {
    const more = read({ shipped: [...shipped, { name: 'f3.js', size: 10 }] });
    expect(more.dirs).toContain('node_modules/zustand');
    expect(more.warnings.join('\n')).toMatch(/3 .*2|2 .*3/);
    const bigger = read({ shipped: [{ name: 'f1.js', size: 1000 }, { name: 'f2.js', size: 900 }] });
    expect(bigger.warnings.join('\n')).toMatch(/1900|1500/);
    // About 40 bytes a chunk, as measured: within 1 %, no warning.
    expect(read({ shipped: [{ name: 'f1.js', size: 1004 }, { name: 'f2.js', size: 503 }] }).warnings).toEqual([]);
  });

  it('c. a chunk every route loads is counted once, and its size once', () => {
    const again = G.trimEnd().split('\n').map(l => JSON.parse(l)).filter(r => r.type === 'part').map(r => JSON.stringify({ ...r, route: '/agents' }));
    expect(read({ graph: `${G}${again.join('\n')}\n` }).warnings).toEqual([]);
  });

  it('b. refuses a graph build:renderer did not stamp, or stamped from a build without --analyze', () => {
    expect(() => read({ stamp: null })).toThrow(/build:renderer/);
    expect(() => read({ stamp: { ...stamp, build: ['build'] } })).toThrow(/--analyze/);
  });

  it('b. refuses an out/ that changed since the graph was taken, and a graph of another snapshot', () => {
    expect(() => read({ outDigest: 'digest-2' })).toThrow(/out\/ changed/);
    expect(() => read({ stamp: { ...stamp, snapshot: 'snap-0' } })).toThrow(/snap-1.*snap-0|snap-0.*snap-1/);
  });

  it('b. refuses a graph with no module record', () => {
    expect(() => read({ graph: '{"type":"meta","snapshot_name":"snap-1"}\n' })).toThrow(/no module/);
  });

  it('e. refuses a graph cut short or rewritten since build:renderer stamped it, though it names the same snapshot', () => {
    const cut = `${G.split('\n').slice(0, 2).join('\n')}\n`;
    expect(cut).toMatch(/snap-1/);
    expect(() => read({ graph: cut, stamp: { ...stamp, graph: sha(G) } })).toThrow(/renderer-graph\.jsonl.*(changed|not the one)/);
    expect(() => read({ graph: `${G}${G.split('\n')[1]}\n`, stamp: { ...stamp, graph: sha(G) } })).toThrow(/renderer-graph\.jsonl/);
    expect(() => read({ stamp: { ...stamp, graph: undefined } })).toThrow(/renderer-graph\.jsonl/);
    expect(read({ stamp: { ...stamp, graph: sha(G) } }).dirs).toContain('node_modules/zustand');
  });

  it('17 a. hands over the files the graph names, as the list reads them', () => {
    const poly = '[project]/node_modules/next/dist/build/polyfills/polyfill-nomodule.js';
    const g = graph([M('node_modules/clsx/dist/clsx.mjs')], [], [[C('aaa.js'), poly, 1000], [C('bbb.js'), '[project]/src/app/page.tsx', 500]]);
    const r = read({ graph: g });
    expect(r.files).toContain('node_modules/next/dist/build/polyfills/polyfill-nomodule.js');
    expect(r.files).toContain('node_modules/clsx/dist/clsx.mjs');
    expect(r.dirs).toEqual(['node_modules/clsx', 'node_modules/next']);
  });
});

describe('14 d. out/\'s digest', () => {
  const write = (dir: string, files: Array<[string, string]>) => {
    for (const [f, text] of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
    return tp.exportDigest(dir);
  };
  const base: Array<[string, string]> = [['index.html', 'a'], ['_next/static/chunks/x.js', 'b'], ['agents.html', 'c']];

  it('is the same for the same tree, whatever the order its files were written in', () => {
    expect(write(fresh('out'), base)).toBe(write(fresh('out'), [...base].reverse()));
  });

  it('is the same whatever order the file system lists a folder in (APFS sorts, ext4 does not)', () => {
    const dir = fresh('out');
    const d = write(dir, base);
    const list = fs.readdirSync;
    const reversed = vi.spyOn(fsModule, 'readdirSync').mockImplementation(((p: fs.PathLike, o?: unknown) => (list as (p: fs.PathLike, o?: unknown) => unknown[])(p, o).reverse()) as typeof fs.readdirSync);
    try {
      expect(tp.exportDigest(dir)).toBe(d);
      expect(reversed).toHaveBeenCalled();
    } finally {
      reversed.mockRestore();
    }
  });

  it('changes with a file\'s bytes, a file added, a file removed, a file renamed', () => {
    const d = write(fresh('out'), base);
    expect(write(fresh('out'), [['index.html', 'A'], ...base.slice(1)])).not.toBe(d);
    expect(write(fresh('out'), [...base, ['new.html', '']])).not.toBe(d);
    expect(write(fresh('out'), base.slice(1))).not.toBe(d);
    expect(write(fresh('out'), [['index2.html', 'a'], ...base.slice(1)])).not.toBe(d);
  });
});

describe('4. a licence, judged', () => {
  it.for([
    ['MIT', 'permissive'], ['ISC', 'permissive'], ['Apache-2.0', 'permissive'], ['BSD-3-Clause', 'permissive'], ['0BSD', 'permissive'],
    ['(MIT OR GPL-3.0-or-later)', 'permissive'], ['MPL-2.0 OR Apache-2.0', 'permissive'], ['(MIT AND Zlib)', 'permissive'],
    ['Apache-2.0 AND LGPL-3.0-or-later AND MIT', 'copyleft'], ['LGPL-3.0-or-later', 'copyleft'], ['GPL-2.0+', 'copyleft'],
    ['AGPL-3.0', 'copyleft'], ['MPL-2.0', 'copyleft'], ['EPL-2.0', 'copyleft'], ['CC-BY-SA-4.0', 'copyleft'],
    ['GPL-2.0-only WITH Classpath-exception-2.0', 'copyleft'], ['(GPL-2.0 OR LGPL-2.1)', 'copyleft'],
    ['SEE LICENSE IN LICENSE.md', 'unknown'], ['UNLICENSED', 'unknown'], ['Proprietary', 'unknown'], ['', 'unknown'],
    ['MIT AND Weird-1.0', 'unknown'], ['(MIT', 'unknown'],
  ])('%s is %s', ([expr, verdict]) => {
    expect(tp.classify(expr).verdict).toBe(verdict);
  });

  it('reads the legacy fields: a licenses array is an OR, an object its type, none is unknown', () => {
    expect(tp.declaredLicence({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe('(MIT OR Apache-2.0)');
    expect(tp.declaredLicence({ license: { type: 'BSD-3-Clause' } })).toBe('BSD-3-Clause');
    expect(tp.declaredLicence({})).toBe('');
  });

  it('names the alternative an OR passes on', () => {
    expect(tp.classify('(GPL-3.0 OR MIT)').chosen).toBe('MIT');
  });
});

describe('5. copyleft and unknown licences, for review', () => {
  const root = tree({
    'node_modules/ok': pkg('ok', '1.0.0', 'MIT'),
    'node_modules/@img/libvips': pkg('@img/libvips', '1.3.4', 'LGPL-3.0-or-later', { LICENSE: 'GNU LESSER GENERAL PUBLIC LICENSE\n' }),
    'node_modules/odd': pkg('odd', '2.0.0', 'SEE LICENSE IN EULA.txt', { 'EULA.txt': 'all rights reserved\n' }),
  });
  const parts = [{ label: 'the main process', dirs: ['node_modules/ok', 'node_modules/@img/libvips', 'node_modules/odd'] }, { label: 'mcp-x', dirs: ['node_modules/odd'] }];

  it('are all listed at once, with version, licence and the parts that ship them', () => {
    let err: Error | undefined;
    try { list(root, parts); } catch (e) { err = e as Error; }
    expect(err?.message).toMatch(/@img\/libvips 1\.3\.4: LGPL-3\.0-or-later \(copyleft\), shipped by the main process/);
    expect(err?.message).toMatch(/odd 2\.0\.0: SEE LICENSE IN EULA\.txt \(unknown\), shipped by mcp-x, the main process/);
  });

  it('a reviewed one passes at its version and licence only, and the list says what was decided', () => {
    const reviewed = [
      { package: '@img/libvips', version: '1.3.4', licence: 'LGPL-3.0-or-later', decision: 'Dynamically linked, replaceable; shipped with its source offer.' },
      { package: 'odd', version: '2.0.0', licence: 'SEE LICENSE IN EULA.txt', decision: 'Read: permissive terms.' },
    ];
    const text = list(root, parts, { reviewed });
    expect(text).toContain('Reviewed: Dynamically linked, replaceable; shipped with its source offer.');
    expect(() => list(root, parts, { reviewed: [{ ...reviewed[0], version: '1.3.5' }, reviewed[1]] })).toThrow(/@img\/libvips 1\.3\.4/);
    expect(() => list(root, parts, { reviewed: [{ ...reviewed[0], licence: 'LGPL-2.1' }, reviewed[1]] })).toThrow(/@img\/libvips 1\.3\.4/);
  });
});

describe('6 and 7. each package\'s licence whole, and its copyright', () => {
  it('carries the licence and NOTICE files whole, LICENCE.md and COPYING included', () => {
    const root = tree({
      'node_modules/a': pkg('a', '1.0.0', 'MIT', { 'LICENCE.md': MIT('A Person') }),
      'node_modules/b': pkg('b', '1.0.0', 'Apache-2.0', { COPYING: 'Apache text\nEND OF B\n', NOTICE: 'B Thing\nCopyright 2021 The B Authors\nEND OF B NOTICE\n' }),
    });
    const text = list(root, [{ label: 'the renderer', dirs: ['node_modules/a', 'node_modules/b'] }]);
    expect(text).toContain(MIT('A Person'));
    expect(text).toContain('END OF B\n');
    expect(text).toContain('END OF B NOTICE');
    expect(text).toMatch(/^Copyright: Copyright \(c\) 2020 A Person$/m);
    expect(text).toMatch(/^Copyright: Copyright 2021 The B Authors$/m);
  });

  it('a package with no licence file gets its licence\'s standard text from licenses/, said so, and its author', () => {
    const root = tree({ 'node_modules/bare': pkg('bare', '0.0.1', 'MIT', {}, { author: 'Jane Doe <jane@example.com>' }) });
    const text = list(root, [{ label: 'the main process', dirs: ['node_modules/bare'] }]);
    expect(text).toContain('ships no licence file: the MIT License\'s standard text follows');
    expect(text).toContain(fs.readFileSync(path.join(LICENCES, 'MIT.txt'), 'utf8'));
    expect(text).toMatch(/^Copyright: not stated in its files; author \(package\.json\): Jane Doe <jane@example\.com>$/m);
  });

  it('refuses a package with no licence file whose licence has no standard text in licenses/', () => {
    const root = tree({ 'node_modules/bare': pkg('bare', '0.0.1', 'BSD-2-Clause', {}) });
    expect(() => list(root, [{ label: 'the main process', dirs: ['node_modules/bare'] }])).toThrow(/bare 0\.0\.1.*no licence file.*BSD-2-Clause/);
  });

  it('never lists a template line or prose as a copyright', () => {
    const root = tree({ 'node_modules/t': pkg('t', '1.0.0', 'MIT', { LICENSE: 'MIT License\n\nCopyright (c) <year> <copyright holders>\ncopyright notices are kept\n' }) });
    const text = list(root, [{ label: 'the renderer', dirs: ['node_modules/t'] }]);
    expect(text).toMatch(/^Copyright: not stated$/m);
  });
});

/** A WOFF2 holding only a name table with the records given (platform 3, UTF-16BE). */
function woff2(records: Record<number, string>): Buffer {
  const ids = Object.keys(records).map(Number).sort((a, b) => a - b);
  const strings = ids.map(id => Buffer.from(records[id], 'utf16le').swap16());
  const head = Buffer.alloc(6 + 12 * ids.length);
  head.writeUInt16BE(0, 0); head.writeUInt16BE(ids.length, 2); head.writeUInt16BE(head.length, 4);
  let off = 0;
  ids.forEach((id, i) => {
    const p = 6 + 12 * i;
    head.writeUInt16BE(3, p); head.writeUInt16BE(1, p + 2); head.writeUInt16BE(0x409, p + 4); head.writeUInt16BE(id, p + 6);
    head.writeUInt16BE(strings[i].length, p + 8); head.writeUInt16BE(off, p + 10);
    off += strings[i].length;
  });
  const name = Buffer.concat([head, ...strings]);
  const compressed = zlib.brotliCompressSync(name);
  const dir = Buffer.from([5, ...b128(name.length)]);
  const header = Buffer.alloc(48);
  header.write('wOF2', 0, 'latin1'); header.writeUInt32BE(0x00010000, 4); header.writeUInt16BE(1, 12);
  header.writeUInt32BE(compressed.length, 20);
  const file = Buffer.concat([header, dir, compressed]);
  file.writeUInt32BE(file.length, 8);
  return file;
}
function b128(v: number): number[] {
  const out = [v & 0x7f];
  for (v >>>= 7; v > 0; v >>>= 7) out.unshift(0x80 | (v & 0x7f));
  return out;
}

/** An export's out/ folder: a stylesheet with @font-face rules, and the woff2 files they name. */
function exported(faces: Array<{ family: string; file: string; records: Record<number, string> }>): string {
  const out = fresh('out');
  fs.mkdirSync(path.join(out, '_next/static/chunks'), { recursive: true });
  fs.mkdirSync(path.join(out, '_next/static/media'), { recursive: true });
  const css = faces.map(f => `@font-face{font-family:${f.family};font-style:normal;font-weight:400;src:url(../media/${f.file}) format("woff2")}`).join('');
  fs.writeFileSync(path.join(out, '_next/static/chunks/0abc.css'), css);
  for (const f of faces) fs.writeFileSync(path.join(out, '_next/static/media', f.file), woff2(f.records));
  return out;
}

describe('8. the fonts the export serves', () => {
  const GEIST = { 0: 'Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font)', 1: 'Geist', 14: 'https://openfontlicense.org' };
  const ROBOTO = { 0: 'Copyright 2011 Google Inc. All Rights Reserved.', 1: 'Roboto Condensed', 14: 'http://www.apache.org/licenses/LICENSE-2.0' };

  it('reads a woff2\'s name table', () => {
    expect(tp.woff2Names(woff2(GEIST))).toEqual({ 0: GEIST[0], 1: 'Geist', 14: GEIST[14] });
  });

  it('names each family the stylesheets serve, with its files, copyright and licence, once', () => {
    const out = exported([
      { family: "'Geist'", file: 'aa-s.p.1.woff2', records: GEIST },
      { family: "'Geist'", file: 'bb-s.2.woff2', records: GEIST },
      { family: "'Roboto Condensed'", file: 'cc-s.3.woff2', records: ROBOTO },
    ]);
    expect(tp.fontsFromExport(out)).toEqual([
      { family: 'Geist', files: ['aa-s.p.1.woff2', 'bb-s.2.woff2'], copyright: GEIST[0], licence: 'OFL-1.1' },
      { family: 'Roboto Condensed', files: ['cc-s.3.woff2'], copyright: ROBOTO[0], licence: 'Apache-2.0' },
    ]);
  });

  it('refuses a font whose licence URL is not known, or that states no copyright', () => {
    expect(() => tp.fontsFromExport(exported([{ family: 'Odd', file: 'x.woff2', records: { ...GEIST, 14: 'https://example.com/eula' } }]))).toThrow(/Odd.*example\.com\/eula/);
    expect(() => tp.fontsFromExport(exported([{ family: 'Odd', file: 'x.woff2', records: { 1: 'Odd', 14: GEIST[14] } }]))).toThrow(/Odd.*copyright/);
  });

  it('carries each font\'s licence text and copyright in the list', () => {
    const root = tree({});
    const text = list(root, [], { fonts: [{ family: 'Geist', files: ['aa.woff2'], copyright: GEIST[0], licence: 'OFL-1.1' }] });
    expect(tp.sectionTitles(text)).toEqual(['Font: Geist']);
    expect(text).toContain(`Copyright: ${GEIST[0]}`);
    expect(text).toContain(fs.readFileSync(path.join(LICENCES, 'OFL-1.1.txt'), 'utf8'));
  });
});

describe('15. the packages next vendors, under next', () => {
  const V = 'node_modules/next/dist/compiled';
  const META = 'MIT License\n\nCopyright (c) Meta Platforms, Inc. and affiliates.\n\nPermission is hereby granted.\n';
  /** next 16.4.2 with what it vendors: react (a licence file, no declared licence), string-hash (CC0-1.0 declared, no
   * licence file), next-server (no package.json at all), @edge-runtime/cookies (scoped, MIT declared, no file). */
  const vendoredTree = (nextVersion = '16.4.2') => {
    const root = tree({
      'node_modules/next': pkg('next', nextVersion, 'MIT', { 'license.md': 'The MIT License (MIT)\n\nCopyright (c) 2025 Vercel, Inc.\n' }),
      [`${V}/react`]: { json: { name: 'react-builtin' }, files: { LICENSE: META } },
      [`${V}/string-hash`]: { json: { name: 'string-hash', license: 'CC0-1.0', author: 'The Dark Sky Company' } },
      [`${V}/@edge-runtime/cookies`]: { json: { name: '@edge-runtime/cookies', version: '6.0.0', license: 'MIT' } },
    });
    fs.mkdirSync(path.join(root, V, 'next-server'), { recursive: true });
    fs.writeFileSync(path.join(root, V, 'next-server', 'app-page.runtime.prod.js'), '// next\'s own\n');
    fs.mkdirSync(path.join(root, V, 'hash.js'), { recursive: true });
    fs.writeFileSync(path.join(root, V, 'hash.js', 'hash.js'), '// vendored\n');
    return root;
  };
  const TABLE = {
    next: '16.4.2',
    packages: {
      react: { licence: 'MIT', copyright: [], author: null, source: 'its LICENSE' },
      'string-hash': { licence: 'CC0-1.0', copyright: [], author: 'The Dark Sky Company', source: 'its package.json' },
      'next-server': { licence: 'MIT', copyright: ['Copyright (c) 2025 Vercel, Inc.'], author: null, source: 'next\'s own code' },
      '@edge-runtime/cookies': { licence: 'MIT', copyright: [], author: null, source: 'its package.json' },
      'hash.js': { licence: 'MIT', copyright: [], author: 'Fedor Indutny', source: 'the npm registry' },
    },
  };
  const all = [`${V}/react`, `${V}/string-hash`, `${V}/next-server`, `${V}/@edge-runtime/cookies`];
  const section = (text: string, title: string) => text.split('='.repeat(72)).find(s => s.includes(`=== ${title} ===`)) ?? '';

  it('a. reads a vendored module\'s folder as its own, scoped ones whole, never a file of next beside them', () => {
    expect(tp.packageDir(`[project]/${V}/react/cjs/react.production.js`)).toBe(`${V}/react`);
    expect(tp.packageDir(`[project]/${V}/@edge-runtime/cookies/index.js`)).toBe(`${V}/@edge-runtime/cookies`);
    expect(tp.packageDir(`node_modules/a/${V}/scheduler/index.js`)).toBe(`node_modules/a/${V}/scheduler`);
    expect(tp.packageDir(`${V}/x.js`)).toBe('node_modules/next');
    expect(tp.packageDir('node_modules/next/dist/client/index.js')).toBe('node_modules/next');
  });

  it('a. lists app.asar\'s vendored folders, one with no package.json included', () => {
    const files = ['/node_modules/next/package.json', `/${V}/react/package.json`, `/${V}/react/index.js`, `/${V}/next-server/app-page.runtime.prod.js`, `/${V}/x.js`];
    expect(tp.packagesFromAsar(files)).toEqual(['node_modules/next', `${V}/next-server`, `${V}/react`]);
  });

  it('f. lists each as vendored by next, with the parts that ship it, next itself kept', () => {
    const text = list(vendoredTree(), [{ label: 'the main process', dirs: ['node_modules/next', ...all] }, { label: 'the renderer', dirs: [`${V}/react`] }], { vendored: TABLE });
    expect(tp.sectionTitles(text)).toEqual([
      '@edge-runtime/cookies (vendored by next 16.4.2)', 'next 16.4.2', 'next-server (vendored by next 16.4.2)',
      'react (vendored by next 16.4.2)', 'string-hash (vendored by next 16.4.2)',
    ]);
    expect(section(text, 'react (vendored by next 16.4.2)')).toMatch(/Shipped by: the main process, the renderer/);
  });

  it('b and c. carries a vendored licence file and its copyright, the licence the table gives when none is declared', () => {
    const react = section(list(vendoredTree(), [{ label: 'the renderer', dirs: [`${V}/react`] }], { vendored: TABLE }), 'react (vendored by next 16.4.2)');
    expect(react).toMatch(/Licence: MIT/);
    expect(react).toMatch(/Copyright: Copyright \(c\) Meta Platforms, Inc\. and affiliates\./);
    expect(react).toContain(META);
  });

  it('d. one with no licence file: its licence\'s standard text from licenses/, and the table\'s copyright or author', () => {
    const text = list(vendoredTree(), [{ label: 'the main process', dirs: all }], { vendored: TABLE });
    expect(section(text, 'next-server (vendored by next 16.4.2)')).toMatch(/Copyright: Copyright \(c\) 2025 Vercel, Inc\./);
    expect(section(text, 'next-server (vendored by next 16.4.2)')).toContain(fs.readFileSync(path.join(LICENCES, 'MIT.txt'), 'utf8'));
    const hash = section(text, 'string-hash (vendored by next 16.4.2)');
    expect(hash).toContain(fs.readFileSync(path.join(LICENCES, 'CC0-1.0.txt'), 'utf8'));
    expect(hash).toMatch(/The Dark Sky Company/);
    expect(hash).toMatch(/next-vendored\.json/);
    const only = section(list(vendoredTree(), [{ label: 'the main process', dirs: [`${V}/hash.js`] }], { vendored: TABLE }), 'hash.js (vendored by next 16.4.2)');
    expect(only).toMatch(/Copyright: not stated in its files; author \(scripts\/third-party\/next-vendored\.json\): Fedor Indutny/);
  });

  it('c. refuses a vendored package the table does not answer, and a table that contradicts the package.json', () => {
    const { react, ...rest } = TABLE.packages;
    expect(react).toBeTruthy();
    expect(() => list(vendoredTree(), [{ label: 'the renderer', dirs: all }], { vendored: { ...TABLE, packages: rest } })).toThrow(/react \(vendored by next 16\.4\.2\)/);
    const wrong = { ...TABLE, packages: { ...TABLE.packages, 'string-hash': { ...TABLE.packages['string-hash'], licence: 'MIT' } } };
    expect(() => list(vendoredTree(), [{ label: 'the renderer', dirs: all }], { vendored: wrong })).toThrow(/string-hash.*CC0-1\.0.*MIT|string-hash.*MIT.*CC0-1\.0/);
  });

  it('e. refuses a table reviewed for another next, naming both versions, once', () => {
    let message = '';
    try { list(vendoredTree('16.5.0'), [{ label: 'the renderer', dirs: all }], { vendored: TABLE }); } catch (err) { message = (err as Error).message; }
    expect(message).toMatch(/16\.4\.2/);
    expect(message).toMatch(/16\.5\.0/);
    expect(message.match(/next-vendored\.json was reviewed/g)).toHaveLength(1);
  });

  it('g. the table in the repo is reviewed for the next installed, each entry a vendored folder that needs it, permissive, with its source', () => {
    const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/third-party/next-vendored.json'), 'utf8'));
    const installed = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/next/package.json'), 'utf8')).version;
    expect(table.next).toBe(installed);
    const base = path.join(ROOT, V);
    const folders = fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory())
      .flatMap(e => (e.name.startsWith('@') ? fs.readdirSync(path.join(base, e.name)).map(s => `${e.name}/${s}`) : [e.name]));
    const needs = folders.filter(f => {
      const dir = path.join(base, f);
      const pj = path.join(dir, 'package.json');
      const declared = fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, 'utf8')).license;
      const file = fs.readdirSync(dir).some(n => /^((un)?licen[cs]e|copying)([-._].*)?$/i.test(n));
      return !declared || !file;
    });
    expect(Object.keys(table.packages).filter(f => !needs.includes(f))).toEqual([]);
    expect(Object.keys(table.packages).length).toBeGreaterThan(0);
    for (const [name, e] of Object.entries(table.packages) as Array<[string, { licence: string; source: string }]>) {
      expect(tp.classify(e.licence).verdict, name).toBe('permissive');
      expect(e.source, name).toBeTruthy();
    }
  });
});

describe('17. the packages a file of next bundles: its nomodule polyfill', () => {
  const POLY = 'dist/build/polyfills/polyfill-nomodule.js';
  const polyTree = (nextVersion = '16.4.2') => {
    const root = tree({ 'node_modules/next': pkg('next', nextVersion, 'MIT', { 'license.md': 'The MIT License (MIT)\n\nCopyright (c) 2025 Vercel, Inc.\n' }) });
    fs.mkdirSync(path.join(root, 'node_modules/next/dist/build/polyfills'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/next', POLY), '/* bundled */\n');
    fs.writeFileSync(path.join(root, 'node_modules/next/dist/build/polyfills/polyfill-module.js'), '/* next\'s own */\n');
    return root;
  };
  const TABLE = {
    next: '16.4.2',
    packages: {},
    bundles: {
      [POLY]: {
        what: 'nomodule polyfill',
        packages: [
          { name: 'core-js', version: '3.38.1', licence: 'MIT', copyright: ['Copyright (c) 2014-2024 Denis Pushkarev'], author: null, evidence: 'version:"3.38.1"', source: 'its LICENSE at 3.38.1' },
          { name: 'whatwg-fetch', version: '3.0.0', licence: 'MIT', copyright: ['Copyright (c) 2014-2016 GitHub, Inc.'], author: null, evidence: '_bodyInit', source: 'its LICENSE at 3.0.0' },
        ],
      },
    },
  };
  const part = (files: string[]) => [{ label: 'the renderer', dirs: ['node_modules/next'], files }];
  const section = (text: string, title: string) => text.split('='.repeat(72)).find(s => s.includes(`=== ${title} ===`)) ?? '';

  it('b. lists each package the polyfill bundles when the renderer ships it, with its copyright, licence text and source', () => {
    const text = list(polyTree(), part([`node_modules/next/${POLY}`, 'node_modules/next/dist/client/index.js']), { vendored: TABLE });
    expect(tp.sectionTitles(text)).toEqual([
      'core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)', 'next 16.4.2', 'whatwg-fetch 3.0.0 (bundled in next 16.4.2\'s nomodule polyfill)',
    ]);
    const core = section(text, 'core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)');
    expect(core).toMatch(/Shipped by: the renderer\n/);
    expect(core).toMatch(/Licence: MIT\n/);
    expect(core).toMatch(/Copyright: Copyright \(c\) 2014-2024 Denis Pushkarev/);
    expect(core).toMatch(/next-vendored\.json, its LICENSE at 3\.38\.1/);
    expect(core).toContain(fs.readFileSync(path.join(LICENCES, 'MIT.txt'), 'utf8'));
    expect(core).not.toMatch(/Vercel/);
    expect(section(text, 'whatwg-fetch 3.0.0 (bundled in next 16.4.2\'s nomodule polyfill)')).toMatch(/GitHub, Inc\./);
  });

  it('b. reads the polyfill\'s path as the graph gives it, [project]/ and a transform after the file included', () => {
    const text = list(polyTree(), part([`[project]/node_modules/next/${POLY} { x => "y" }`]), { vendored: TABLE });
    expect(tp.sectionTitles(text)).toContain('core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)');
  });

  it('b. lists each of them once, with every part that ships the polyfill', () => {
    const parts = [...part([`node_modules/next/${POLY}`]), { label: 'the main process', dirs: ['node_modules/next'], files: [`node_modules/next/${POLY}`] }];
    const text = list(polyTree(), parts, { vendored: TABLE });
    const titles = tp.sectionTitles(text);
    expect(titles.filter(t => t.startsWith('core-js '))).toEqual(['core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)']);
    expect(section(text, 'core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)')).toMatch(/Shipped by: the main process, the renderer\n/);
  });

  it('c. lists none of them when another file of next ships and the polyfill does not', () => {
    const text = list(polyTree(), part(['node_modules/next/dist/build/polyfills/polyfill-module.js']), { vendored: TABLE });
    expect(tp.sectionTitles(text)).toEqual(['next 16.4.2']);
  });

  it('d. refuses the polyfill\'s packages from a table reviewed for another next', () => {
    expect(() => list(polyTree('16.5.0'), part([`node_modules/next/${POLY}`]), { vendored: TABLE })).toThrow(/reviewed for next 16\.4\.2.*16\.5\.0/);
  });

  it('e. the table in the repo: each bundle a file of the next installed, each package\'s evidence in it, a copyright line, a source, permissive', () => {
    const table = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/third-party/next-vendored.json'), 'utf8'));
    const bundles = Object.entries(table.bundles ?? {}) as Array<[string, { what: string; packages: Array<{ name: string; version: string; licence: string; copyright: string[]; evidence: string; source: string }> }]>;
    expect(bundles.map(([f]) => f)).toContain(POLY);
    for (const [file, b] of bundles) {
      const text = fs.readFileSync(path.join(ROOT, 'node_modules/next', file), 'utf8');
      expect(b.what, file).toBeTruthy();
      expect(b.packages.length, file).toBeGreaterThan(0);
      for (const e of b.packages) {
        expect(text.includes(e.evidence), `${e.name}: ${e.evidence}`).toBe(true);
        expect(e.copyright.length, e.name).toBeGreaterThan(0);
        expect(e.source, e.name).toBeTruthy();
        expect(e.version, e.name).toMatch(/^\d+\.\d+\.\d+$/);
        expect(tp.classify(e.licence).verdict, e.name).toBe('permissive');
      }
    }
  });
});

describe('17 f. a bundle of next found in out/ by its content, whatever the graph names', () => {
  const POLY = 'dist/build/polyfills/polyfill-nomodule.js';
  const CODE = 'var core={version:"3.38.1"};function Body(){this._bodyInit=null}\n';
  const TABLE = {
    next: '16.4.2',
    packages: {},
    bundles: {
      [POLY]: {
        what: 'nomodule polyfill',
        packages: [
          { name: 'core-js', version: '3.38.1', licence: 'MIT', copyright: ['Copyright (c) 2014-2024 Denis Pushkarev'], author: null, evidence: 'version:"3.38.1"', source: 's' },
          { name: 'whatwg-fetch', version: '3.0.0', licence: 'MIT', copyright: ['Copyright (c) 2014-2016 GitHub, Inc.'], author: null, evidence: '_bodyInit', source: 's' },
        ],
      },
    },
  };
  /** next 16.4.2 with its polyfill, and an out/ holding `outFiles`. */
  const setup = (outFiles: Record<string, string>) => {
    const root = tree({ 'node_modules/next': pkg('next', '16.4.2', 'MIT', { 'license.md': 'The MIT License (MIT)\n\nCopyright (c) 2025 Vercel, Inc.\n' }) });
    fs.mkdirSync(path.join(root, 'node_modules/next/dist/build/polyfills'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/next', POLY), CODE);
    for (const [f, text] of Object.entries(outFiles)) { fs.mkdirSync(path.dirname(path.join(root, 'out', f)), { recursive: true }); fs.writeFileSync(path.join(root, 'out', f), text); }
    return root;
  };
  // A graph that names next's client code and not the polyfill.
  const renderer = { dirs: ['node_modules/next'], files: ['node_modules/next/dist/client/index.js'], warnings: [] };
  const titles = (root: string) => {
    const part = tp.rendererPart({ root, renderer, outDir: path.join(root, 'out'), vendored: TABLE });
    return { part, titles: tp.sectionTitles(tp.thirdPartyList({ root, parts: [part], fonts: [], reviewed: [], licencesDir: LICENCES, vendored: TABLE })) };
  };
  const BUNDLED = ['core-js 3.38.1 (bundled in next 16.4.2\'s nomodule polyfill)', 'next 16.4.2', 'whatwg-fetch 3.0.0 (bundled in next 16.4.2\'s nomodule polyfill)'];

  it('lists the bundle\'s packages when a chunk of out/ is its exact bytes, though the graph does not name it', () => {
    const r = titles(setup({ '_next/static/chunks/0cz1d0mv5g_q7.js': CODE, 'index.html': '<script src="/_next/static/chunks/0cz1d0mv5g_q7.js" noModule=""></script>' }));
    expect(r.titles).toEqual(BUNDLED);
    expect(r.part.label).toBe('the renderer');
    expect(r.part.found).toEqual([{ bundle: POLY, file: '_next/static/chunks/0cz1d0mv5g_q7.js', by: 'bytes' }]);
  });

  it('lists them when a file of out/ holds one of their evidence strings, its bytes rebuilt', () => {
    const r = titles(setup({ '_next/static/chunks/a/b.js': '!function(){var c={version:"3.38.1"}}();' }));
    expect(r.titles).toEqual(BUNDLED);
    expect(r.part.found).toEqual([{ bundle: POLY, file: '_next/static/chunks/a/b.js', by: 'evidence' }]);
  });

  it('lists none of them when no file of out/ holds the bundle and the graph does not name it', () => {
    const r = titles(setup({ '_next/static/chunks/c.js': 'console.log(1)', 'index.html': '<html></html>' }));
    expect(r.titles).toEqual(['next 16.4.2']);
    expect(r.part.found).toEqual([]);
  });

  it('keeps the graph as a way in: a graph that names the polyfill lists them with no copy in out/', () => {
    const root = setup({ 'index.html': '<html></html>' });
    const part = tp.rendererPart({ root, renderer: { ...renderer, files: [...renderer.files, `node_modules/next/${POLY}`] }, outDir: path.join(root, 'out'), vendored: TABLE });
    expect(tp.sectionTitles(tp.thirdPartyList({ root, parts: [part], fonts: [], reviewed: [], licencesDir: LICENCES, vendored: TABLE }))).toEqual(BUNDLED);
    expect(part.dirs).toEqual(['node_modules/next']);
  });
});

describe('9, 10 and 11. the list itself', () => {
  const root = tree({
    'node_modules/zed': pkg('zed', '1.0.0', 'MIT'),
    'node_modules/alpha': pkg('alpha', '2.0.0', 'ISC', { LICENSE: `ISC\n${'='.repeat(72)}\nEND OF ALPHA\n` }),
    'node_modules/x/node_modules/alpha': pkg('alpha', '1.0.0', 'MIT'),
    'mcp-x/node_modules/zed': pkg('zed', '1.0.0', 'MIT'),
  });
  const parts = [
    { label: 'the renderer', dirs: ['node_modules/zed', 'node_modules/alpha'] },
    { label: 'mcp-x', dirs: ['mcp-x/node_modules/zed', 'node_modules/x/node_modules/alpha'] },
  ];

  it('one section per package and version, sorted, saying which parts ship it', () => {
    const text = list(root, parts);
    expect(tp.sectionTitles(text)).toEqual(['alpha 1.0.0', 'alpha 2.0.0', 'zed 1.0.0']);
    expect(text).toMatch(/=== zed 1\.0\.0 ===\nShipped by: mcp-x, the renderer\n/);
  });

  it('is the same whatever the order of the parts and their folders', () => {
    const one = list(root, parts);
    expect(list(root, [...parts].reverse().map(p => ({ ...p, dirs: [...p.dirs].reverse() })))).toBe(one);
  });

  it('refuses a carried text holding a line of the titles\' own form', () => {
    const forged = tree({ 'node_modules/f': pkg('f', '1.0.0', 'MIT', { LICENSE: `MIT\n${tp.sectionTitleLine('other 9.9.9')}\n` }) });
    expect(() => list(forged, [{ label: 'the renderer', dirs: ['node_modules/f'] }])).toThrow(/f 1\.0\.0.*section/);
  });

  it('refuses a folder that holds no package.json', () => {
    expect(() => list(root, [{ label: 'the renderer', dirs: ['node_modules/missing'] }])).toThrow(/node_modules\/missing/);
  });
});

describe('18. the main process\'s packages are read from what was packed', () => {
  // The checkout: foo 1.0.0 hoisted, nothing at node_modules/qux. app.asar, as electron-builder laid it out: foo
  // 2.0.0 hoisted, bar 3.0.0 nested under qux, and baz, whose licence file is unpacked.
  const checkout = () => tree({ 'node_modules/foo': pkg('foo', '1.0.0', 'MIT', { LICENSE: MIT('Disk Foo') }) });
  const packed = () => {
    const app = fresh('app-src');
    const put = (rel: string, json: Record<string, unknown>, files: Record<string, string>) => {
      const dir = path.join(app, rel);
      fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
      fs.writeFileSync(path.join(dir, 'lib', 'index.js'), 'module.exports = 1;\n');
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    };
    fs.mkdirSync(path.join(app, 'electron', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(app, 'electron', 'dist', 'main.js'), '');
    put('node_modules/foo', { name: 'foo', version: '2.0.0', license: 'MIT' }, { LICENSE: MIT('Packed Foo') });
    put('node_modules/qux', { name: 'qux', version: '1.0.0', license: 'MIT' }, { LICENSE: MIT('Packed Qux') });
    put('node_modules/qux/node_modules/bar', { name: 'bar', version: '3.0.0', license: 'ISC' }, { LICENSE: 'ISC License\n\nCopyright (c) 2021 Packed Bar\n' });
    put('node_modules/baz', { name: 'baz', version: '1.0.0', license: 'MIT' }, { LICENCE: MIT('Unpacked Baz') });
    return app;
  };
  const expectPacked = (text: string) => {
    const titles = tp.sectionTitles(text);
    expect(titles).toEqual(expect.arrayContaining(['foo 2.0.0', 'bar 3.0.0', 'baz 1.0.0', 'qux 1.0.0']));
    expect(titles).not.toContain('foo 1.0.0');
    expect(text).toContain('Packed Foo');
    expect(text).toContain('Packed Bar');
    expect(text).toContain('Unpacked Baz');
    expect(text).not.toContain('Disk Foo');
  };

  it('a. from app.asar itself, an unpacked file from app.asar.unpacked, whatever the checkout holds at that path', async () => {
    const resources = fresh('resources');
    const asar = (await import('@electron/asar')).default;
    await asar.createPackageWithOptions(packed(), path.join(resources, 'app.asar'), { unpack: 'LICENCE' });
    expect(fs.existsSync(path.join(resources, 'app.asar.unpacked', 'node_modules', 'baz', 'LICENCE'))).toBe(true);
    const part = tp.packedPart({ resources, into: fresh('extracted') });
    expect(part.label).toBe('the main process');
    expect(part.dirs).toEqual(['node_modules/baz', 'node_modules/foo', 'node_modules/qux', 'node_modules/qux/node_modules/bar']);
    expectPacked(list(checkout(), [part]));
  });

  it('b. a part with a root of its own is read from it, the others from the project\'s root', () => {
    const own = tree({ 'node_modules/only-here': pkg('only-here', '1.0.0', 'MIT', { LICENSE: MIT('Own Root') }) });
    const text = list(checkout(), [{ label: 'the main process', dirs: ['node_modules/only-here'], root: own } as never, { label: 'mcp-x', dirs: ['node_modules/foo'] }]);
    expect(tp.sectionTitles(text)).toEqual(['foo 1.0.0', 'only-here 1.0.0']);
    expect(text).toContain('Own Root');
    expect(text).toContain('Disk Foo');
  });

  it('c. an app packed without asar is read from resources/app', () => {
    const resources = fresh('resources');
    fs.cpSync(packed(), path.join(resources, 'app'), { recursive: true });
    const part = tp.packedPart({ resources, into: fresh('extracted') });
    expect(part.dirs).toEqual(['node_modules/baz', 'node_modules/foo', 'node_modules/qux', 'node_modules/qux/node_modules/bar']);
    expectPacked(list(checkout(), [part]));
  });
});

describe('12. the list reaches the package', () => {
  it('electron-builder runs the hook that writes it, which is in the tree', () => {
    const build = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build as { afterPack?: string };
    expect(build.afterPack).toBe('./scripts/third-party/after-pack.mjs');
    expect(fs.existsSync(path.join(ROOT, build.afterPack!))).toBe(true);
  });

  it('it goes into the resources folder\'s licenses/, by platform', () => {
    expect(tp.listPath({ appOutDir: '/o', electronPlatformName: 'darwin', productFilename: 'Tars' })).toBe(path.join('/o', 'Tars.app', 'Contents', 'Resources', 'licenses', tp.LIST_NAME));
    expect(tp.listPath({ appOutDir: '/o', electronPlatformName: 'win32', productFilename: 'Tars' })).toBe(path.join('/o', 'resources', 'licenses', tp.LIST_NAME));
    expect(tp.listPath({ appOutDir: '/o', electronPlatformName: 'linux', productFilename: 'Tars' })).toBe(path.join('/o', 'resources', 'licenses', tp.LIST_NAME));
  });

  it('each MCP bundle is built with its metafile, which the list reads', () => {
    // mcp-shared has no build of its own: the six servers' bundles take it in.
    const bundled = fs.readdirSync(ROOT).filter(d => /^mcp-/.test(d) && fs.existsSync(path.join(ROOT, d, 'package.json')))
      .filter(d => (JSON.parse(fs.readFileSync(path.join(ROOT, d, 'package.json'), 'utf8')).scripts ?? {}).build);
    expect(bundled.length).toBe(6);
    for (const m of bundled) {
      const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, m, 'package.json'), 'utf8')).scripts as Record<string, string>;
      expect(scripts.build, m).toContain(`--metafile=${tp.MCP_METAFILE}`);
    }
  });
});

describe('13. sharp and @img, which nothing the app runs loads, are not packed', () => {
  // electron-builder's own matcher, as it reads build.files.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { FileMatcher } = require('app-builder-lib/out/fileMatcher') as { FileMatcher: new (from: string, to: string, expand: (s: string) => string, patterns: string[]) => { createFilter(): (file: string, stat: { isDirectory(): boolean }) => boolean } };
  const packs = FileMatcher && new FileMatcher('/app', '/out', s => s, BUILD.files).createFilter();
  const packed = (p: string) => packs(`/app/${p}`, { isDirectory: () => !/\.[a-z0-9]+$/i.test(p) });

  it.for([
    'node_modules/sharp', 'node_modules/sharp/package.json', 'node_modules/sharp/lib/index.js',
    'node_modules/@img', 'node_modules/@img/sharp-libvips-darwin-arm64', 'node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.17.3.dylib',
    'node_modules/@img/sharp-wasm32/package.json', 'node_modules/@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node',
    'node_modules/next/node_modules/sharp/package.json', 'node_modules/next/node_modules/@img/sharp-libvips-linux-x64/package.json',
  ])('leaves out %s', p => {
    expect(packed(p)).toBe(false);
  });

  it.for(['node_modules/@imgix/x/index.js', 'node_modules/sharp-x/index.js', 'node_modules/better-sqlite3/package.json', 'out/index.html'])('still packs %s', p => {
    expect(packed(p)).toBe(true);
  });

  it('unpacks neither', () => {
    expect(BUILD.asarUnpack.filter(p => /sharp|@img/.test(p))).toEqual([]);
  });

  it('only while nothing the app runs loads sharp, and the export serves its images unoptimized', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.name === 'node_modules' || e.name === 'dist' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx|js|mjs|cjs)$/.test(e.name) ? [path.join(d, e.name)] : []));
    const sources = [path.join(ROOT, 'electron'), path.join(ROOT, 'src'), ...fs.readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => path.join(ROOT, d, 'src'))].filter(d => fs.existsSync(d)).flatMap(walk);
    expect(sources.length).toBeGreaterThan(100);
    const loads = sources.filter(f => /(from\s+|require\(\s*|import\(\s*)['"](sharp|@img\/[^'"]+)['"]/.test(fs.readFileSync(f, 'utf8')));
    expect(loads.map(f => path.relative(ROOT, f))).toEqual([]);
    expect(fs.readFileSync(path.join(ROOT, 'next.config.ts'), 'utf8')).toMatch(/unoptimized:\s*true/);
  });
});

describe('16. next, which the main process never loads, is not packed', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { FileMatcher } = require('app-builder-lib/out/fileMatcher') as { FileMatcher: new (from: string, to: string, expand: (s: string) => string, patterns: string[]) => { createFilter(): (file: string, stat: { isDirectory(): boolean }) => boolean } };
  const packs = new FileMatcher('/app', '/out', s => s, BUILD.files).createFilter();
  const packed = (p: string) => packs(`/app/${p}`, { isDirectory: () => !/\.[a-z0-9]+$/i.test(p) });

  it.for([
    'node_modules/next', 'node_modules/next/package.json', 'node_modules/next/dist/server/next.js',
    'node_modules/next/dist/compiled/@vercel/og/index.node.js', 'node_modules/next/dist/compiled/react/cjs/react.production.js',
  ])('leaves out %s', p => {
    expect(packed(p)).toBe(false);
  });

  it.for(['node_modules/next-x/index.js', 'node_modules/@next/x/index.js', 'node_modules/x/node_modules/next-y/index.js', 'electron/dist/main.js'])('still packs %s', p => {
    expect(packed(p)).toBe(true);
  });

  it('unpacks none of it', () => {
    expect(BUILD.asarUnpack.filter(p => /(^|\/)next(\/|\{|$)/.test(p))).toEqual([]);
  });

  it('only while neither the main process, built or not, nor an MCP server loads next', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx|js|mjs|cjs)$/.test(e.name) ? [path.join(d, e.name)] : []));
    const sources = [path.join(ROOT, 'electron'), ...fs.readdirSync(ROOT).filter(d => /^mcp-/.test(d)).map(d => path.join(ROOT, d, 'src'))].filter(d => fs.existsSync(d)).flatMap(walk);
    expect(sources.length).toBeGreaterThan(100);
    const LOADS = /(from\s+|require\(\s*|import\(\s*)['"]next(\/[^'"]*)?['"]/;
    for (const sample of ["import x from 'next'", 'require("next/dist/server/next")', "await import('next/og')", "export { y } from 'next/headers'"]) expect(sample, sample).toMatch(LOADS);
    for (const sample of ["import x from 'next-themes'", "require('@next/env')", "import y from './next'"]) expect(sample, sample).not.toMatch(LOADS);
    expect(sources.filter(f => LOADS.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f))).toEqual([]);
  });
});
