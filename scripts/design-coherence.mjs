#!/usr/bin/env node
// Design coherence: the design's three copies of its colour tokens must say the
// same thing, every name, every value, in both themes. Run by `npm run
// lint:design`, after design-lint.mjs.
//
// The three copies:
//   - DESIGN.md: its front matter (colors: dark and light) and its Colors table
//     (Token | Dark | Light | CSS variable(s) | ...), which names the CSS
//     variables each token is;
//   - src/app/globals.css: light on :root, dark on .dark (which overrides :root
//     on <html class="dark">), and @theme inline, which re-exports them;
//   - design/modern-a.pen: its b-* colour variables, a value per theme mode.
//
// What it compares, both ways:
//   1. DESIGN.md with itself: the front matter's tokens and the table's rows,
//      their names and their values in each theme;
//   2. DESIGN.md to globals.css: every CSS variable a row lists, read in each
//      theme as the browser would (.dark first in dark, then :root, then
//      @theme, var() chains followed to the colour they end on), equals the
//      row's value;
//   3. globals.css to DESIGN.md: every colour :root or .dark defines is listed
//      by a row, or is a link of a listed variable's var() chain;
//   4. DESIGN.md to the .pen: every row has its b-* variable, with the row's
//      value in each theme;
//   5. the .pen to DESIGN.md: every b-* colour variable is paired with a row.
// The same colour spelt two ways is the same: case, #RGB, `#000000` @ 70% (the
// table's way of writing an alpha), #000000B3 and rgba(0, 0, 0, 0.7).
//
// Colours only: the type scale, spacing and radii are not compared here.
//
// It prints every difference, one per line, not the first. Exit codes: 0 the
// copies agree, 1 they differ, 2 a copy could not be read: missing, unreadable,
// or not what it should be (the .pen not JSON or without variables, DESIGN.md
// without its colours or its table, a table value that is not a colour,
// globals.css without :root or .dark). Reading that as "nothing to compare"
// would pass a check that compared nothing.

import fs from 'node:fs';

const FILES = { design: 'DESIGN.md', css: 'src/app/globals.css', pen: 'design/modern-a.pen' };
const THEMES = ['dark', 'light'];

// DESIGN.md's token for each of the .pen's b-* variables. The two name them
// differently (b-line is border, b-ok is status-running), so the pairing is
// written here. It cannot go stale quietly: a row with no pairing, and a b-*
// colour paired with nothing, are both reported as differences.
const PAIRS = {
  bg: 'b-bg',
  surface: 'b-surface',
  'surface-raised': 'b-raised',
  'term-bg': 'b-term',
  border: 'b-line',
  'border-strong': 'b-line-strong',
  'text-primary': 'b-text',
  'text-secondary': 'b-text-2',
  'text-muted': 'b-text-3',
  'status-idle': 'b-text-3', // DESIGN.md binds idle to text-muted (`--color-status-idle` → `--text-muted`)
  accent: 'b-accent',
  'accent-tint': 'b-accent-tint',
  'accent-ink': 'b-accent-ink',
  'on-accent': 'b-on-accent',
  scrim: 'b-scrim',
  'status-running': 'b-ok',
  'status-waiting': 'b-wait',
  'status-error': 'b-err',
};

class Unreadable extends Error {}

const hex2 = (n) => Math.round(n).toString(16).toUpperCase().padStart(2, '0');

/** One spelling per colour: #RRGGBB, or #RRGGBBAA when it is not opaque. Null for anything that is not a colour. */
function canon(raw) {
  const s = String(raw).trim();
  let m = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (m) {
    let h = m[1].toUpperCase();
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    return `#${h.length === 8 && h.endsWith('FF') ? h.slice(0, 6) : h}`;
  }
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)(%?)\s*)?\)$/i)
    ?? s.match(/^rgba?\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+)(%?)\s*)?\)$/i);
  if (m) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    if ([r, g, b].some((n) => n > 255)) return null;
    const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    if (!(a >= 0 && a <= 1)) return null;
    return canon(`#${hex2(r)}${hex2(g)}${hex2(b)}${hex2(a * 255)}`);
  }
  return null;
}

/** A cell of the Colors table: `#RRGGBB`, or `#RRGGBB` @ 70%. */
function tableColour(cell) {
  const m = cell.match(/^`(#[0-9A-Fa-f]{3,8})`(?:\s*@\s*(\d+(?:\.\d+)?)%)?$/);
  if (!m) return null;
  const c = canon(m[1]);
  if (!c || m[2] === undefined) return c;
  if (c.length === 9) return null; // an alpha twice
  return canon(`${c}${hex2((Number(m[2]) / 100) * 255)}`);
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Unreadable(`${file}: cannot read it (${e.code ?? e.message})`);
  }
}

/** DESIGN.md: its front matter's colours and its Colors table's rows. */
function readDesign(text) {
  const f = FILES.design;
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') throw new Unreadable(`${f}: no front matter (its first line is not ---)`);
  const end = lines.indexOf('---', 1);
  if (end < 0) throw new Unreadable(`${f}: its front matter never closes`);

  const front = { dark: new Map(), light: new Map() };
  const start = lines.findIndex((l, i) => i > 0 && i < end && /^colors:\s*$/.test(l));
  if (start < 0) throw new Unreadable(`${f}: its front matter has no colors`);
  let theme = null;
  for (let i = start + 1; i < end && !/^\S/.test(lines[i]); i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    let m = l.match(/^ {2}([A-Za-z]+):\s*$/);
    if (m) {
      if (!THEMES.includes(m[1])) throw new Unreadable(`${f}:${i + 1}: the front matter's colors have a theme "${m[1]}", not dark or light`);
      theme = m[1];
      continue;
    }
    m = l.match(/^ {4}([A-Za-z0-9-]+):\s*"?([^"]*?)"?\s*$/);
    if (!m || !theme) throw new Unreadable(`${f}:${i + 1}: cannot read "${l.trim()}" in the front matter's colors`);
    const value = canon(m[2]);
    if (!value) throw new Unreadable(`${f}:${i + 1}: ${m[1]}'s ${theme} value "${m[2]}" is not a colour`);
    front[theme].set(m[1], { value, line: i + 1 });
  }
  if (!front.dark.size && !front.light.size) throw new Unreadable(`${f}: its front matter has no colors`);

  const h = lines.findIndex((l) => /^##\s+Colors\s*$/.test(l));
  if (h < 0) throw new Unreadable(`${f}: no "## Colors" section, where the token table lives`);
  let t = h + 1;
  while (t < lines.length && !lines[t].startsWith('|') && !/^##\s/.test(lines[t])) t++;
  if (!lines[t]?.startsWith('|')) throw new Unreadable(`${f}: its Colors section has no table`);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const head = cells(lines[t]).map((c) => c.toLowerCase());
  const col = { token: head.indexOf('token'), dark: head.indexOf('dark'), light: head.indexOf('light'), css: head.findIndex((c) => c.startsWith('css variable')) };
  if (Object.values(col).some((i) => i < 0)) throw new Unreadable(`${f}:${t + 1}: the Colors table needs the columns Token, Dark, Light and CSS variable(s)`);
  if (!/^\|?[\s:|-]+$/.test(lines[t + 1] ?? '')) throw new Unreadable(`${f}:${t + 2}: the Colors table has no separator row`);

  const rows = [];
  for (let i = t + 2; lines[i]?.startsWith('|'); i++) {
    const c = cells(lines[i]);
    const at = `${f}:${i + 1}`;
    if (c.length < head.length) throw new Unreadable(`${at}: the row has ${c.length} cells, the table ${head.length}`);
    const name = c[col.token].match(/^`([A-Za-z0-9-]+)`$/)?.[1];
    if (!name) throw new Unreadable(`${at}: cannot read the token "${c[col.token]}"`);
    const value = {};
    for (const th of THEMES) {
      value[th] = tableColour(c[col[th]]);
      if (!value[th]) throw new Unreadable(`${at}: ${name}'s ${th === 'dark' ? 'Dark' : 'Light'} value "${c[col[th]]}" is not a colour`);
    }
    rows.push({ name, line: i + 1, value, css: [...c[col.css].matchAll(/`(--[A-Za-z0-9-]+)`/g)].map((m) => m[1]) });
  }
  if (!rows.length) throw new Unreadable(`${f}:${t + 1}: the Colors table has no rows`);
  return { front, rows };
}

/** globals.css: the declarations of :root (light), .dark and @theme, each with its line. */
function readCss(text) {
  const f = FILES.css;
  // Comments out, their newlines kept, so a line number still points at the file.
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  const blocks = [];
  const open = [];
  let from = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      if (open.length) open[open.length - 1].parent = true;
      open.push({ selector: src.slice(from, i).trim(), start: i + 1, parent: false });
      from = i + 1;
    } else if (ch === '}') {
      const b = open.pop();
      if (!b) throw new Unreadable(`${f}:${lineAt(i)}: a } closes nothing`);
      if (!b.parent) blocks.push({ ...b, end: i });
      from = i + 1;
    } else if (ch === ';') {
      from = i + 1;
    }
  }
  if (open.length) throw new Unreadable(`${f}:${lineAt(open[0].start)}: a { never closes`);

  const decls = { light: new Map(), dark: new Map(), theme: new Map() };
  let found = { light: false, dark: false };
  for (const b of blocks) {
    const sel = b.selector.split(',').map((s) => s.trim());
    const into = sel.includes(':root') ? 'light' : sel.includes('.dark') ? 'dark' : /^@theme\b/.test(b.selector) ? 'theme' : null;
    if (!into) continue;
    if (into !== 'theme') found[into] = true;
    const body = src.slice(b.start, b.end);
    for (const m of body.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*([^;]*?)\s*(?:;|$)/g)) {
      decls[into].set(m[1], { value: m[2], line: lineAt(b.start + m.index) });
    }
  }
  if (!found.light) throw new Unreadable(`${f}: no :root block, where the light theme lives`);
  if (!found.dark) throw new Unreadable(`${f}: no .dark block, where the dark theme lives`);
  return decls;
}

/**
 * A variable's value in a theme, as <html class="dark"> or <html> computes it:
 * in dark, .dark's declaration wins over :root's; @theme's come last. var() is
 * followed, a fallback taken when the variable it names is not defined.
 */
function resolve(css, theme, name, chain = []) {
  if (chain.includes(name)) return { loop: [...chain, name] };
  const d = (theme === 'dark' && css.dark.get(name)) || css.light.get(name) || css.theme.get(name);
  if (!d) return { missing: true, chain: [...chain, name] };
  const from = theme === 'dark' && css.dark.has(name) ? '.dark' : css.light.has(name) ? ':root' : '@theme';
  const m = d.value.match(/^var\(\s*(--[A-Za-z0-9-]+)\s*(?:,\s*(.+))?\)$/);
  if (m) {
    const next = resolve(css, theme, m[1], [...chain, name]);
    if (next.missing && m[2] !== undefined) return { value: m[2].trim(), line: d.line, from, chain: [...chain, name] };
    return next;
  }
  return { value: d.value, line: d.line, from, chain: [...chain, name] };
}

/** The .pen's b-* colour variables, with their value in each theme. */
function readPen(text) {
  const f = FILES.pen;
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Unreadable(`${f}: not JSON (${e.message})`);
  }
  const vars = doc?.variables;
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) throw new Unreadable(`${f}: no variables, where the b-* colours live`);
  const pen = new Map();
  for (const [name, v] of Object.entries(vars)) {
    if (!name.startsWith('b-') || v?.type !== 'color') continue;
    const byTheme = {};
    const entries = Array.isArray(v.value) ? v.value : [{ value: v.value }];
    for (const e of entries.filter((x) => !x?.theme?.mode)) for (const th of THEMES) byTheme[th] = e?.value;
    for (const e of entries.filter((x) => x?.theme?.mode)) if (THEMES.includes(e.theme.mode)) byTheme[e.theme.mode] = e.value;
    pen.set(name, byTheme);
  }
  return pen;
}

function compare({ front, rows }, css, pen) {
  const out = [];
  const D = FILES.design;
  const C = FILES.css;
  const P = FILES.pen;

  // 1. DESIGN.md with itself.
  const byName = new Map();
  for (const r of rows) {
    if (byName.has(r.name)) out.push(`${r.name}: two rows in DESIGN.md's Colors table (${D}:${byName.get(r.name).line} and ${D}:${r.line})`);
    else byName.set(r.name, r);
  }
  const frontNames = new Set([...front.dark.keys(), ...front.light.keys()]);
  for (const name of frontNames) {
    for (const th of THEMES) {
      if (!front[th].has(name)) out.push(`${name}: in DESIGN.md's front matter without a ${th} colour (${D}:${front[THEMES.find((x) => x !== th)].get(name).line})`);
    }
    if (!byName.has(name)) {
      out.push(`${name}: in DESIGN.md's front matter (${D}:${(front.dark.get(name) ?? front.light.get(name)).line}), not in its Colors table`);
      continue;
    }
    const r = byName.get(name);
    for (const th of THEMES) {
      const fm = front[th].get(name);
      if (fm && fm.value !== r.value[th]) out.push(`${name} (${th}): DESIGN.md's front matter (${D}:${fm.line}) says ${fm.value}, its Colors table (${D}:${r.line}) ${r.value[th]}`);
    }
  }
  for (const r of byName.values()) {
    if (!frontNames.has(r.name)) out.push(`${r.name}: in DESIGN.md's Colors table (${D}:${r.line}), not in its front matter`);
  }

  // 2. DESIGN.md to globals.css.
  const covered = new Set();
  for (const r of byName.values()) {
    if (!r.css.length) out.push(`${r.name}: DESIGN.md's Colors table (${D}:${r.line}) lists no CSS variable for it`);
    for (const v of r.css) {
      covered.add(v);
      const got = Object.fromEntries(THEMES.map((th) => [th, resolve(css, th, v)]));
      if (THEMES.every((th) => got[th].missing && got[th].chain.length === 1)) {
        out.push(`${r.name}: DESIGN.md (${D}:${r.line}) lists ${v}, which is not defined in ${C}`);
        continue;
      }
      for (const th of THEMES) {
        const g = got[th];
        for (const link of g.chain ?? g.loop ?? []) covered.add(link);
        const via = (g.chain?.length ?? 0) > 1 ? ` (through ${g.chain.join(' → ')})` : '';
        if (g.loop) out.push(`${r.name} (${th}): ${v} never ends on a colour, its var() chain loops: ${g.loop.join(' → ')}`);
        else if (g.missing) out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which has no ${th} value in ${C}${via}`);
        else {
          const c = canon(g.value);
          const where = `${C}:${g.line}${th === 'dark' && g.from === ':root' ? ', from :root: .dark does not set it' : ''}`;
          if (!c) out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which ${where} sets to "${g.value}"${via}, not a colour`);
          else if (c !== r.value[th]) out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which ${where} sets to ${c}${via}, not ${r.value[th]}`);
        }
      }
    }
  }

  // 3. globals.css to DESIGN.md: a colour of :root or .dark that no row accounts for.
  for (const name of new Set([...css.light.keys(), ...css.dark.keys()])) {
    if (covered.has(name)) continue;
    const got = THEMES.map((th) => ({ th, g: resolve(css, th, name) }));
    const loop = got.find((x) => x.g.loop);
    if (loop) {
      out.push(`${name}: ${C} defines it, and its var() chain loops: ${loop.g.loop.join(' → ')}`);
      continue;
    }
    const colour = got.find((x) => !x.g.missing && canon(x.g.value));
    if (!colour) continue; // not a colour: a radius, a length
    const line = (css.light.get(name) ?? css.dark.get(name)).line;
    out.push(`${name}: ${C}:${line} defines a colour (${canon(colour.g.value)} in ${colour.th}) that no token in DESIGN.md's Colors table lists`);
  }

  // 4. DESIGN.md to the .pen.
  for (const r of byName.values()) {
    const pv = PAIRS[r.name];
    if (!pv) {
      out.push(`${r.name}: no b-* variable of ${P} is paired with it (PAIRS in scripts/design-coherence.mjs)`);
      continue;
    }
    if (!pen.has(pv)) {
      out.push(`${r.name}: its b-* variable, ${pv}, is not in ${P}`);
      continue;
    }
    for (const th of THEMES) {
      const raw = pen.get(pv)[th];
      if (raw === undefined) out.push(`${r.name} (${th}): ${pv} has no ${th} value in ${P}`);
      else if (!canon(raw)) out.push(`${r.name} (${th}): ${pv} is "${raw}" in ${P}, not a colour`);
      else if (canon(raw) !== r.value[th]) out.push(`${r.name} (${th}): ${P}'s ${pv} is ${canon(raw)}, DESIGN.md (${D}:${r.line}) says ${r.value[th]}`);
    }
  }

  // 5. The .pen to DESIGN.md.
  const paired = new Map();
  for (const [token, pv] of Object.entries(PAIRS)) paired.set(pv, [...(paired.get(pv) ?? []), token]);
  for (const pv of pen.keys()) {
    const tokens = paired.get(pv);
    if (!tokens) out.push(`${pv}: a variable of ${P} paired with no token (PAIRS in scripts/design-coherence.mjs)`);
    else if (!tokens.some((t) => byName.has(t))) out.push(`${pv}: paired with ${tokens.join(' and ')}, which DESIGN.md's Colors table has no row for`);
  }

  return { differences: out, counts: { tokens: byName.size, css: covered.size, pen: pen.size } };
}

function main() {
  const copies = {};
  const unreadable = [];
  for (const [key, parse] of [['design', readDesign], ['css', readCss], ['pen', readPen]]) {
    try {
      copies[key] = parse(read(FILES[key]));
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      unreadable.push(e.message);
    }
  }
  if (unreadable.length) {
    console.error('design coherence: cannot compare, a copy could not be read:');
    for (const m of unreadable) console.error(`  ! ${m}`);
    return 2;
  }
  const { differences, counts } = compare(copies.design, copies.css, copies.pen);
  const three = `${FILES.design}, ${FILES.css} and ${FILES.pen}`;
  if (!differences.length) {
    console.log(`design coherence: ${three} agree on ${counts.tokens} tokens in dark and light (${counts.css} CSS variables, ${counts.pen} b-* variables)`);
    return 0;
  }
  console.log(`design coherence: ${differences.length} difference${differences.length === 1 ? '' : 's'} between ${three}`);
  for (const d of differences) console.log(`  - ${d}`);
  return 1;
}

process.exitCode = main();
