/**
 * The list of the third-party code a packaged Tars ships beyond NOTICE's hand-written parts: the npm packages each
 * part bundled or packed, and the fonts the renderer's export serves. Generated at build from what was built, never
 * written by hand (the follow-up #754 named):
 *
 * - The renderer: every package Turbopack's graph of the export's own build names (`next build --analyze`, then
 *   `next analyze export`, by scripts/build-renderer.mjs), a superset of what the export ships. The graph names the
 *   chunks before their final names, so it is tied to out/ by construction, through build:renderer's stamp (out/'s
 *   digest, the snapshot, --analyze), not chunk by chunk.
 * - Each MCP server: the node_modules inputs of its bundle's esbuild metafile (MCP_METAFILE).
 * - The main process: the packages electron-builder packed into app.asar, read by its afterPack hook
 *   (scripts/third-party/after-pack.cjs), which writes the list into the resources folder's licenses/.
 * - The fonts: each @font-face of the export's stylesheets, its woff2's name table (its copyright, and its licence's
 *   URL: the files carry no licence text), the licence's text from licenses/.
 *
 * Each package's licence and notice files go in whole, with its copyright lines; a package that ships no licence file
 * gets its declared licence's standard text from licenses/, said so. A copyleft or unknown licence stops the build,
 * every one listed at once for review, unless scripts/third-party/reviewed.json records a decision for that package at
 * that version and that licence. Nothing in it depends on the run: sorted, no date.
 *
 * The packages next vendors (next/dist/compiled/<name>) are listed under next, as "<name> (vendored by next <v>)",
 * with their own licence files; what a folder does not say comes from scripts/third-party/next-vendored.json, which
 * holds for the one next version it was reviewed for: another next stops the build until it is reviewed again. So
 * do the packages a file of next bundles (its nomodule polyfill: core-js, whatwg-fetch, object-assign), listed from
 * the same table whenever a part ships that file, as "<name> <version> (bundled in next <v>'s <what>)".
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import asar from '@electron/asar';

export class ThirdPartyRefused extends Error {
  constructor(message) { super(message); this.name = 'ThirdPartyRefused'; }
}
const refuse = message => { throw new ThirdPartyRefused(message); };

/** The list's file name, in the resources folder's licenses/. */
export const LIST_NAME = 'third-party.txt';
/** Where each MCP server's build writes its esbuild metafile, relative to its folder. */
export const MCP_METAFILE = 'dist/meta.json';

const posix = p => String(p).replace(/\\/g, '/');

/** Where next vendors the packages of others, under its own folder. */
const VENDORED = '/next/dist/compiled/';

/**
 * The folder of the package a module's file belongs to (the last node_modules on its path), or null for Tars's own.
 * A package next vendors is its own folder under next/dist/compiled, scoped ones whole; a file beside them is next's.
 */
export function packageDir(file) {
  const segs = posix(file).replace(/^\[project\]\//, '').split('/');
  const at = segs.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= segs.length) return null;
  const scoped = segs[at + 1].startsWith('@');
  if (scoped && at + 2 >= segs.length) return null;
  if (segs.slice(at + 1, at + 4).join('/') === 'next/dist/compiled') {
    const vscoped = segs[at + 4]?.startsWith('@');
    const end = at + (vscoped ? 6 : 5);
    if (segs.length > end) return segs.slice(0, end).join('/');
  }
  return segs.slice(0, at + (scoped ? 3 : 2)).join('/');
}

/** For a folder next vendors: next's own folder and the vendored package's name; else null. */
function vendoredBy(dir) {
  const at = dir.lastIndexOf(VENDORED);
  return at < 0 ? null : { nextDir: dir.slice(0, at + '/next'.length), name: dir.slice(at + VENDORED.length) };
}

const sortedUnique = items => [...new Set(items)].sort();

/** An MCP bundle's packages: its metafile's node_modules inputs, relative to the project (its folder is `mcpDir`). */
export function packagesFromMetafile(meta, mcpDir) {
  const dirs = Object.keys(meta?.inputs ?? {}).map(packageDir).filter(Boolean);
  return sortedUnique(dirs.map(d => path.posix.normalize(`${posix(mcpDir)}/${d}`)));
}

/**
 * The main process's packages: the package roots app.asar holds (a package.json right under a node_modules name),
 * and the folders next vendors, which may hold no package.json.
 */
export function packagesFromAsar(files) {
  const dirs = [];
  for (const f of files) {
    const p = posix(f).replace(/^\/+/, '');
    const own = packageDir(p);
    if (own && vendoredBy(own)) { dirs.push(own); continue; }
    if (!p.endsWith('/package.json')) continue;
    const dir = p.slice(0, -'/package.json'.length);
    if (packageDir(`${dir}/x`) === dir) dirs.push(dir);
  }
  return sortedUnique(dirs);
}

/**
 * The main process's part, read from what was packed (`resources`, the packed app's resources folder), never from
 * the checkout: electron-builder's npm collector lays app.asar's node_modules out its own way (one version hoisted,
 * another nested under its dependent), so the checkout may hold no folder, or another version, at a path app.asar
 * holds. Each package root's package.json and its own files are copied out of app.asar (an unpacked one from
 * app.asar.unpacked) into `into`, the part's root; an app packed without asar is read from resources/app itself.
 */
export function packedPart({ resources, into, label = 'the main process' }) {
  const asarFile = path.join(resources, 'app.asar');
  if (!fs.existsSync(asarFile)) {
    const app = path.join(resources, 'app');
    const files = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(`/${posix(path.relative(app, p))}`); } };
    walk(app);
    return { label, dirs: packagesFromAsar(files), root: app };
  }
  const files = asar.listPackage(asarFile, { isPack: false }).map(f => posix(f).replace(/^\/+/, ''));
  const dirs = packagesFromAsar(files);
  const wanted = new Set(dirs.map(d => `${d}/`));
  for (const d of dirs) { const by = vendoredBy(d); if (by) wanted.add(`${by.nextDir}/package.json`); }
  for (const f of files) {
    const slash = f.lastIndexOf('/');
    if (!wanted.has(f.slice(0, slash + 1)) && !wanted.has(f)) continue;
    if ('files' in asar.statFile(asarFile, f, true)) continue;
    fs.mkdirSync(path.join(into, f.slice(0, slash)), { recursive: true });
    fs.writeFileSync(path.join(into, f), asar.extractFile(asarFile, f));
  }
  return { label, dirs, root: into };
}

/**
 * A digest of an export folder: every file's path from the folder and its bytes, in path order. It names that
 * export's exact bytes, so build:renderer's stamp ties its graph to one out/, and a changed out/ is seen.
 */
export function exportDigest(dir) {
  const hash = crypto.createHash('sha256');
  const files = [];
  const walkAll = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkAll(path.join(d, e.name), r);
      else files.push(r);
    }
  };
  walkAll(dir, '');
  for (const f of files.sort()) {
    const bytes = fs.readFileSync(path.join(dir, f));
    hash.update(`${f}\0${bytes.length}\0`).update(crypto.createHash('sha256').update(bytes).digest('hex')).update('\n');
  }
  return hash.digest('hex');
}

/** How far the graph's total client size may stray from out/'s before it is worth a warning (06/12: about 40 bytes a chunk). */
const SIZE_SLACK = 0.01;

/**
 * The renderer's packages, from `next analyze export`'s JSON Lines, and warnings. The graph is the export's by
 * construction: build:renderer's `stamp` says next build ran with --analyze, which snapshot the graph is and the digest
 * of the out/ it wrote, and `outDigest` is out/'s now. Every package the graph names is listed, a superset of what the
 * export ships: its module records of every layer, its parts' source paths (a chunk's module list names only the
 * module the others were hoisted into) and its chunks' modules. The chunks themselves cannot be matched by name (the
 * graph names them before their final names), so their count and total size against out/'s `shipped` (each a name and
 * a size) give a warning, never a refusal.
 */
export function rendererPackages({ graph, stamp, outDigest, shipped }) {
  if (!stamp) refuse('the renderer\'s module graph has no stamp from build:renderer (build/third-party/renderer-graph.json): it is not a graph build:renderer took with the export');
  if (!stamp.build?.includes('--analyze')) refuse(`the renderer's module graph was stamped from a next build without --analyze (${JSON.stringify(stamp.build)}): it is not that build's own graph`);
  if (stamp.out !== outDigest) refuse('out/ changed since the renderer\'s module graph was taken with it: build the renderer again (npm run build:renderer)');
  // The graph's own bytes: an export run again into the same file and stopped names the same snapshot, cut short.
  if (stamp.graph !== crypto.createHash('sha256').update(String(graph)).digest('hex')) refuse('build/third-party/renderer-graph.jsonl is not the one build:renderer took: its bytes changed since it was stamped (an export cut short, or run again). Build the renderer again (npm run build:renderer)');
  // An ident is the file, then its layer and transforms after a space; a record's path is the file alone.
  const file = ident => String(ident).split(' ', 1)[0];
  const recorded = new Map();
  const paths = [];
  const outputs = [];
  let meta = null;
  let modules = 0;
  // A chunk's parts come again under every route that loads it: its size is read under the first.
  const clientSizes = new Map();
  const sizedUnder = new Map();
  for (const line of String(graph).split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.type === 'meta') meta = r;
    else if (r.type === 'module') { modules++; recorded.set(r.ident, r.path ?? file(r.ident)); paths.push(recorded.get(r.ident)); }
    else if (r.type === 'output') outputs.push(...r.modules);
    else if (r.type === 'part') {
      paths.push(file(r.source_path));
      const f = posix(r.filename);
      if (f.startsWith('[client-fs]/') && f.endsWith('.js') && (sizedUnder.get(f) ?? r.route) === r.route) {
        sizedUnder.set(f, r.route);
        clientSizes.set(f, (clientSizes.get(f) ?? 0) + r.size);
      }
    }
  }
  if (modules === 0) refuse('the renderer\'s module graph holds no module: it is not a graph `next analyze export` wrote');
  for (const ident of outputs) paths.push(recorded.get(ident) ?? file(ident));
  if (meta?.snapshot_name !== stamp.snapshot) refuse(`the renderer's module graph is snapshot ${meta?.snapshot_name ?? '(none)'}, and build:renderer stamped ${stamp.snapshot}: it is not the graph build:renderer took`);
  const warnings = [];
  if (clientSizes.size !== shipped.length) warnings.push(`the graph holds ${clientSizes.size} client chunks, and out/ ships ${shipped.length}`);
  const graphBytes = [...clientSizes.values()].reduce((a, b) => a + b, 0);
  const outBytes = shipped.reduce((a, c) => a + c.size, 0);
  if (Math.abs(graphBytes - outBytes) > SIZE_SLACK * outBytes) warnings.push(`the graph's client chunks come to ${graphBytes} bytes, and out/'s to ${outBytes}`);
  const files = sortedUnique(paths.map(p => posix(p).replace(/^\[project\]\//, '')));
  return { dirs: sortedUnique(paths.map(packageDir).filter(Boolean)), files, warnings };
}

/** Licences that ask for attribution and their text, and no more. */
const PERMISSIVE = new Set(['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0', 'Python-2.0', 'Zlib', 'CC-BY-3.0', 'CC-BY-4.0', 'BSL-1.0', 'X11']);
const COPYLEFT = /^(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL|CPL|CC-BY-SA|CC-BY-NC-SA)-/i;
const RANK = { permissive: 0, copyleft: 1, unknown: 2 };

function leaf(id) {
  const plain = id.replace(/\+$/, '');
  if (PERMISSIVE.has(plain)) return { verdict: 'permissive', chosen: plain };
  if (COPYLEFT.test(plain)) return { verdict: 'copyleft', chosen: plain };
  return { verdict: 'unknown', chosen: plain };
}

/**
 * An SPDX expression judged: `A OR B` is the better of the two (its permissive alternative), `A AND B` the worse,
 * `A WITH exception` is A's. Anything that does not parse is unknown.
 */
export function classify(expr) {
  const tokens = String(expr ?? '').match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const atom = () => {
    const t = tokens[i++];
    if (t === undefined || t === ')' || /^(AND|OR|WITH)$/.test(t)) throw new Error('bad');
    if (t === '(') {
      const v = or();
      if (tokens[i++] !== ')') throw new Error('bad');
      return v;
    }
    const v = leaf(t);
    if (tokens[i] === 'WITH') { i++; if (!tokens[i++]) throw new Error('bad'); }
    return v;
  };
  const and = () => {
    let v = atom();
    while (tokens[i] === 'AND') { i++; const w = atom(); v = RANK[w.verdict] > RANK[v.verdict] ? w : { ...v, chosen: v.verdict === 'permissive' && w.verdict === 'permissive' ? null : v.chosen }; }
    return v;
  };
  const or = () => {
    let v = and();
    while (tokens[i] === 'OR') { i++; const w = and(); if (RANK[w.verdict] < RANK[v.verdict]) v = w; }
    return v;
  };
  try {
    if (tokens.length === 0) return { verdict: 'unknown', chosen: null };
    const v = or();
    if (i !== tokens.length) throw new Error('bad');
    return v;
  } catch {
    return { verdict: 'unknown', chosen: null };
  }
}

/** The licence a package.json declares, as an SPDX expression: its license field, or its legacy licenses array. */
export function declaredLicence(json) {
  const type = l => (typeof l === 'string' ? l : l?.type ?? '');
  if (json.license) return type(json.license);
  if (Array.isArray(json.licenses) && json.licenses.length) {
    const ids = json.licenses.map(type).filter(Boolean);
    return ids.length > 1 ? `(${ids.join(' OR ')})` : ids[0] ?? '';
  }
  return '';
}

const LICENCE_FILE = /^((un)?licen[cs]e|copying)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

/** The copyright lines of a set of files, never a template's or prose's (the rule of cliproxy's notice). */
function copyrights(files) {
  const lines = new Set();
  for (const f of files) {
    for (const raw of f.text.split('\n')) {
      const line = raw.trim();
      const stated = /^copyright\s*(\(c\)|©)|^copyright\s+\d{4}/i.test(line) || /(\(c\)|©)\s*\d{4}/i.test(line);
      if (stated && !/\[yyyy\]|\{yyyy\}|<year>/i.test(line)) lines.add(line);
    }
  }
  return [...lines];
}

const author = a => (typeof a === 'string' ? a : a?.name ? `${a.name}${a.email ? ` <${a.email}>` : ''}` : '');

const RULE = '='.repeat(72);
const TITLE = /^=== (.+) ===$/;

/** A section's title line, under a rule of 72 "=": marked, so that no licence's own text can make one. */
export function sectionTitleLine(title) {
  return `=== ${title} ===`;
}

/** The titles of a list's sections, in order. */
export function sectionTitles(text) {
  return text.split('\n').map(l => TITLE.exec(l)?.[1]).filter(Boolean);
}

const ending = text => (text.endsWith('\n') ? text : `${text}\n`);
const body = files => (files.length === 1 ? ending(files[0].text) : files.map(f => `--- ${f.name}\n${ending(f.text)}`).join('\n'));

/** What a font's licence URL (its woff2's name ID 14) names, and the text licenses/ holds for it. */
const FONT_LICENCES = [
  [/^https?:\/\/(openfontlicense\.org|scripts\.sil\.org\/OFL)\b/i, 'OFL-1.1'],
  [/^https?:\/\/www\.apache\.org\/licenses\/LICENSE-2\.0\b/i, 'Apache-2.0'],
];

/** A WOFF2's name table records (platform 3), by name ID: 0 its copyright, 1 its family, 13 and 14 its licence. */
export function woff2Names(buf) {
  if (buf.toString('latin1', 0, 4) !== 'wOF2') refuse('not a WOFF2 file');
  const count = buf.readUInt16BE(12);
  const compressed = buf.readUInt32BE(20);
  let at = 48;
  const b128 = () => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const b = buf[at++];
      v = (v * 128) + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    refuse('a WOFF2 table directory that does not parse');
  };
  const tables = [];
  for (let k = 0; k < count; k++) {
    const flags = buf[at++];
    let tag = flags & 63;
    if (tag === 63) { tag = buf.toString('latin1', at, at + 4); at += 4; }
    const version = flags >> 6;
    const length = b128();
    const transformed = tag === 10 || tag === 11 ? version === 0 : version !== 0;
    tables.push({ tag, length: transformed ? b128() : length });
  }
  const data = zlib.brotliDecompressSync(buf.subarray(at, at + compressed));
  let offset = 0;
  let name = null;
  for (const t of tables) {
    if (t.tag === 5 || t.tag === 'name') name = data.subarray(offset, offset + t.length);
    offset += t.length;
  }
  const out = {};
  if (!name) return out;
  const records = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  for (let r = 0; r < records; r++) {
    const p = 6 + 12 * r;
    const id = name.readUInt16BE(p + 6);
    if (name.readUInt16BE(p) !== 3 || ![0, 1, 13, 14].includes(id) || id in out) continue;
    const s = Buffer.from(name.subarray(strings + name.readUInt16BE(p + 10), strings + name.readUInt16BE(p + 10) + name.readUInt16BE(p + 8)));
    out[id] = s.swap16().toString('utf16le');
  }
  return out;
}

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, ext) : e.name.endsWith(ext) ? [p] : [];
  });
}

/** The fonts the export serves: each @font-face of its stylesheets, read from its woff2, by family. */
export function fontsFromExport(outDir) {
  const families = new Map();
  for (const css of walk(path.join(outDir, '_next', 'static'), '.css').sort()) {
    for (const m of fs.readFileSync(css, 'utf8').matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const family = /font-family:\s*([^;]+)/.exec(m[1])?.[1].trim().replace(/^['"]|['"]$/g, '');
      if (!family) continue;
      for (const u of m[1].matchAll(/url\(\s*['"]?([^)'"]+\.woff2)['"]?\s*\)/g)) {
        const file = path.resolve(path.dirname(css), u[1]);
        if (!families.has(family)) families.set(family, new Set());
        families.get(family).add(file);
      }
    }
  }
  return [...families.keys()].sort().map(family => {
    const files = [...families.get(family)].sort();
    const copyright = new Set();
    let licence = null;
    for (const file of files) {
      const names = woff2Names(fs.readFileSync(file));
      if (!names[0]) refuse(`${family}: ${path.basename(file)} states no copyright (its name table has no ID 0)`);
      copyright.add(names[0]);
      const url = names[14] ?? '';
      const found = FONT_LICENCES.find(([re]) => re.test(url));
      if (!found) refuse(`${family}: ${path.basename(file)}'s licence URL ${url || '(none)'} is not one the list knows the text of`);
      licence = found[1];
    }
    return { family, files: files.map(f => path.basename(f)), copyright: [...copyright].join(' | '), licence };
  });
}

/**
 * The renderer's part of the list: the packages its graph names (`renderer`, from rendererPackages), and the files of
 * next that bundle packages of others (the reviewed table's `bundles`) which out/ ships, found by their content as
 * well as by the graph: a file of out/, at any depth, with a bundle's exact bytes, or holding one of its packages'
 * evidence strings (a rebuilt copy). A module graph may leave such a raw asset out. `found` says which file of out/
 * holds which bundle, and how.
 */
export function rendererPart({ root, renderer, outDir, vendored }) {
  const found = [];
  const bundles = Object.entries(vendored?.bundles ?? {}).map(([rel, b]) => {
    const file = path.join(root, 'node_modules', 'next', rel);
    return { rel, b, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null };
  });
  const files = [];
  const walkAll = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walkAll(p); else if (e.isFile()) files.push(p); } };
  if (bundles.length && fs.existsSync(outDir)) walkAll(outDir);
  for (const f of files.sort()) {
    const bytes = fs.readFileSync(f);
    for (const { rel, b, bytes: own } of bundles) {
      if (found.some(x => x.bundle === rel)) continue;
      const by = own && own.equals(bytes) ? 'bytes' : b.packages.some(pkg => pkg.evidence && bytes.includes(pkg.evidence)) ? 'evidence' : null;
      if (by) found.push({ bundle: rel, file: posix(path.relative(outDir, f)), by });
    }
  }
  return {
    label: 'the renderer',
    dirs: renderer.dirs,
    files: sortedUnique([...(renderer.files ?? []), ...found.map(x => `node_modules/next/${x.bundle}`)]),
    found,
  };
}

/** The folder of the resources where the list goes, for electron-builder's afterPack context. */
export function listPath({ appOutDir, electronPlatformName, productFilename }) {
  const resources = electronPlatformName === 'darwin' || electronPlatformName === 'mas'
    ? path.join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOutDir, 'resources');
  return path.join(resources, 'licenses', LIST_NAME);
}

/**
 * The list: every package each part ships (`parts`: a label and its package folders, relative to the part's own `root`
 * when it has one, else to `root`), once per
 * name and version, then the fonts. Refused, with every problem listed, when a licence is copyleft or unknown and not
 * reviewed, when a package ships no licence text and licenses/ has no standard text for its licence, or when a carried
 * text could make a section of its own.
 */
export function thirdPartyList({ root, parts, fonts, reviewed, licencesDir, vendored = null }) {
  const problems = [];
  const packages = new Map();
  const staleTable = new Set();
  for (const part of parts) {
    // A part's folders are relative to its own root when it has one (what was packed: packedPart), else the project's.
    const base = part.root ?? root;
    for (const dir of part.dirs) {
      const file = path.join(base, dir, 'package.json');
      const by = vendoredBy(dir);
      if (by) {
        // A package next vendors: its name is its folder's, its version next's, its facts the reviewed table's
        // where it has none of its own. The table holds for the one next it was reviewed for.
        const next = JSON.parse(fs.readFileSync(path.join(base, by.nextDir, 'package.json'), 'utf8')).version;
        if (vendored?.next !== next) { staleTable.add(`scripts/third-party/next-vendored.json was reviewed for next ${vendored?.next ?? '(none)'}, and next ${next} vendors packages the app ships: review it again for ${next}`); continue; }
        const json = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        const key = `vendored ${by.name} ${next}`;
        const entry = packages.get(key) ?? { name: by.name, version: next, json, dirs: [], parts: new Set(), vendored: vendored.packages?.[by.name] ?? null, inNext: true };
        entry.dirs.push({ rel: dir, at: path.join(base, dir) });
        entry.parts.add(part.label);
        packages.set(key, entry);
        continue;
      }
      if (!fs.existsSync(file)) { problems.push(`${dir} (shipped by ${part.label}) holds no package.json`); continue; }
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      const key = `${json.name} ${json.version}`;
      const entry = packages.get(key) ?? { name: json.name, version: json.version, json, dirs: [], parts: new Set() };
      entry.dirs.push({ rel: dir, at: path.join(base, dir) });
      entry.parts.add(part.label);
      packages.set(key, entry);
    }
  }
  // A file of next that bundles packages of others (its nomodule polyfill), shipped by a part: each package it holds,
  // from the reviewed table, held to the next it was reviewed for.
  for (const part of parts) {
    for (const f of part.files ?? []) {
      // As the graph names a file: [project]/ before it, a layer or a transform after a space.
      const p = posix(f).replace(/^\[project\]\//, '').split(' ', 1)[0];
      const at = p.lastIndexOf('node_modules/next/');
      if (at < 0 || (at > 0 && p[at - 1] !== '/')) continue;
      const nextDir = p.slice(0, at + 'node_modules/next'.length);
      const rel = p.slice(at + 'node_modules/next/'.length);
      const next = JSON.parse(fs.readFileSync(path.join(root, nextDir, 'package.json'), 'utf8')).version;
      if (vendored?.next !== next) {
        if (/^dist\/build\/polyfills\//.test(rel) || vendored?.bundles?.[rel]) staleTable.add(`scripts/third-party/next-vendored.json was reviewed for next ${vendored?.next ?? '(none)'}, and next ${next} vendors packages the app ships: review it again for ${next}`);
        continue;
      }
      const bundle = vendored.bundles?.[rel];
      if (!bundle) continue;
      for (const b of bundle.packages) {
        const key = `bundled ${b.name} ${b.version} ${next} ${rel}`;
        const entry = packages.get(key) ?? { name: b.name, version: b.version, json: {}, dirs: [{ rel: nextDir, at: path.join(root, nextDir) }], parts: new Set(), bundled: { ...b, what: bundle.what, next, rel } };
        entry.parts.add(part.label);
        packages.set(key, entry);
      }
    }
  }
  problems.push(...staleTable);
  const byName = (a, b) => (a.name === b.name ? a.version.localeCompare(b.version, 'en', { numeric: true }) : a.name < b.name ? -1 : 1);
  const sections = [];
  for (const p of [...packages.values()].sort(byName)) {
    const named = p.inNext ? `${p.name} (vendored by next ${p.version})`
      : p.bundled ? `${p.name} ${p.version} (bundled in next ${p.bundled.next}'s ${p.bundled.what})`
      : `${p.name} ${p.version}`;
    const shippedBy = [...p.parts].sort().join(', ');
    const first = [...p.dirs].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))[0];
    const dir = first.at;
    // A bundled package has no folder of its own: nothing of next's is read for it.
    const names = p.bundled ? [] : fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort();
    const declared = declaredLicence(p.json);
    let licence = p.bundled ? p.bundled.licence : declared;
    if (p.inNext) {
      // The reviewed table answers what the vendored folder does not say: its licence, or its copyright when it has
      // no licence file. It must not contradict what the folder says.
      const t = p.vendored;
      const hasFile = names.some(n => LICENCE_FILE.test(n));
      if (!t && (!declared || !hasFile)) { problems.push(`${named}: ${declared ? 'ships no licence file' : 'declares no licence'}, and scripts/third-party/next-vendored.json has no entry for it`); continue; }
      if (t && declared && t.licence !== declared) { problems.push(`${named}: its package.json declares ${declared}, and scripts/third-party/next-vendored.json says ${t.licence}`); continue; }
      licence = declared || t.licence;
    }
    const { verdict, chosen } = classify(licence);
    const review = reviewed.find(r => r.package === p.name && r.version === p.version && r.licence === licence);
    if (verdict !== 'permissive' && !review) problems.push(`${named}: ${licence || '(no licence declared)'} (${verdict}), shipped by ${shippedBy}`);
    const read = name => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') });
    // "SEE LICENSE IN <file>": the package names its licence's file itself.
    const namedFile = /^SEE LICEN[CS]E IN (.+)$/i.exec(licence)?.[1].trim();
    const own = names.filter(n => LICENCE_FILE.test(n) || n === namedFile);
    let files = [...own, ...names.filter(n => NOTICE_FILE.test(n) && !own.includes(n))].map(read);
    const source = p.inNext
      ? `Source: vendored in next ${p.version}, ${posix(first.rel)}${p.vendored ? ` (reviewed facts: scripts/third-party/next-vendored.json, ${p.vendored.source})` : ''}`
      : p.bundled
      ? `Source: bundled in next ${p.bundled.next}, ${posix(first.rel)}/${p.bundled.rel} (reviewed facts: scripts/third-party/next-vendored.json, ${p.bundled.source})`
      : `Source: https://www.npmjs.com/package/${p.name}/v/${p.version}`;
    const head = [`Shipped by: ${shippedBy}`, `Licence: ${licence || '(none declared)'}`, source];
    const found = copyrights(files);
    if (p.inNext && found.length === 0 && own.length === 0) found.push(...(p.vendored?.copyright ?? []));
    if (p.bundled) found.push(...p.bundled.copyright);
    if (own.length === 0) {
      const standard = chosen && path.join(licencesDir, `${chosen}.txt`);
      if (!standard || !fs.existsSync(standard)) {
        problems.push(`${named}: ships no licence file, and licenses/ has no standard text for ${chosen ?? (licence || 'its licence')}`);
        continue;
      }
      head.push(`${p.name} ships no licence file: the ${chosen} License's standard text follows (licenses/${chosen}.txt).`);
      files = [{ name: `licenses/${chosen}.txt`, text: fs.readFileSync(standard, 'utf8') }, ...files];
    }
    const by = author(p.json.author);
    const tableAuthor = p.inNext ? p.vendored?.author : p.bundled ? p.bundled.author : null;
    head.push(...(found.length ? found.map(c => `Copyright: ${c}`)
      : by ? [`Copyright: not stated in its files; author (package.json): ${by}`]
      : tableAuthor ? [`Copyright: not stated in its files; author (scripts/third-party/next-vendored.json): ${tableAuthor}`]
      : ['Copyright: not stated']));
    if (review) head.push(`Reviewed: ${review.decision}`);
    const forged = files.find(f => f.text.split('\n').some(l => TITLE.test(l)));
    if (forged) { problems.push(`${named}: its ${forged.name} holds a line of the form of the list's section titles, which would make a section of its own`); continue; }
    sections.push(`${RULE}\n${sectionTitleLine(named)}\n${head.join('\n')}\n\n${body(files)}`);
  }
  for (const f of [...fonts].sort((a, b) => (a.family < b.family ? -1 : 1))) {
    const text = path.join(licencesDir, `${f.licence}.txt`);
    if (!fs.existsSync(text)) { problems.push(`Font ${f.family}: licenses/ has no text for ${f.licence}`); continue; }
    sections.push(`${RULE}\n${sectionTitleLine(`Font: ${f.family}`)}\nServed by: the renderer (${f.files.join(', ')})\nLicence: ${f.licence}\nCopyright: ${f.copyright}\n\n${ending(fs.readFileSync(text, 'utf8'))}`);
  }
  if (problems.length) refuse(`the third-party list is refused, for review (scripts/third-party/reviewed.json records a decision):\n- ${problems.join('\n- ')}`);
  const intro = [
    'Tars: third-party software in this package',
    '',
    `The ${packages.size} npm packages the renderer's export, the MCP servers' bundles and the main process ship, and the`,
    `${fonts.length} font families the renderer serves, each with its licence and copyright. Generated when the package`,
    'is built, from what each part bundled or packed (scripts/third-party/). NOTICE, beside the licenses/ folder,',
    'names the rest.',
    '',
  ].join('\n');
  return [intro, ...sections].join('\n');
}
