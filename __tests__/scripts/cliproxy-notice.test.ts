import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error: an .mjs script of the repo, no types
import * as notice from '../../scripts/cliproxy/notice.mjs';
// @ts-expect-error: an .mjs script of the repo, no types
import * as build from '../../scripts/cliproxy/build.mjs';

/**
 * The proxy's third-party notice (scripts/cliproxy/notice.mjs, the Audit's follow-up on #754): cli-proxy-api is a Go
 * binary, statically linked, so what Tars ships with it is CLIProxyAPI, every Go module the build linked, and Go's own
 * runtime and standard library. The notice is generated from the built binary's `go version -m` and the build's own
 * module cache, never written by hand, and the build refuses when a module's licence cannot be found.
 *
 * How it fails, written before the code:
 *  1. A module linked into the binary is left out, or one that is not linked is put in: the list comes from go.mod
 *     (41 direct and 70 indirect at the pin) instead of the binary's build info, or a `dep` line is missed.
 *  2. A replaced module's licence is taken from the module it replaces, not from the replacement the build linked.
 *  3. A module path with capitals (github.com/BurntSushi/toml) is looked up as it is written, and its licence is not
 *     found, or is found in another folder: Go's module cache writes it `github.com/!burnt!sushi/toml`.
 *  4. A module whose licence cannot be found (no licence file, or not in the cache) is written into the notice anyway,
 *     or left out silently: the build must refuse, naming the module and its version.
 *  5. A licence is shortened, or its copyright lost: each module's licence files go in whole, and its copyright lines
 *     are listed, never a licence's template line ("Copyright [yyyy] [name of copyright owner]", MIT's "Copyright (c) <year>
 *     <copyright holders>"), or a line of prose that merely starts with the word ("copyright staring in 2011 when the
 *     project was ported over:", yaml.v3's, the Audit's N1).
 *  6. A module's NOTICE file is dropped (the Apache License 2.0 asks for it to be carried), or its PATENTS grant
 *     (golang.org/x/net and x/crypto carry Go's, the Audit's S1 on #775).
 *  7. Go's runtime and standard library (BSD-3-Clause), in every Go binary, are missing, or their licence is not the one
 *     of the Go the binary was built with (the build info's go version against GOROOT's VERSION).
 *  8. CLIProxyAPI itself (MIT) is missing, or the notice does not say Tars changed it (scripts/cliproxy/tars.patch).
 *  9. Two runs on the same binary write different notices (the modules' order, the files' order, a date), so a build
 *     cannot be compared with another.
 * 10. A binary `go version -m` cannot read, or whose build info names no module, gets a notice: an empty notice is no
 *     notice.
 * 11. The notice does not land beside each target's binary, in the folder extraResources copies to `cliproxy/`, or a
 *     target gets another target's list (the modules a build links differ by GOOS).
 * 12. A module replaced by a local folder (`=> ./dir`) is cited as if it were published: it has no source to point to.
 * 13. A licence's own text splits its section, or reads as a section's title: circl's LICENSE holds a rule of 72 "=",
 *     the separator the notice used (the Audit's N2). A section's title must be a line no carried text can hold, and
 *     one that does is refused.
 */

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cliproxy-notice-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = path.join(scratch, `${name}-${n++}`); fs.mkdirSync(d, { recursive: true }); return d; };

const PIN = { name: 'CLIProxyAPI', repository: 'https://github.com/router-for-me/CLIProxyAPI', tag: 'v8.1.11', commit: '52532d8f3d082d21360a192c6d76c8783847de97', version: '8.1.11-tars' };
const MAIN = 'github.com/router-for-me/CLIProxyAPI/v8';

const MIT = (who: string) => `MIT License\n\nCopyright (c) 2014 ${who}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software...\n\nTHE SOFTWARE IS PROVIDED "AS IS".\nEND OF ${who}'s LICENCE\n`;
const APACHE = `                                 Apache License\n                           Version 2.0, January 2004\n\n   APPENDIX: How to apply the Apache License to your work.\n\n      Copyright [yyyy] [name of copyright owner]\n\n   Licensed under the Apache License, Version 2.0\nEND OF APACHE\n`;
const GO_LICENSE = 'Copyright 2009 The Go Authors.\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted provided that the following conditions are met.\nEND OF GO\n';

type Dep = { path: string; version: string; replace?: { path: string; version?: string } };

/** What `go version -m` prints for a binary that links `deps`. */
function buildInfo(deps: Dep[], go = 'go1.26.10'): string {
  const lines = [`/out/cli-proxy-api: ${go}`, `\tpath\t${MAIN}/cmd/server`, `\tmod\t${MAIN}\t(devel)\t`];
  for (const d of deps) {
    lines.push(`\tdep\t${d.path}\t${d.version}\th1:${Buffer.from(d.path).toString('base64')}=`);
    if (d.replace) lines.push(d.replace.version ? `\t=>\t${d.replace.path}\t${d.replace.version}\th1:r=` : `\t=>\t${d.replace.path}\t`);
  }
  lines.push('\tbuild\t-buildmode=exe', '\tbuild\tCGO_ENABLED=0', '\tbuild\tGOOS=darwin', '');
  return lines.join('\n');
}

/** A module cache as Go writes it: each `path@version` in its escaped folder, holding `files`. */
function modcache(mods: Record<string, Record<string, string>>): string {
  const dir = fresh('gomodcache');
  for (const [at, files] of Object.entries(mods)) {
    const [p, v] = at.split('@');
    const esc = (s: string) => s.replace(/[A-Z]/g, c => `!${c.toLowerCase()}`);
    const d = path.join(dir, `${esc(p)}@${esc(v)}`);
    fs.mkdirSync(d, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(d, name), text);
  }
  return dir;
}

function goroot(version = 'go1.26.10'): string {
  const dir = fresh('goroot');
  fs.writeFileSync(path.join(dir, 'VERSION'), `${version}\ntime 2026-11-20T00:00:00Z\n`);
  fs.writeFileSync(path.join(dir, 'LICENSE'), GO_LICENSE);
  fs.writeFileSync(path.join(dir, 'PATENTS'), 'Additional IP Rights Grant (Patents)\nEND OF PATENTS\n');
  return dir;
}

function src(licence: string | null = MIT('Luis Pater')): string {
  const dir = fresh('src');
  if (licence !== null) fs.writeFileSync(path.join(dir, 'LICENSE'), licence);
  return dir;
}

const A: Dep = { path: 'github.com/gin-gonic/gin', version: 'v1.10.0' };
const B: Dep = { path: 'golang.org/x/net', version: 'v0.30.0' };
const CACHE = { 'github.com/gin-gonic/gin@v1.10.0': { LICENSE: MIT('Manuel Martinez-Almeida') }, 'golang.org/x/net@v0.30.0': { LICENSE: 'Copyright 2009 The Go Authors.\nBSD terms\nEND OF X/NET\n' } };

function make(deps: Dep[], over: { cache?: Record<string, Record<string, string>>; go?: string; goroot?: string; src?: string } = {}): string {
  return notice.cliproxyNotice({
    buildInfo: buildInfo(deps, over.go),
    gomodcache: modcache(over.cache ?? CACHE),
    goroot: over.goroot ?? goroot(),
    src: over.src ?? src(),
    pin: PIN,
  });
}

describe('1. the modules are the binary\'s, from its build info', () => {
  it('lists every dep of the build info with its version, and nothing that is only in the cache or go.mod', () => {
    const text = make([A, B], { cache: { ...CACHE, 'github.com/only/in-gomod@v1.0.0': { LICENSE: MIT('Nobody') } } });
    expect(text).toContain('github.com/gin-gonic/gin v1.10.0');
    expect(text).toContain('golang.org/x/net v0.30.0');
    expect(text).not.toContain('github.com/only/in-gomod');
    expect(text).toMatch(/\b2 Go modules\b/);
  });

  it('reads the dep lines as go version -m prints them', () => {
    expect(notice.parseBuildInfo(buildInfo([A, B]))).toEqual({
      go: 'go1.26.10',
      main: { path: MAIN, version: '(devel)' },
      deps: [
        { path: A.path, version: A.version },
        { path: B.path, version: B.version },
      ],
    });
  });
});

describe('2. a replaced module', () => {
  it('carries the licence of the replacement the build linked', () => {
    const fork: Dep = { ...B, replace: { path: 'github.com/fork/net', version: 'v0.1.0' } };
    const text = make([fork], { cache: { 'golang.org/x/net@v0.30.0': { LICENSE: 'THE ORIGINAL\n' }, 'github.com/fork/net@v0.1.0': { LICENSE: MIT('The Fork') } } });
    expect(text).toContain('golang.org/x/net v0.30.0, replaced by github.com/fork/net v0.1.0');
    expect(text).toContain("END OF The Fork's LICENCE");
    expect(text).not.toContain('THE ORIGINAL');
  });
});

describe('3. a module path with capitals', () => {
  it('is looked up as Go\'s cache writes it', () => {
    expect(notice.escapeModulePath('github.com/BurntSushi/toml')).toBe('github.com/!burnt!sushi/toml');
    const toml: Dep = { path: 'github.com/BurntSushi/toml', version: 'v1.4.0' };
    const text = make([toml], { cache: { 'github.com/BurntSushi/toml@v1.4.0': { COPYING: MIT('TOML Authors') } } });
    expect(text).toContain('github.com/BurntSushi/toml v1.4.0');
    expect(text).toContain("END OF TOML Authors's LICENCE");
  });
});

describe('4. a module whose licence cannot be found', () => {
  it('is refused, named with its version, when its folder holds no licence', () => {
    const bare: Dep = { path: 'example.com/no/licence', version: 'v1.0.0' };
    expect(() => make([A, bare], { cache: { ...CACHE, 'example.com/no/licence@v1.0.0': { 'README.md': 'hello\n' } } }))
      .toThrow(/no licence.*example\.com\/no\/licence v1\.0\.0/);
  });

  it('is refused when it is not in the module cache at all', () => {
    const missing: Dep = { path: 'example.com/not/downloaded', version: 'v2.0.0' };
    expect(() => make([A, missing])).toThrow(/example\.com\/not\/downloaded v2\.0\.0/);
  });
});

describe('5. the licences go in whole, with their copyright', () => {
  it('carries each licence file\'s whole text, LICENSE.md and COPYING included, and lists its copyright lines', () => {
    const md: Dep = { path: 'example.com/md', version: 'v1.0.0' };
    const text = make([A, md], { cache: { ...CACHE, 'example.com/md@v1.0.0': { 'LICENSE.md': MIT('Markdown Person') } } });
    expect(text).toContain(MIT('Manuel Martinez-Almeida'));
    expect(text).toContain(MIT('Markdown Person'));
    expect(text).toMatch(/Copyright: Copyright \(c\) 2014 Manuel Martinez-Almeida/);
    expect(text).toMatch(/Copyright: Copyright \(c\) 2014 Markdown Person/);
  });

  it('never lists a licence\'s template line as a copyright', () => {
    const apache: Dep = { path: 'example.com/apache', version: 'v1.0.0' };
    const text = make([apache], { cache: { 'example.com/apache@v1.0.0': { LICENSE: APACHE } } });
    expect(text).toContain('END OF APACHE');
    expect(text).not.toMatch(/Copyright: .*\[yyyy\]/);
    expect(text).toMatch(/Copyright: not stated in its licence or notice files/);
  });

  it('never lists the MIT template\'s line, though it carries a (c)', () => {
    const tpl: Dep = { path: 'example.com/mit-template', version: 'v1.0.0' };
    const text = make([tpl], { cache: { 'example.com/mit-template@v1.0.0': { LICENSE: 'MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission is hereby granted.\n' } } });
    expect(text).toContain('Copyright (c) <year> <copyright holders>');
    expect(text).not.toMatch(/Copyright: .*<year>/);
    expect(text).toMatch(/Copyright: not stated in its licence or notice files/);
  });

  // Found by the real run on the pin's binary (github.com/minio/minio-go/v7 v7.0.66, github.com/pion/rtp v1.10.4).
  it('lists a copyright written "(C) <year>" without the word, and never a licence clause lettered (c)', () => {
    const minio: Dep = { path: 'example.com/minio', version: 'v1.0.0' };
    const text = make([minio], { cache: { 'example.com/minio@v1.0.0': { LICENSE: `${APACHE}      (c) You must retain, in the Source form of any Derivative Works\n`, NOTICE: 'MinIO Cloud Storage, (C) 2014-2020 MinIO, Inc.\n' } } });
    expect(text).toMatch(/^Copyright: MinIO Cloud Storage, \(C\) 2014-2020 MinIO, Inc\.$/m);
    expect(text).not.toMatch(/Copyright: \(c\) You must retain/);
  });

  it('never lists a line of prose that merely starts with the word (yaml.v3\'s), and keeps the ones that state one', () => {
    const yaml: Dep = { path: 'example.com/yaml', version: 'v3.0.1' };
    const licence = 'This project is covered by two different licenses: MIT and Apache.\n\nThe following files were ported to Go from C files of libyaml, and thus\nare still covered by their original MIT license, with the additional\ncopyright staring in 2011 when the project was ported over:\n\nCopyright (c) 2006-2010 Kirill Simonov\nCopyright 2011-2019 Canonical Ltd\nExtensions of the original work are copyright (c) 2011 Miek Gieben\n';
    const text = make([yaml], { cache: { 'example.com/yaml@v3.0.1': { LICENSE: licence } } });
    expect(text).not.toMatch(/^Copyright: copyright staring/m);
    expect(text).toMatch(/^Copyright: Copyright \(c\) 2006-2010 Kirill Simonov$/m);
    expect(text).toMatch(/^Copyright: Copyright 2011-2019 Canonical Ltd$/m);
    expect(text).toMatch(/^Copyright: Extensions of the original work are copyright \(c\) 2011 Miek Gieben$/m);
  });

  it('lists the copyright a REUSE module states in .reuse/dep5 when its LICENSE is the template', () => {
    const reuse: Dep = { path: 'example.com/reuse', version: 'v1.0.0' };
    const cache = modcache({ 'example.com/reuse@v1.0.0': { LICENSE: 'MIT License\n\nCopyright (c) <year> <copyright holders>\n' } });
    const dir = path.join(cache, 'example.com/reuse@v1.0.0', '.reuse');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'dep5'), 'Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\n\nFiles: *\nCopyright: 2026 The Reuse community <https://example.com>\nLicense: MIT\n');
    const text = notice.cliproxyNotice({ buildInfo: buildInfo([reuse]), gomodcache: cache, goroot: goroot(), src: src(), pin: PIN });
    expect(text).toMatch(/^Copyright: 2026 The Reuse community <https:\/\/example\.com> \(\.reuse\/dep5\)$/m);
    expect(text).not.toMatch(/Copyright: not stated/);
  });
});

describe('6. a module\'s NOTICE file', () => {
  it('is carried beside its licence, and its copyright listed', () => {
    const apache: Dep = { path: 'example.com/apache', version: 'v1.0.0' };
    const text = make([apache], { cache: { 'example.com/apache@v1.0.0': { LICENSE: APACHE, NOTICE: 'Apache Thing\nCopyright 2020 The Thing Authors\nEND OF NOTICE\n' } } });
    expect(text).toContain('END OF NOTICE');
    expect(text).toMatch(/Copyright: Copyright 2020 The Thing Authors/);
  });

  it('carries a module\'s PATENTS grant beside its licence', () => {
    const xnet: Dep = { path: 'golang.org/x/net', version: 'v0.30.0' };
    const text = make([xnet], { cache: { 'golang.org/x/net@v0.30.0': { LICENSE: 'Copyright 2009 The Go Authors.\nBSD terms\n', PATENTS: 'Additional IP Rights Grant (Patents)\nEND OF X/NET PATENTS\n' } } });
    expect(text).toContain('END OF X/NET PATENTS');
    expect(text).toMatch(/^--- PATENTS$/m);
  });
});

describe('7. Go\'s runtime and standard library', () => {
  it('are named with the binary\'s Go version and carry GOROOT\'s licence and patent grant', () => {
    const text = make([A]);
    expect(notice.sectionTitles(text)[1]).toBe('Go 1.26.10: its runtime and standard library');
    expect(text).not.toContain('Go go1');
    expect(text).toContain('END OF GO');
    expect(text).toContain('END OF PATENTS');
  });

  it('are refused when GOROOT is another Go than the binary\'s', () => {
    expect(() => make([A], { goroot: goroot('go1.26.9') })).toThrow(/go1\.26\.10.*go1\.26\.9|go1\.26\.9.*go1\.26\.10/);
  });
});

describe('8. CLIProxyAPI itself', () => {
  it('comes first, with its licence, its tag and commit, and says Tars changed it', () => {
    const text = make([A]);
    expect(text).toContain("END OF Luis Pater's LICENCE");
    expect(text).toContain(PIN.tag);
    expect(text).toContain(PIN.commit);
    expect(text).toContain('scripts/cliproxy/tars.patch');
    expect(text.indexOf('Luis Pater')).toBeLessThan(text.indexOf('github.com/gin-gonic/gin'));
  });

  it('is refused when the source holds no licence', () => {
    expect(() => make([A], { src: src(null) })).toThrow(/CLIProxyAPI.*licence/);
  });
});

describe('9. reproducible', () => {
  it('writes the same notice whatever the order of the deps, and twice the same', () => {
    const one = make([A, B]);
    expect(make([B, A])).toBe(one);
    expect(make([A, B])).toBe(one);
  });
});

describe('10. no build info, no notice', () => {
  it('refuses a build info with no module', () => {
    expect(() => notice.parseBuildInfo('/out/cli-proxy-api: go1.26.10\n\tbuild\tCGO_ENABLED=0\n')).toThrow(/no module/);
    // Its main module named, and nothing linked: still no module to make a notice from (QA's case 10, #775).
    expect(() => notice.parseBuildInfo(`/out/cli-proxy-api: go1.26.10\n\tpath\t${MAIN}/cmd/server\n\tmod\t${MAIN}\t(devel)\t\n\tbuild\tCGO_ENABLED=0\n`)).toThrow(/no module/);
    expect(() => notice.parseBuildInfo('')).toThrow();
  });
});

describe('13. a section is the notice\'s own, whatever a licence holds', () => {
  const RULE72 = '='.repeat(72);
  const circl: Dep = { path: 'github.com/cloudflare/circl', version: 'v1.6.1' };
  const CIRCL = `Copyright (c) 2019 Cloudflare. All rights reserved.\n\nBSD terms\n\n${RULE72}\n\nCopyright (c) 2009 The Go Authors. All rights reserved.\nEND OF CIRCL\n`;

  it('reads back as one section per part, though a licence holds a rule of 72 "="', () => {
    const text = make([A, circl], { cache: { ...CACHE, 'github.com/cloudflare/circl@v1.6.1': { LICENSE: CIRCL } } });
    expect(text).toContain(`BSD terms\n\n${RULE72}\n\nCopyright (c) 2009 The Go Authors.`);
    expect(notice.sectionTitles(text)).toEqual([
      `CLIProxyAPI ${PIN.tag}`,
      'Go 1.26.10: its runtime and standard library',
      'github.com/cloudflare/circl v1.6.1',
      'github.com/gin-gonic/gin v1.10.0',
    ]);
  });

  it('refuses a carried text that holds a line of the section titles\' own form', () => {
    const forged: Dep = { path: 'example.com/forged', version: 'v1.0.0' };
    const title = notice.sectionTitleLine('example.com/other v9.9.9');
    expect(() => make([forged], { cache: { 'example.com/forged@v1.0.0': { LICENSE: `MIT\n${title}\n` } } })).toThrow(/example\.com\/forged v1\.0\.0.*section/);
  });
});

/** A fake `go` that acts out `version -m` from `<binary>.buildinfo`, as #744's build test does. */
function fakeGo(): string[] {
  const file = path.join(fresh('fakego'), 'fake-go.mjs');
  fs.writeFileSync(file, `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'version' && args[1] === '-m') {
  const info = args[2] + '.buildinfo';
  if (!fs.existsSync(info)) process.exit(1);
  process.stdout.write(fs.readFileSync(info, 'utf8'));
  process.exit(0);
}
process.exit(3);
`);
  return [process.execPath, file];
}

describe('10 and 11. beside each target\'s binary', () => {
  const targets = [
    { os: 'mac', arch: 'arm64', binary: 'cli-proxy-api', deps: [A] },
    { os: 'win', arch: 'x64', binary: 'cli-proxy-api.exe', deps: [A, { path: 'github.com/inconshreveable/mousetrap', version: 'v1.1.0' }] },
  ];

  it('writes each target\'s own list as NOTICE in the folder extraResources copies to cliproxy/', () => {
    const out = fresh('out');
    const cache = modcache({ ...CACHE, 'github.com/inconshreveable/mousetrap@v1.1.0': { LICENSE: APACHE } });
    const root = goroot();
    const source = src();
    for (const t of targets) {
      const bin = path.join(build.outputDir(out, t), t.binary);
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.writeFileSync(bin, 'binary');
      fs.writeFileSync(`${bin}.buildinfo`, buildInfo(t.deps));
      const written = notice.writeNotice({ go: fakeGo(), env: process.env, bin, gomodcache: cache, goroot: root, src: source, pin: PIN });
      expect(written).toBe(path.join(build.outputDir(out, t), 'NOTICE'));
    }
    const mac = fs.readFileSync(path.join(out, 'mac-arm64', 'NOTICE'), 'utf8');
    const win = fs.readFileSync(path.join(out, 'win-x64', 'NOTICE'), 'utf8');
    expect(mac).not.toContain('mousetrap');
    expect(win).toContain('github.com/inconshreveable/mousetrap v1.1.0');
  });

  it('is in what extraResources copies from that folder to cliproxy/, beside the binary', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as { build: { extraResources: Array<{ from: string; to: string; filter?: string[] }> } };
    const entry = pkg.build.extraResources.find(e => e.from.startsWith('build/cliproxy/'));
    expect(entry, 'an extraResources entry for the proxy').toBeDefined();
    for (const t of targets) {
      expect(entry!.from.replace('${os}', t.os).replace('${arch}', t.arch)).toBe(build.outputDir('build/cliproxy', t));
      expect(entry!.filter ?? ['**/*'], 'the packaged folder\'s filter').toContain(notice.NOTICE_NAME);
    }
  });

  it('refuses a binary go version -m cannot read, and writes nothing', () => {
    const dir = fresh('unreadable');
    const bin = path.join(dir, 'cli-proxy-api');
    fs.writeFileSync(bin, 'not a go binary');
    expect(() => notice.writeNotice({ go: fakeGo(), env: process.env, bin, gomodcache: modcache(CACHE), goroot: goroot(), src: src(), pin: PIN }))
      .toThrow(/go version -m/);
    expect(fs.existsSync(path.join(dir, 'NOTICE'))).toBe(false);
  });
});

describe('12. a module replaced by a local folder', () => {
  it('is refused: it has no published source to cite', () => {
    const local: Dep = { ...B, replace: { path: './third_party/net' } };
    expect(() => make([local])).toThrow(/local folder.*golang\.org\/x\/net/);
  });
});
