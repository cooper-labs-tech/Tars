import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeUnreadable } from '../setup/file-access';

/**
 * scripts/design-coherence.mjs, the second half of `npm run lint:design`: the
 * design's three copies of its colour tokens must say the same thing. They are
 * DESIGN.md (its front matter, and its Colors table, which names each token's
 * `.pen` variable and CSS variables), src/app/globals.css (light on :root,
 * dark on .dark) and design/modern-a.pen (its b-* variables).
 *
 * DESIGN.md is read in #777's format. The values are written once, in the
 * front matter, where one token may name another (`status-idle:
 * "{text-muted}"`). The table pairs each token with its `.pen` variable and
 * its CSS variables, and may repeat the values in Dark and Light columns so it
 * reads on its own: when it does, they are compared too.
 *
 * Run on throwaway trees, never on the repository's own files, so the drift
 * the repository has today cannot decide whether the check works.
 *
 * Every way the check can be wrong, written before the script:
 *
 * DESIGN.md with itself
 *   1. a token in the front matter and not in the Colors table passes;
 *   2. a row of the table that the front matter lacks passes;
 *   3. the table repeats a value that differs from the front matter's, and it
 *      passes;
 *  21. a reference (`{text-muted}`) is not resolved, or is resolved in the
 *      other theme, so the token is read as "not a colour" or as the wrong one;
 *  22. a reference to a token the theme lacks, or a chain of references that
 *      loops, is read as a colour (or hangs) instead of an unreadable copy;
 *  23. a table without Dark and Light (each value once) is refused, or passes
 *      without its values being compared to anything.
 * DESIGN.md to globals.css
 *   4. a row names a CSS variable globals.css never defines, and it passes;
 *   5. a variable differs in light (:root) and it passes;
 *   6. it differs in dark (.dark) only, and it passes, because only light was read;
 *   7. .dark does not override it, so dark wears :root's value, and it passes
 *      because "not in .dark" was read as "nothing to compare";
 *   8. a var() chain is not followed (status-idle is var(--text-muted) through
 *      @theme), so a chain ending on the wrong colour passes, or a right one fails;
 *   9. a var() chain that loops hangs the check.
 * globals.css to DESIGN.md
 *  10. globals.css defines a colour no token lists, and it passes;
 *  11. a variable that is not a colour (a radius, a number, a duration, a font)
 *      is reported as a missing token;
 *  24. a colour the check cannot spell as hex (white, transparent, hsl(),
 *      oklch(), color-mix()) is read as "not a colour": unlisted, it is never
 *      asked for a row; listed, it is never compared.
 *  26. (the Audit's S2 on #780) @theme is not read, so a colour written
 *      there (`--color-brand-probe: #FF0000`, which makes bg-brand-probe)
 *      passes; or it is read too strictly: a re-export whose var() chain
 *      reaches a listed variable (`--color-status-running: var(--accent)`)
 *      is reported, or a font stack naming the variable next/font sets at run
 *      time (`var(--font-sans-loaded), -apple-system, sans-serif`) is read
 *      as a colour.
 * DESIGN.md to the .pen (the pairing is the table's `.pen` column)
 *  12. a row's `.pen` variable is missing from the .pen, and it passes;
 *  13. a row that names no `.pen` variable passes;
 *  14. a b-* value differs in one theme, and it passes;
 *  15. a b-* variable without a value for a theme passes;
 *  25. the pairing is not the table's: a token whose row pairs it with a new
 *      variable is refused because a list kept elsewhere does not know it, or a
 *      row that changes its variable is still compared with the old one.
 *  27. (the Audit's N4 on #780) the pairing is guessed from the token's name
 *      when a b-<token> exists: status-idle is compared with b-status-idle
 *      while its row names b-text-3, as the real copies pair border with
 *      b-line, status-running with b-ok and status-idle with b-text-3.
 * The .pen to DESIGN.md
 *  16. a b-* variable no row names passes.
 * Spelling
 *  18. the same colour spelt another way is reported: case, `#000000` @ 70%
 *      against #000000B3, rgba() against hex.
 * Reading
 *  19. a copy that is missing, unreadable or not what it should be (the .pen not
 *      JSON or without variables, DESIGN.md without its colours, its table or
 *      the table's `.pen` column, a value that is neither a colour nor a
 *      reference, globals.css without :root or .dark) is read as "nothing to
 *      compare" and passes;
 *  20. only the first difference is printed, so fixing one hides the next.
 *
 * Exit codes: 0 the copies agree, 1 they differ (each difference on a line),
 * 2 a copy could not be read (the file and the reason).
 */

const SCRIPT = path.join(__dirname, '../../scripts/design-coherence.mjs');
const made: string[] = [];
const unlocks: Array<() => void> = [];

afterAll(() => {
  for (const unlock of unlocks) unlock();
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

type Token = {
  name: string;
  dark: string; // the colour, for the table's columns and the other copies
  light: string;
  fmDark?: string; // what the front matter writes, when it is not the colour (a reference)
  fmLight?: string;
  tableDark?: string;
  tableLight?: string;
  pen: string; // the `.pen` cell's variable, '' for none
  css: string;
};

/** A small but real set: an alias (status-idle, which shares b-text-3), an alpha in each spelling. */
const TOKENS: Token[] = [
  { name: 'bg', dark: '#0E0E0D', light: '#FBFAF7', pen: 'b-bg', css: '`--background`, `--bg-primary`' },
  { name: 'accent', dark: '#FF9E42', light: '#C76A0E', pen: 'b-accent', css: '`--primary`, `--accent`, `--ring`' },
  { name: 'text-muted', dark: '#8A857D', light: '#6B665E', pen: 'b-text-3', css: '`--text-muted`' },
  { name: 'status-idle', dark: '#8A857D', light: '#6B665E', pen: 'b-text-3', css: '`--color-status-idle` → `--text-muted`' },
  { name: 'scrim', dark: '#000000B3', light: '#17161466', tableDark: '`#000000` @ 70%', tableLight: '`#171614` @ 40%', pen: 'b-scrim', css: '`--scrim`' },
];

const withRefs = (tokens = TOKENS): Token[] => tokens.map((t) => (t.name === 'status-idle' ? { ...t, fmDark: '{text-muted}', fmLight: '{text-muted}' } : t));

/** DESIGN.md in #777's format; `values: false` is its each-value-once table, with no Dark and no Light. */
function designMd(tokens = TOKENS, { values = true } = {}): string {
  const fm = (theme: 'dark' | 'light') => tokens.map((t) => `    ${t.name}: "${(theme === 'dark' ? t.fmDark : t.fmLight) ?? t[theme]}"`).join('\n');
  const penCell = (t: Token) => (t.pen ? `\`${t.pen}\`` : '');
  const rows = tokens.map((t) => (values
    ? `| \`${t.name}\` | ${t.tableDark ?? `\`${t.dark}\``} | ${t.tableLight ?? `\`${t.light}\``} | ${penCell(t)} | ${t.css} | \`bg-x\` | What it is for |`
    : `| \`${t.name}\` | ${penCell(t)} | ${t.css} | \`bg-x\` | What it is for |`));
  return [
    '---',
    'name: Tars',
    'default-theme: dark',
    'colors:',
    '  dark:',
    fm('dark'),
    '  light:',
    fm('light'),
    'typography:',
    '  families:',
    '    ui: Geist',
    '---',
    '',
    '## Overview',
    '',
    'Square corners everywhere.',
    '',
    '## Colors',
    '',
    'The tokens live in `src/app/globals.css`.',
    '',
    values ? '| Token | Dark | Light | `.pen` | CSS variable(s) | Tailwind | Used for |' : '| Token | `.pen` | CSS variable(s) | Tailwind | Used for |',
    values ? '|---|---|---|---|---|---|---|' : '|---|---|---|---|---|',
    ...rows,
    '',
    'The accent does not change in dark.',
    '',
    '### Contrast, measured',
    '',
    '| Colour | `#0E0E0D` | `#161615` |',
    '|---|---|---|',
    '| `#ABCDEF` | 9.1 | 8.2 |',
    '',
    '## Typography',
    '',
  ].join('\n');
}

const GLOBALS_CSS = `@import "tailwindcss";

@layer base {
  * { border-color: var(--border); }
}

/* the light theme */
:root,
.light {
  --background: #fbfaf7;            /* lower case: the same colour */
  --bg-primary: #FBFAF7;
  --primary: #C76A0E;
  --accent: #C76A0E;
  --ring: #C76A0E;
  --text-muted: #6B665E;
  --status-idle: var(--text-muted);
  --scrim: rgba(23, 22, 20, 0.4);   /* #17161466 */
  --radius-note: 0px;               /* not a colour */
  --leading-note: 1.45;
  --ease-note: 200ms;
  --font-note: "Geist", ui-sans-serif, sans-serif;
  --outline-note: none;
}

.dark {
  --background: #0E0E0D;
  --bg-primary: #0E0E0D;
  --primary: #FF9E42;
  --accent: #FF9E42;
  --ring: #ff9e42;
  --text-muted: #8A857D;
  --status-idle: var(--text-muted);
  --scrim: #000000B3;
}

@theme inline {
  --radius: 0px;
  --color-background: var(--background);
  --color-status-idle: var(--status-idle);
  --color-status-running: var(--accent);   /* a re-export: no row lists it, its chain reaches one */
  --font-sans: var(--font-sans-loaded), -apple-system, 'Segoe UI', sans-serif;   /* next/font sets the first at run time */
  --text-13: 13px;
}

@layer base {
  html.dark { color-scheme: dark; }
}
`;

type PenVar = { type: string; value: string | Array<{ value: string; theme: { mode: string } }> };

const penVar = (dark: string, light: string): PenVar => ({ type: 'color', value: [{ value: dark, theme: { mode: 'dark' } }, { value: light, theme: { mode: 'light' } }] });

function penVars(): Record<string, PenVar> {
  return {
    'b-bg': penVar('#0E0E0D', '#FBFAF7'),
    'b-accent': penVar('#FF9E42', '#C76A0E'),
    'b-text-3': penVar('#8A857D', '#6B665E'),
    'b-scrim': penVar('#000000B3', '#17161466'),
    'a-old': penVar('#123456', '#654321'), // not b-*: another direction's, never read
  };
}

function pen(vars: Record<string, PenVar> = penVars()): string {
  return JSON.stringify({ version: '2.19', children: [], themes: { mode: ['dark', 'light'] }, variables: vars }, null, 2);
}

type Trio = { design?: string; css?: string; pen?: string };

function tree({ design = designMd(), css = GLOBALS_CSS, pen: penText = pen() }: Trio = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tars-design-coherence-'));
  made.push(root);
  fs.mkdirSync(path.join(root, 'src', 'app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'design'), { recursive: true });
  fs.writeFileSync(path.join(root, 'DESIGN.md'), design);
  fs.writeFileSync(path.join(root, 'src', 'app', 'globals.css'), css);
  fs.writeFileSync(path.join(root, 'design', 'modern-a.pen'), penText);
  return root;
}

function check(root: string) {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8', timeout: 20_000 });
  return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` };
}

/** The difference lines the check printed, one per difference. */
function lines(out: string): string[] {
  return out.split('\n').filter((l) => l.startsWith('  - '));
}

/** Replaces exactly one occurrence, so a fixture edit that misses fails loudly instead of testing nothing. */
function once(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  expect(at, `fixture text not found: ${from}`).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(from, at + from.length), `fixture text found twice: ${from}`).toBe(-1);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/** A glow token, in every copy: a name no list of the script could know. */
const GLOW: Token = { name: 'glow', dark: '#ABCDEF', light: '#FEDCBA', pen: 'b-glow', css: '`--glow`' };
const GLOW_CSS = once(once(GLOBALS_CSS, '  --radius-note: 0px;', '  --radius-note: 0px;\n  --glow: #FEDCBA;'), '  --scrim: #000000B3;', '  --scrim: #000000B3;\n  --glow: #ABCDEF;');

describe('design coherence: copies that agree', () => {
  it('passes, and says what it compared', () => {
    const r = check(tree());
    expect(r.out).toMatch(/5 tokens/);
    expect(r.code, r.out).toBe(0);
  });

  it('passes on the each-value-once table, with no Dark and no Light (23)', () => {
    const r = check(tree({ design: designMd(TOKENS, { values: false }) }));
    expect(r.out).toMatch(/5 tokens/);
    expect(r.code, r.out).toBe(0);
  });

  it('resolves a reference in the front matter, within its theme (21)', () => {
    // status-idle is "{text-muted}" in both themes: #8A857D in dark, #6B665E in light, which
    // globals.css and the .pen say. Resolved in the other theme, dark would read #6B665E.
    for (const values of [true, false]) {
      const r = check(tree({ design: designMd(withRefs(), { values }) }));
      expect(r.code, `values: ${values}\n${r.out}`).toBe(0);
    }
  });

  it('reads the same colour spelt another way as the same (18)', () => {
    // The clean tree already spells them apart: #fbfaf7, rgba(23, 22, 20, 0.4) for #17161466,
    // `#000000` @ 70% for #000000B3. Here the .pen says the scrim in lower case too.
    const vars = penVars();
    vars['b-scrim'] = penVar('#000000b3', '#17161466');
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(0);
  });

  it('takes the pairing from the table: a token no list knows passes when its copies agree (25)', () => {
    const vars = { ...penVars(), 'b-glow': penVar('#ABCDEF', '#FEDCBA') };
    const r = check(tree({ design: designMd([...TOKENS, GLOW]), css: GLOW_CSS, pen: pen(vars) }));
    expect(r.out).toMatch(/6 tokens/);
    expect(r.code, r.out).toBe(0);
  });
});

describe('design coherence: DESIGN.md with itself', () => {
  it('fails on a token the front matter has and the table does not (1)', () => {
    const design = once(once(designMd(), '    bg: "#0E0E0D"\n', '    bg: "#0E0E0D"\n    knob: "#141210"\n'), '    bg: "#FBFAF7"\n', '    bg: "#FBFAF7"\n    knob: "#171614"\n');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/knob.*front matter.*not in its Colors table/);
  });

  it('fails on a row of the table the front matter lacks (2)', () => {
    const design = once(once(designMd(), '    bg: "#0E0E0D"\n', ''), '    bg: "#FBFAF7"\n', '');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/bg.*Colors table.*not in its front matter/);
  });

  it('fails when the table repeats a value that differs from the front matter, in one theme (3)', () => {
    const design = once(designMd(), '    accent: "#C76A0E"', '    accent: "#C76A0F"');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent \(light\).*front matter.*#C76A0F.*Colors table.*#C76A0E/);
    expect(all).not.toMatch(/accent \(dark\)/);
  });

  it('compares the front matter, not the table, with the other copies when the table has no values (23)', () => {
    // The front matter is the one copy of the value: changed there, globals.css and the .pen disagree with it.
    const design = once(designMd(TOKENS, { values: false }), '    accent: "#C76A0E"', '    accent: "#C76A0F"');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent \(light\).*--primary.*#C76A0E.*not #C76A0F/);
    expect(all).toMatch(/accent \(light\).*b-accent.*#C76A0E.*#C76A0F/);
  });
});

describe('design coherence: DESIGN.md to globals.css', () => {
  it('fails on a listed variable globals.css never defines (4)', () => {
    const design = once(designMd(), '`--primary`, `--accent`, `--ring`', '`--primary`, `--accent`, `--ring`, `--nowhere`');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/accent.*--nowhere.*not defined/);
  });

  it('fails on a value that differs in light (5)', () => {
    const css = once(GLOBALS_CSS, '  --ring: #C76A0E;', '  --ring: #C76A0F;');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent \(light\).*--ring.*#C76A0F.*#C76A0E/);
    expect(all).not.toMatch(/\(dark\)/);
  });

  it('fails on a value that differs in dark only (6)', () => {
    const css = once(GLOBALS_CSS, '  --ring: #ff9e42;', '  --ring: #FF9E43;');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent \(dark\).*--ring.*#FF9E43.*#FF9E42/);
    expect(all).not.toMatch(/\(light\)/);
  });

  it('fails when .dark does not override a variable, so dark wears the light value (7)', () => {
    const css = once(GLOBALS_CSS, '  --ring: #ff9e42;\n', '');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/accent \(dark\).*--ring.*#C76A0E.*#FF9E42/);
  });

  it('follows var() chains, through @theme, to the colour they end on (8)', () => {
    // status-idle is --color-status-idle → --status-idle → --text-muted: right in the clean tree (it passes),
    // wrong here, where the dark chain ends on the background.
    const css = once(GLOBALS_CSS, '  --status-idle: var(--text-muted);\n  --scrim: #000000B3;', '  --status-idle: var(--background);\n  --scrim: #000000B3;');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/status-idle \(dark\).*--color-status-idle.*#0E0E0D.*#8A857D/);
  });

  it('reports a var() chain that loops, and ends (9)', () => {
    const css = once(GLOBALS_CSS, '  --status-idle: var(--text-muted);\n  --scrim: rgba', '  --status-idle: var(--color-status-idle);\n  --scrim: rgba');
    const r = check(tree({ css }));
    expect(r.signal, 'the check hung').toBeNull();
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/status-idle \(light\).*loops/);
  });

  it.each([
    ['hsl(28 87% 42%)'],
    ['oklch(0.62 0.15 55)'],
    ['color-mix(in srgb, #C76A0E 50%, white)'],
    ['orange'],
  ])('reports a listed variable written as %s, which it cannot compare (24)', (spelt) => {
    const css = once(GLOBALS_CSS, '  --ring: #C76A0E;', `  --ring: ${spelt};`);
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/accent \(light\).*--ring/);
    expect(all.join('\n')).toContain(spelt);
    expect(all).toHaveLength(1);
  });
});

describe('design coherence: globals.css to DESIGN.md', () => {
  it('fails on a colour no token lists (10), and leaves what is not a colour alone (11)', () => {
    const css = once(GLOBALS_CSS, '  --radius-note: 0px;', '  --radius-note: 0px;\n  --chart-2: #5E5E5E;');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/--chart-2.*globals\.css.*no token.*DESIGN\.md/);
    expect(all.join('\n')).not.toMatch(/-note/);
    expect(all).toHaveLength(1);
  });

  it.each([
    ['white'],
    ['transparent'],
    ['hsl(0 0% 37%)'],
    ['oklch(0.7 0.1 200)'],
    ['color-mix(in srgb, var(--accent) 12%, transparent)'],
    ['currentColor'],
  ])('fails on an unlisted colour written as %s (24)', (spelt) => {
    const css = once(GLOBALS_CSS, '  --radius-note: 0px;', `  --radius-note: 0px;\n  --chart-2: ${spelt};`);
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/--chart-2.*globals\.css.*no token.*DESIGN\.md/);
    expect(all).toHaveLength(1);
  });
});

describe('design coherence: @theme to DESIGN.md (26)', () => {
  it.each([
    ['#FF0000', '#FF0000'],
    ['oklch(0.63 0.26 29)', '"oklch(0.63 0.26 29)"'],
  ])('fails on a colour @theme writes as %s, which no listed variable holds', (spelt, shown) => {
    const css = once(GLOBALS_CSS, '  --radius: 0px;', `  --radius: 0px;\n  --color-brand-probe: ${spelt};`);
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/--color-brand-probe: src\/app\/globals\.css:\d+ defines a colour in @theme.*reaches no variable.*DESIGN\.md/);
    expect(all.join('\n')).toContain(shown);
    expect(all).toHaveLength(1);
  });

  it('fails on a @theme chain that ends on a colour of its own, passing no listed variable', () => {
    const css = once(GLOBALS_CSS, '  --radius: 0px;', '  --radius: 0px;\n  --color-brand-probe: var(--brand-raw);\n  --brand-raw: rgba(255, 0, 0, 0.5);');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/--color-brand-probe: .*@theme.*#FF000080/);
    expect(all).toMatch(/--brand-raw: .*@theme.*#FF000080/);
    expect(lines(r.out)).toHaveLength(2);
  });

  it('reports the @theme colour once, whichever theme it is read in', () => {
    // @theme is the same in both themes: one line, not one per theme.
    const css = once(GLOBALS_CSS, '  --radius: 0px;', '  --radius: 0px;\n  --color-brand-probe: #FF0000;');
    expect(lines(check(tree({ css })).out).filter((l) => l.includes('--color-brand-probe'))).toHaveLength(1);
  });
});

describe('design coherence: DESIGN.md to the .pen', () => {
  it("fails when a row's .pen variable is not in the .pen (12)", () => {
    const vars = penVars();
    delete vars['b-accent'];
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/accent.*b-accent.*not in design\/modern-a\.pen/);
  });

  it('fails on a row that names no .pen variable (13)', () => {
    const vars = { ...penVars(), 'b-glow': penVar('#ABCDEF', '#FEDCBA') };
    const r = check(tree({ design: designMd([...TOKENS, { ...GLOW, pen: '' }]), css: GLOW_CSS, pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/glow.*names no.*variable.*design\/modern-a\.pen/);
    expect(all).toMatch(/b-glow.*no row/);
  });

  it('follows the row when it changes its .pen variable (25)', () => {
    const design = once(designMd(), '| `b-accent` |', '| `b-glow` |');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent.*b-glow.*not in design\/modern-a\.pen/);
    expect(all).toMatch(/b-accent.*no row/);
  });

  it('compares a row with the variable it names, even when a b-<token> exists (27)', () => {
    // status-idle names b-text-3, which agrees; b-status-idle exists with other values. Paired
    // by its name, status-idle would be compared with it and differ in both themes.
    const vars = { ...penVars(), 'b-status-idle': penVar('#123456', '#654321') };
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/b-status-idle.*no row/);
    expect(all.join('\n')).not.toMatch(/status-idle \((dark|light)\)/);
    expect(all).toHaveLength(1);
  });

  it('fails on a b-* value that differs in one theme (14)', () => {
    const vars = penVars();
    vars['b-bg'] = penVar('#0E0E0D', '#FBFAF8');
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/bg \(light\).*b-bg.*#FBFAF8.*#FBFAF7/);
    expect(all).not.toMatch(/\(dark\)/);
  });

  it('fails on a b-* variable without a value for a theme (15)', () => {
    const vars = penVars();
    vars['b-bg'] = { type: 'color', value: [{ value: '#0E0E0D', theme: { mode: 'dark' } }] };
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/bg \(light\).*b-bg.*no light value/);
  });
});

describe('design coherence: the .pen to DESIGN.md', () => {
  it.each([['b-ok'], ['b-glow']])('fails on a b-* variable no row names: %s (16)', (name) => {
    const vars = { ...penVars(), [name]: penVar('#4CC38A', '#187734') };
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(new RegExp(`${name}.*no row`));
  });
});

describe('design coherence: every difference, not the first (20)', () => {
  it('lists each one and counts them', () => {
    const css = once(once(GLOBALS_CSS, '  --ring: #C76A0E;', '  --ring: #C76A0F;'), '  --radius-note: 0px;', '  --radius-note: 0px;\n  --chart-2: #5E5E5E;');
    const vars = penVars();
    delete vars['b-accent'];
    const r = check(tree({ css, pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out)).toHaveLength(3);
    expect(r.out).toMatch(/3 differences/);
  });
});

describe('design coherence: a copy it cannot read fails (19)', () => {
  const FILES = ['DESIGN.md', 'src/app/globals.css', 'design/modern-a.pen'];

  it.each(FILES)('missing: %s', (file) => {
    const root = tree();
    fs.rmSync(path.join(root, file));
    const r = check(root);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(file);
  });

  it.each(FILES)('unreadable: %s', (file) => {
    const root = tree();
    unlocks.push(makeUnreadable(path.join(root, file)));
    // The witness: a lock that does not lock would let this case pass for the wrong reason.
    expect(() => fs.readFileSync(path.join(root, file))).toThrow();
    const r = check(root);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(file);
  });

  const loop = withRefs().map((t) => (t.name === 'text-muted' ? { ...t, fmDark: '{status-idle}' } : t));
  const BROKEN: Array<[string, Trio, RegExp]> = [
    ['the .pen is not JSON', { pen: '{ "version": "2.19", ' }, /design\/modern-a\.pen/],
    ['the .pen has no variables', { pen: JSON.stringify({ version: '2.19', children: [] }) }, /design\/modern-a\.pen.*variables/],
    ['DESIGN.md has no front matter colours', { design: designMd().replace(/^colors:[\s\S]*?(?=^typography:)/m, '') }, /DESIGN\.md.*front matter/],
    ['DESIGN.md has no Colors table', { design: designMd().replace('## Colors', '## Colours, later') }, /DESIGN\.md.*Colors/],
    ['the table has no .pen column', { design: designMd().replace('| Token | Dark | Light | `.pen` |', '| Token | Dark | Light | Frame |') }, /DESIGN\.md:\d+.*\.pen/],
    ['the table has Dark and no Light', { design: designMd().replace('| Token | Dark | Light |', '| Token | Dark | Lite |') }, /DESIGN\.md:\d+.*Dark.*Light/],
    ['a value in the table is not a colour', { design: designMd().replace('| `bg` | `#0E0E0D` |', '| `bg` | TBD |') }, /DESIGN\.md:\d+.*TBD/],
    ['a front matter value is neither a colour nor a reference', { design: designMd().replace('    bg: "#0E0E0D"', '    bg: "TBD"') }, /DESIGN\.md:\d+.*TBD/],
    ['a reference names no token of its theme (22)', { design: designMd(withRefs()).replace('status-idle: "{text-muted}"', 'status-idle: "{text-mutd}"') }, /DESIGN\.md:\d+.*status-idle.*\{text-mutd\}/],
    ['a chain of references loops (22)', { design: designMd(loop) }, /DESIGN\.md.*loops/],
    ['globals.css has no :root block', { css: GLOBALS_CSS.replace(':root,\n.light {', '.light {') }, /globals\.css.*:root/],
    ['globals.css has no .dark block', { css: GLOBALS_CSS.replace('.dark {', '.night {') }, /globals\.css.*\.dark/],
  ];

  it.each(BROKEN)('%s', (_name, trio, says) => {
    const r = check(tree(trio));
    expect(r.signal, 'the check hung').toBeNull();
    expect(r.code, r.out).toBe(2);
    expect(r.out).toMatch(says);
  });
});
