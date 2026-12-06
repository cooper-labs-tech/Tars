/**
 * The third-party notice of the proxy Tars ships (cli-proxy-api, scripts/cliproxy/build.mjs). The binary is Go,
 * statically linked: what it carries is CLIProxyAPI with Tars's patch, every Go module the build linked, and Go's own
 * runtime and standard library. So the notice is generated from each built binary, never written by hand:
 *
 * - The modules are the binary's own, from `go version -m` on it, not go.mod's: go.mod names what the module graph
 *   needs (41 direct and 70 indirect at the pin), the build info what was linked, and that differs by target.
 * - Each module's licence and notice files are read from the build's own module cache (GOMODCACHE in the build's work
 *   folder), at the path Go writes them (capitals escaped, `!b` for `B`), the replacement's when a module is replaced.
 *   They go in whole, with their copyright lines listed, and the copyright a REUSE module states in `.reuse/dep5`.
 * - A module whose licence cannot be found, a module replaced by a local folder, a GOROOT of another Go than the
 *   binary's, a source with no licence: each refuses the build, saying which.
 * - Nothing in it depends on the run: the modules and files are sorted, and there is no date. Two builds of the same
 *   binary write the same notice.
 *
 * The notice is written as NOTICE beside each target's binary, in the folder extraResources copies to `cliproxy/` in
 * the app's resources.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** The notice's file name beside each binary, which package.json's extraResources filter for cliproxy/ carries. */
export const NOTICE_NAME = 'NOTICE';

export class NoticeRefused extends Error {
  constructor(message) { super(message); this.name = 'NoticeRefused'; }
}
const refuse = message => { throw new NoticeRefused(message); };

/**
 * `go version -m`'s output: the Go version, the main module, and every module linked, with its replacement when the
 * build replaced it.
 */
export function parseBuildInfo(text) {
  const lines = String(text).split('\n');
  const head = /:\s+(go\S+)\s*$/.exec(lines[0] ?? '');
  if (!head) refuse('go version -m shows no Go version for this binary');
  let main = null;
  const deps = [];
  for (const line of lines.slice(1)) {
    const [, kind, p, version] = line.split('\t');
    if (kind === 'mod') main = { path: p, version };
    else if (kind === 'dep') deps.push({ path: p, version });
    else if (kind === '=>') {
      const last = deps[deps.length - 1];
      if (!last) refuse('go version -m shows a replacement with no module before it');
      last.replace = { path: p, version: version || null };
    }
  }
  if (!main || deps.length === 0) refuse('go version -m shows no module linked into this binary: no notice can be made from it');
  return { go: head[1], main, deps };
}

/** A module path or version as Go's module cache writes it: each capital is `!` and the letter in lower case. */
export function escapeModulePath(s) {
  return s.replace(/[A-Z]/g, c => `!${c.toLowerCase()}`);
}

const LICENCE_FILE = /^((un)?licen[cs]e|copying|copyright|(mit|apache|bsd)[-_]licen[cs]e)([-._].*)?$/i;
const NOTICE_FILE = /^(notice|patents)([-._].*)?$/i;

/** The licence and notice files at a folder's root (a NOTICE, and a PATENTS grant as golang.org/x carries), each sorted by name. */
function filesIn(dir) {
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort();
  const read = name => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') });
  return {
    licences: names.filter(n => LICENCE_FILE.test(n)).map(read),
    notices: names.filter(n => NOTICE_FILE.test(n) && !LICENCE_FILE.test(n)).map(read),
  };
}

/**
 * The copyright lines of a set of files, never a template's: a line whose word Copyright is followed by a (c), a © or
 * a year (not prose that merely starts with the word, yaml.v3's "copyright staring in 2011 when..."), or one that gives
 * a (c) or © followed by a year ("MinIO Cloud Storage, (C) 2014-2020 MinIO, Inc."), which a licence's lettered clause,
 * "(c) You must retain", is not.
 */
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

/** The copyright a REUSE module states for its files in `.reuse/dep5` (its "Copyright:" fields), when it has one. */
function reuseCopyrights(dir) {
  const dep5 = path.join(dir, '.reuse', 'dep5');
  if (!fs.existsSync(dep5)) return [];
  const found = fs.readFileSync(dep5, 'utf8').split('\n').map(l => /^copyright:\s*(.+)$/i.exec(l.trim())?.[1]).filter(Boolean);
  return [...new Set(found)].map(c => `${c} (.reuse/dep5)`);
}

/** The folder of a linked module in the module cache: its replacement's when it was replaced. */
function moduleDir(gomodcache, dep) {
  const named = `${dep.path} ${dep.version}`;
  if (dep.replace && !dep.replace.version) {
    refuse(`a local folder (${dep.replace.path}) replaces ${named}: it has no published source for the notice to cite`);
  }
  const linked = dep.replace ?? dep;
  const dir = path.join(gomodcache, `${escapeModulePath(linked.path)}@${escapeModulePath(linked.version)}`);
  if (!fs.existsSync(dir)) refuse(`${named} is not in the build's module cache (${dir}): its licence cannot be read`);
  return { dir, linked };
}

const RULE = '='.repeat(72);
const TITLE = /^=== (.+) ===$/;
const ending = text => (text.endsWith('\n') ? text : `${text}\n`);

/**
 * A section's title line, under a rule of 72 "=". A licence may hold the rule itself (circl's does), so the title line
 * carries the mark, and no text the notice carries may hold a line of that form: one that does is refused.
 */
export function sectionTitleLine(title) {
  return `=== ${title} ===`;
}

/** The titles of a notice's sections, in order: the marked lines, which only the notice itself writes. */
export function sectionTitles(text) {
  return text.split('\n').map(l => TITLE.exec(l)?.[1]).filter(Boolean);
}

function section(title, lines, files, named = title) {
  for (const f of files) {
    if (f.text.split('\n').some(l => TITLE.test(l))) refuse(`${named}: its ${f.name} holds a line of the form of the notice's section titles, which would make a section of its own`);
  }
  const body = files.length === 1 ? ending(files[0].text) : files.map(f => `--- ${f.name}\n${ending(f.text)}`).join('\n');
  return `${RULE}\n${sectionTitleLine(title)}\n${lines.join('\n')}\n\n${body}`;
}

function copyrightLines(files, extra = []) {
  const found = [...copyrights(files), ...extra];
  return found.length ? found.map(c => `Copyright: ${c}`) : ['Copyright: not stated in its licence or notice files (their full text follows)'];
}

/**
 * The notice of one binary, from its `go version -m` output, the build's module cache, the GOROOT it was built with
 * and the pinned source (with its LICENSE).
 */
export function cliproxyNotice({ buildInfo, gomodcache, goroot, src, pin }) {
  const info = parseBuildInfo(buildInfo);

  const own = filesIn(src);
  if (own.licences.length === 0) refuse(`the source of ${pin.name} holds no licence file: the notice cannot carry its licence`);

  const goVersion = fs.existsSync(path.join(goroot, 'VERSION')) ? fs.readFileSync(path.join(goroot, 'VERSION'), 'utf8').split('\n')[0].trim() : '';
  if (goVersion !== info.go) refuse(`the binary was built with ${info.go}, and GOROOT (${goroot}) is ${goVersion || 'no Go version'}: its licence is not the binary's`);
  const goFiles = ['LICENSE', 'PATENTS'].filter(f => fs.existsSync(path.join(goroot, f))).map(name => ({ name, text: fs.readFileSync(path.join(goroot, name), 'utf8') }));
  if (!goFiles.some(f => f.name === 'LICENSE')) refuse(`GOROOT (${goroot}) holds no LICENSE: Go's licence cannot be carried`);

  const deps = [...info.deps].sort((a, b) => (a.path === b.path ? (a.version < b.version ? -1 : 1) : a.path < b.path ? -1 : 1));
  const modules = deps.map(dep => {
    const { dir, linked } = moduleDir(gomodcache, dep);
    const { licences, notices } = filesIn(dir);
    if (licences.length === 0) refuse(`no licence file in ${dep.path} ${dep.version} (${dir}): the notice cannot carry its licence`);
    const files = [...licences, ...notices];
    const title = dep.replace ? `${dep.path} ${dep.version}, replaced by ${linked.path} ${linked.version}` : `${dep.path} ${dep.version}`;
    const source = `Source: https://proxy.golang.org/${escapeModulePath(linked.path)}/@v/${escapeModulePath(linked.version)}.zip`;
    return section(title, [source, ...copyrightLines(files, reuseCopyrights(dir))], files, `${dep.path} ${dep.version}`);
  });

  const intro = [
    'cli-proxy-api: third-party notice',
    '',
    `cli-proxy-api, the account proxy Tars ships, is ${pin.name} ${pin.tag} as Tars builds it: changed by Tars's own`,
    'patch (scripts/cliproxy/tars.patch in Tars\'s repository), and statically linked with Go\'s runtime and standard',
    `library (${info.go}) and the ${modules.length} Go modules below, as this binary's own build info lists them`,
    '(go version -m). It is generated by scripts/cliproxy/notice.mjs when the binary is built.',
    '',
  ].join('\n');

  const main = section(
    `${pin.name} ${pin.tag}`,
    [`Source: ${pin.repository}, commit ${pin.commit}`, 'Changed by Tars: scripts/cliproxy/tars.patch', ...copyrightLines(own.licences)],
    [...own.licences, ...own.notices],
  );
  const go = section(`Go ${info.go.replace(/^go/, '')}: its runtime and standard library`, ['Source: https://go.dev/dl/', ...copyrightLines(goFiles)], goFiles);
  return [intro, main, go, ...modules].join('\n');
}

/**
 * Reads `bin`'s build info with `go version -m` and writes its notice as NOTICE beside it. Nothing is written when the
 * notice is refused. Returns the notice's path.
 */
export function writeNotice({ go, env, bin, gomodcache, goroot, src, pin }) {
  const [cmd, ...pre] = Array.isArray(go) ? go : [go];
  let buildInfo;
  try {
    buildInfo = execFileSync(cmd, [...pre, 'version', '-m', bin], { env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  } catch (err) {
    refuse(`go version -m could not read ${bin}: ${String(err.stderr ?? err.message).trim()}`);
  }
  const text = cliproxyNotice({ buildInfo, gomodcache, goroot, src, pin });
  const file = path.join(path.dirname(bin), NOTICE_NAME);
  fs.writeFileSync(file, text);
  return file;
}
