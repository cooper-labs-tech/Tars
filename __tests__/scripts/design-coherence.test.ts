import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeUnreadable } from '../setup/file-access';

/**
 * scripts/design-coherence.mjs, the second half of `npm run lint:design`: the
 * design's three copies of its colour tokens must say the same thing. They are
 * DESIGN.md (its front matter and its Colors table), src/app/globals.css
 * (light on :root, dark on .dark) and design/modern-a.pen (its b-* variables).
 *
 * Run on throwaway trees, never on the repository's own files, so the drift
 * the repository has today cannot decide whether the check works.
 *
 * Every way the check can be wrong, written before the script:
 *
 * DESIGN.md with itself
 *   1. a token in the front matter and not in the Colors table passes;
 *   2. a row of the table that the front matter lacks passes;
 *   3. the front matter and the table give a token two values in one theme,
 *      and it passes.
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
 *  11. a variable that is not a colour (a radius) is reported as a missing token.
 * DESIGN.md to the .pen
 *  12. a token's paired b-* variable is missing from the .pen, and it passes;
 *  13. a token no b-* variable is paired with passes (the pairing is a list in
 *      the script, because the names differ: b-line is border);
 *  14. a b-* value differs in one theme, and it passes;
 *  15. a b-* variable without a value for a theme passes.
 * The .pen to DESIGN.md
 *  16. a b-* variable whose token the table lacks passes;
 *  17. a b-* variable the pairing does not know passes.
 * Spelling
 *  18. the same colour spelt another way is reported: case, `#000000` @ 70%
 *      against #000000B3, rgba() against hex.
 * Reading
 *  19. a copy that is missing, unreadable or not what it should be (the .pen not
 *      JSON or without variables, DESIGN.md without its colours or its table, a
 *      value that is not a colour, globals.css without :root or .dark) is read
 *      as "nothing to compare" and passes;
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

type Token = { name: string; dark: string; light: string; tableDark?: string; tableLight?: string; css: string };

/** A small but real set: an alias (status-idle), an alpha in each spelling, and the names the .pen pairs. */
const TOKENS: Token[] = [
  { name: 'bg', dark: '#0E0E0D', light: '#FBFAF7', css: '`--background`, `--bg-primary`' },
  { name: 'accent', dark: '#FF9E42', light: '#C76A0E', css: '`--primary`, `--accent`, `--ring`' },
  { name: 'text-muted', dark: '#8A857D', light: '#6B665E', css: '`--text-muted`' },
  { name: 'status-idle', dark: '#8A857D', light: '#6B665E', css: '`--color-status-idle` → `--text-muted`' },
  { name: 'scrim', dark: '#000000B3', light: '#17161466', tableDark: '`#000000` @ 70%', tableLight: '`#171614` @ 40%', css: '`--scrim`' },
];

function designMd(tokens = TOKENS): string {
  const fm = (theme: 'dark' | 'light') => tokens.map((t) => `    ${t.name}: "${t[theme]}"`).join('\n');
  const rows = tokens.map((t) => `| \`${t.name}\` | ${t.tableDark ?? `\`${t.dark}\``} | ${t.tableLight ?? `\`${t.light}\``} | ${t.css} | What it is for |`);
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
    '| Token | Dark | Light | CSS variable(s) | Used for |',
    '|---|---|---|---|---|',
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
}

@layer base {
  html.dark { color-scheme: dark; }
}
`;

type PenVar = { type: string; value: string | Array<{ value: string; theme: { mode: string } }> };

function penVars(): Record<string, PenVar> {
  const v = (dark: string, light: string): PenVar => ({ type: 'color', value: [{ value: dark, theme: { mode: 'dark' } }, { value: light, theme: { mode: 'light' } }] });
  return {
    'b-bg': v('#0E0E0D', '#FBFAF7'),
    'b-accent': v('#FF9E42', '#C76A0E'),
    'b-text-3': v('#8A857D', '#6B665E'),
    'b-scrim': v('#000000B3', '#17161466'),
    'a-old': v('#123456', '#654321'), // not b-*: another direction's, never read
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

describe('design coherence: copies that agree', () => {
  it('passes, and says what it compared', () => {
    const r = check(tree());
    expect(r.out).toMatch(/5 tokens/);
    expect(r.code, r.out).toBe(0);
  });

  it('reads the same colour spelt another way as the same (18)', () => {
    // The clean tree already spells them apart: #fbfaf7, rgba(23, 22, 20, 0.4) for #17161466,
    // `#000000` @ 70% for #000000B3. Here the .pen says the scrim in rgb terms too.
    const vars = penVars();
    vars['b-scrim'] = { type: 'color', value: [{ value: '#000000b3', theme: { mode: 'dark' } }, { value: '#17161466', theme: { mode: 'light' } }] };
    const r = check(tree({ pen: pen(vars) }));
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

  it('fails when the front matter and the table disagree in one theme (3)', () => {
    const design = once(designMd(), '    accent: "#C76A0E"', '    accent: "#C76A0F"');
    const r = check(tree({ design }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out).join('\n');
    expect(all).toMatch(/accent \(light\).*#C76A0F.*#C76A0E/);
    expect(all).not.toMatch(/accent \(dark\)/);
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
});

describe('design coherence: globals.css to DESIGN.md', () => {
  it('fails on a colour no token lists (10), and leaves what is not a colour alone (11)', () => {
    const css = once(GLOBALS_CSS, '  --radius-note: 0px;', '  --radius-note: 0px;\n  --chart-2: #5E5E5E;');
    const r = check(tree({ css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/--chart-2.*globals\.css.*no token.*DESIGN\.md/);
    expect(all.join('\n')).not.toMatch(/radius/);
    expect(all).toHaveLength(1);
  });
});

describe('design coherence: DESIGN.md to the .pen', () => {
  it("fails when a token's b-* variable is not in the .pen (12)", () => {
    const vars = penVars();
    delete vars['b-accent'];
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/accent.*b-accent.*not in design\/modern-a\.pen/);
  });

  it('fails on a token no b-* variable is paired with (13)', () => {
    const glow: Token = { name: 'glow', dark: '#ABCDEF', light: '#FEDCBA', css: '`--glow`' };
    const css = once(once(GLOBALS_CSS, '  --radius-note: 0px;', '  --radius-note: 0px;\n  --glow: #FEDCBA;'), '  --scrim: #000000B3;', '  --scrim: #000000B3;\n  --glow: #ABCDEF;');
    const r = check(tree({ design: designMd([...TOKENS, glow]), css }));
    expect(r.code, r.out).toBe(1);
    const all = lines(r.out);
    expect(all.join('\n')).toMatch(/glow.*no b-\* variable.*paired/);
    expect(all).toHaveLength(1);
  });

  it('fails on a b-* value that differs in one theme (14)', () => {
    const vars = penVars();
    vars['b-bg'] = { type: 'color', value: [{ value: '#0E0E0D', theme: { mode: 'dark' } }, { value: '#FBFAF8', theme: { mode: 'light' } }] };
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
  it('fails on a b-* variable whose token the table lacks (16)', () => {
    const vars = penVars();
    vars['b-ok'] = { type: 'color', value: [{ value: '#4CC38A', theme: { mode: 'dark' } }, { value: '#187734', theme: { mode: 'light' } }] };
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/b-ok.*status-running.*no row/);
  });

  it('fails on a b-* variable the pairing does not know (17)', () => {
    const vars = penVars();
    vars['b-glow'] = { type: 'color', value: '#ABCDEF' };
    const r = check(tree({ pen: pen(vars) }));
    expect(r.code, r.out).toBe(1);
    expect(lines(r.out).join('\n')).toMatch(/b-glow.*paired with no token/);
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

  const BROKEN: Array<[string, Trio, RegExp]> = [
    ['the .pen is not JSON', { pen: '{ "version": "2.19", ' }, /design\/modern-a\.pen/],
    ['the .pen has no variables', { pen: JSON.stringify({ version: '2.19', children: [] }) }, /design\/modern-a\.pen.*variables/],
    ['DESIGN.md has no front matter colours', { design: designMd().replace(/^colors:[\s\S]*?(?=^typography:)/m, '') }, /DESIGN\.md.*front matter/],
    ['DESIGN.md has no Colors table', { design: designMd().replace('## Colors', '## Colours, later') }, /DESIGN\.md.*Colors/],
    ['a value in the table is not a colour', { design: designMd().replace('| `bg` | `#0E0E0D` |', '| `bg` | TBD |') }, /DESIGN\.md:\d+.*TBD/],
    ['globals.css has no :root block', { css: GLOBALS_CSS.replace(':root,\n.light {', '.light {') }, /globals\.css.*:root/],
    ['globals.css has no .dark block', { css: GLOBALS_CSS.replace('.dark {', '.night {') }, /globals\.css.*\.dark/],
  ];

  it.each(BROKEN)('%s', (_name, trio, says) => {
    const r = check(tree(trio));
    expect(r.code, r.out).toBe(2);
    expect(r.out).toMatch(says);
  });
});
