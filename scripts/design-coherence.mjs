#!/usr/bin/env node
// Design coherence: the design's three copies of its colour tokens must say the
// same thing, every name, every value, in both themes. Run by `npm run
// lint:design`, after design-lint.mjs.
//
// The three copies:
//   - DESIGN.md: its front matter (colors: dark and light), where each value is
//     written, as a colour or as a reference to another token of the same theme
//     ("{text-muted}"); and its Colors table, which pairs each token with its
//     `.pen` variable and the CSS variables it is (Token | `.pen` | CSS
//     variable(s) | ...), and may repeat the values in Dark and Light columns;
//   - src/app/globals.css: light on :root, dark on .dark (which overrides :root
//     on <html class="dark">), and @theme inline, which re-exports them;
//   - design/modern-a.pen: its b-* colour variables, a value per theme mode.
//
// What it compares, both ways:
//   1. DESIGN.md with itself: the front matter's tokens and the table's rows by
//      name, and, when the table repeats them, their values in each theme;
//   2. DESIGN.md to globals.css: every CSS variable a row lists, read in each
//      theme as the browser would (.dark first in dark, then :root, then
//      @theme, var() chains followed to the colour they end on), equals the
//      front matter's value;
//   3. globals.css to DESIGN.md: every colour :root or .dark defines is listed
//      by a row, or is a link of a listed variable's var() chain; and every
//      colour @theme defines (bg-*, text-* and border-* read it) reaches a
//      listed variable, or a link of one, through its own var() chain;
//   4. DESIGN.md to the .pen: every row names its variable in the `.pen`
//      column, and the .pen has it, with the front matter's value in each theme;
//   5. the .pen to DESIGN.md: every b-* colour variable is named by a row.
// The same colour spelt two ways is the same: case, #RGB, `#000000` @ 70% (the
// table's way of writing an alpha), #000000B3 and rgba(0, 0, 0, 0.7). A colour
// written another way (a name, transparent, hsl(), oklch(), color-mix()) is
// still a colour: listed, it is reported as a spelling this check cannot
// compare; unlisted, as a colour no token lists. Only what is plainly not a
// colour is left alone: a length, a number, a duration, a font, a keyword.
//
// Colours only: the type scale, spacing and radii are DESIGN.md's alone.
//
// It prints every difference, one per line, not the first. Exit codes: 0 the
// copies agree, 1 they differ, 2 a copy could not be read: missing, unreadable,
// or not what it should be (the .pen not JSON or without variables; DESIGN.md
// without its colours, its table or the table's `.pen` column, a front matter
// value that is neither a colour nor a reference, a reference to a token its
// theme lacks or one that loops, a table value that is not a colour;
// globals.css without :root or .dark). Reading that as "nothing to compare"
// would pass a check that compared nothing.

import fs from 'node:fs';

const FILES = { design: 'DESIGN.md', css: 'src/app/globals.css', pen: 'design/modern-a.pen' };
const THEMES = ['dark', 'light'];

class Unreadable extends Error {}

const hex2 = (n) => Math.round(n).toString(16).toUpperCase().padStart(2, '0');

/** One spelling per colour: #RRGGBB, or #RRGGBBAA when it is not opaque. Null for anything this check cannot spell as hex. */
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

// CSS's named colours, its system colours, and the two colour keywords.
const COLOUR_WORDS = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue
  blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue
  darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid
  darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink
  deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold
  goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush
  lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey
  lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime
  limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
  mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
  navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise
  palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow
  springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
  accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext
  graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext
  transparent currentcolor`.split(/\s+/).filter(Boolean));
const COLOUR_IN = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const NOT_COLOUR_FN = /^(?:calc|min|max|clamp|cubic-bezier|steps|url)\(/i;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|lh|pt|ms|s|deg|rad|turn|fr|x)?$/i;
const IDENT = /^-?[a-z][a-z0-9-]*$/i;

/**
 * A value as this check reads it: 'hex' when it can spell it as hex and so
 * compare it, 'colour' when it is a colour written another way, 'not' when it
 * is plainly not a colour (a length, a number, a duration, a font, a keyword).
 * Anything it cannot place is a colour: a quiet green is the worse mistake.
 * A var() inside a longer value decides nothing (a font stack naming the font
 * next/font sets at run time): the variable it names is read where it is
 * defined, on its own.
 */
function kindOf(value) {
  const v = String(value).trim();
  if (canon(v)) return 'hex';
  if (COLOUR_IN.test(v)) return 'colour';
  if (NOT_COLOUR_FN.test(v)) return 'not';
  const parts = v.replace(/"[^"]*"|'[^']*'|var\(\s*--[A-Za-z0-9-]+\s*\)/g, ' ').split(/[\s,/]+/).filter(Boolean);
  return parts.every((p) => NUMBER.test(p) || (IDENT.test(p) && !COLOUR_WORDS.has(p.toLowerCase()))) ? 'not' : 'colour';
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

/** DESIGN.md: its front matter's colours, references resolved, and its Colors table's rows. */
function readDesign(text) {
  const f = FILES.design;
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') throw new Unreadable(`${f}: no front matter (its first line is not ---)`);
  const end = lines.indexOf('---', 1);
  if (end < 0) throw new Unreadable(`${f}: its front matter never closes`);

  const written = { dark: new Map(), light: new Map() };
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
    written[theme].set(m[1], { raw: m[2], line: i + 1 });
  }
  if (!written.dark.size && !written.light.size) throw new Unreadable(`${f}: its front matter has no colors`);

  // Each token's colour, a reference followed to the colour it ends on, within its theme.
  const front = { dark: new Map(), light: new Map() };
  for (const th of THEMES) {
    const valueOf = (name, chain) => {
      const { raw, line } = written[th].get(name);
      const ref = raw.match(/^\{([A-Za-z0-9-]+)\}$/);
      if (!ref) {
        const value = canon(raw);
        if (!value) throw new Unreadable(`${f}:${line}: ${name}'s ${th} value "${raw}" is neither a colour nor a reference to a token`);
        return value;
      }
      if (chain.includes(ref[1])) throw new Unreadable(`${f}:${line}: ${chain[0]}'s ${th} value loops: ${[...chain, ref[1]].map((n) => `{${n}}`).join(' → ')}`);
      if (!written[th].has(ref[1])) throw new Unreadable(`${f}:${line}: ${name}'s ${th} value {${ref[1]}} names no token of the front matter's ${th} colors`);
      return valueOf(ref[1], [...chain, ref[1]]);
    };
    for (const [name, { line }] of written[th]) front[th].set(name, { value: valueOf(name, [name]), line });
  }

  const h = lines.findIndex((l) => /^##\s+Colors\s*$/.test(l));
  if (h < 0) throw new Unreadable(`${f}: no "## Colors" section, where the token table lives`);
  let t = h + 1;
  while (t < lines.length && !lines[t].startsWith('|') && !/^##\s/.test(lines[t])) t++;
  if (!lines[t]?.startsWith('|')) throw new Unreadable(`${f}: its Colors section has no table`);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const head = cells(lines[t]).map((c) => c.replace(/`/g, '').toLowerCase());
  const col = { token: head.indexOf('token'), pen: head.indexOf('.pen'), css: head.findIndex((c) => c.startsWith('css variable')), dark: head.indexOf('dark'), light: head.indexOf('light') };
  if (col.token < 0 || col.pen < 0 || col.css < 0) throw new Unreadable(`${f}:${t + 1}: the Colors table needs the columns Token, \`.pen\` and CSS variable(s)`);
  const values = col.dark >= 0 || col.light >= 0;
  if (values && (col.dark < 0 || col.light < 0)) throw new Unreadable(`${f}:${t + 1}: the Colors table has a Dark column without a Light one, or a Light without a Dark`);
  if (!/^\|?[\s:|-]+$/.test(lines[t + 1] ?? '')) throw new Unreadable(`${f}:${t + 2}: the Colors table has no separator row`);

  const rows = [];
  for (let i = t + 2; lines[i]?.startsWith('|'); i++) {
    const c = cells(lines[i]);
    const at = `${f}:${i + 1}`;
    if (c.length < head.length) throw new Unreadable(`${at}: the row has ${c.length} cells, the table ${head.length}`);
    const name = c[col.token].match(/^`([A-Za-z0-9-]+)`$/)?.[1];
    if (!name) throw new Unreadable(`${at}: cannot read the token "${c[col.token]}"`);
    let pen = null;
    if (c[col.pen]) {
      pen = c[col.pen].match(/^`([A-Za-z0-9_-]+)`$/)?.[1];
      if (!pen) throw new Unreadable(`${at}: cannot read ${name}'s \`.pen\` variable "${c[col.pen]}"`);
    }
    let value = null;
    if (values) {
      value = {};
      for (const th of THEMES) {
        value[th] = tableColour(c[col[th]]);
        if (!value[th]) throw new Unreadable(`${at}: ${name}'s ${th === 'dark' ? 'Dark' : 'Light'} value "${c[col[th]]}" is not a colour`);
      }
    }
    rows.push({ name, line: i + 1, pen, value, css: [...c[col.css].matchAll(/`(--[A-Za-z0-9-]+)`/g)].map((m) => m[1]) });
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
  const found = { light: false, dark: false };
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

/** The .pen's colour variables, with their value in each theme. */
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
    if (v?.type !== 'color') continue;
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
    if (!r.value) continue; // the table writes no values: the front matter's are the only ones
    for (const th of THEMES) {
      const fm = front[th].get(name);
      if (fm && fm.value !== r.value[th]) out.push(`${name} (${th}): DESIGN.md's front matter (${D}:${fm.line}) says ${fm.value}, its Colors table (${D}:${r.line}) ${r.value[th]}`);
    }
  }
  for (const r of byName.values()) {
    if (!frontNames.has(r.name)) out.push(`${r.name}: in DESIGN.md's Colors table (${D}:${r.line}), not in its front matter`);
  }
  // The value the other copies must hold: the front matter's, else the table's when the front matter lacks the token.
  const expected = (r, th) => front[th].get(r.name)?.value ?? r.value?.[th] ?? null;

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
        const want = expected(r, th);
        for (const link of g.chain ?? g.loop ?? []) covered.add(link);
        const via = (g.chain?.length ?? 0) > 1 ? ` (through ${g.chain.join(' → ')})` : '';
        if (g.loop) out.push(`${r.name} (${th}): ${v} never ends on a colour, its var() chain loops: ${g.loop.join(' → ')}`);
        else if (g.missing) out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which has no ${th} value in ${C}${via}`);
        else if (want) {
          const kind = kindOf(g.value);
          const where = `${C}:${g.line}${th === 'dark' && g.from === ':root' ? ', from :root: .dark does not set it' : ''}`;
          if (kind === 'colour') out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which ${where} writes as "${g.value}"${via}, a colour this check cannot compare: write it as hex or rgb()`);
          else if (kind === 'not') out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which ${where} sets to "${g.value}"${via}, not a colour`);
          else if (canon(g.value) !== want) out.push(`${r.name} (${th}): DESIGN.md (${D}:${r.line}) lists ${v}, which ${where} sets to ${canon(g.value)}${via}, not ${want}`);
        }
      }
    }
  }

  // 3. globals.css to DESIGN.md: a colour of :root or .dark that no row accounts for, and one of
  //    @theme (which Tailwind's bg-*, text-* and border-* read) whose var() chain reaches none.
  for (const name of new Set([...css.light.keys(), ...css.dark.keys(), ...css.theme.keys()])) {
    if (covered.has(name)) continue;
    const got = THEMES.map((th) => ({ th, g: resolve(css, th, name) }));
    const loop = got.find((x) => x.g.loop);
    if (loop) {
      out.push(`${name}: ${C} defines it, and its var() chain loops: ${loop.g.loop.join(' → ')}`);
      continue;
    }
    const themeOnly = !css.light.has(name) && !css.dark.has(name);
    // A re-export (--color-accent: var(--accent)) is the listed variable's colour, accounted for.
    const reaches = (g) => g.chain.slice(1).some((link) => covered.has(link));
    const colour = got.find((x) => !x.g.missing && kindOf(x.g.value) !== 'not' && !(themeOnly && reaches(x.g)));
    if (!colour) continue; // plainly not a colour: a radius, a length, a font
    const line = (css.light.get(name) ?? css.dark.get(name) ?? css.theme.get(name)).line;
    const shown = canon(colour.g.value) ?? `"${colour.g.value}"`;
    out.push(themeOnly
      ? `${name}: ${C}:${line} defines a colour in @theme (${shown} in ${colour.th}) that reaches no variable DESIGN.md's Colors table lists`
      : `${name}: ${C}:${line} defines a colour (${shown} in ${colour.th}) that no token in DESIGN.md's Colors table lists`);
  }

  // 4. DESIGN.md to the .pen, through the table's `.pen` column.
  for (const r of byName.values()) {
    if (!r.pen) {
      out.push(`${r.name}: its row in DESIGN.md's Colors table (${D}:${r.line}) names no variable of ${P}`);
      continue;
    }
    if (!pen.has(r.pen)) {
      out.push(`${r.name}: its \`.pen\` variable, ${r.pen}, is not in ${P} (${D}:${r.line})`);
      continue;
    }
    for (const th of THEMES) {
      const raw = pen.get(r.pen)[th];
      const want = expected(r, th);
      if (raw === undefined) out.push(`${r.name} (${th}): ${r.pen} has no ${th} value in ${P}`);
      else if (!canon(raw)) out.push(`${r.name} (${th}): ${r.pen} is "${raw}" in ${P}, not a colour this check can compare`);
      else if (want && canon(raw) !== want) out.push(`${r.name} (${th}): ${P}'s ${r.pen} is ${canon(raw)}, DESIGN.md (${D}:${r.line}) says ${want}`);
    }
  }

  // 5. The .pen to DESIGN.md.
  const named = new Set([...byName.values()].map((r) => r.pen).filter(Boolean));
  for (const pv of pen.keys()) {
    if (pv.startsWith('b-') && !named.has(pv)) out.push(`${pv}: a variable of ${P} that no row of DESIGN.md's Colors table names`);
  }

  return { differences: out, counts: { tokens: byName.size, css: covered.size, pen: named.size } };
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
    console.log(`design coherence: ${three} agree on ${counts.tokens} tokens in dark and light (${counts.css} CSS variables, ${counts.pen} .pen variables)`);
    return 0;
  }
  console.log(`design coherence: ${differences.length} difference${differences.length === 1 ? '' : 's'} between ${three}`);
  for (const d of differences) console.log(`  - ${d}`);
  return 1;
}

process.exitCode = main();
