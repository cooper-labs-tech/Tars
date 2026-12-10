import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { MenuItemConstructorOptions } from 'electron';
import { devToolsAllowed, appMenuTemplate } from '../../../electron/core/devtools-policy';

/**
 * No Developer Tools in a shipped Tars (the Audit's sign-off of the design review's chapter 1, C5 on Q7): on main,
 * Electron's default menu opens them in the packaged app (⌥⌘I on macOS, Ctrl+Shift+I on Linux, View, Toggle Developer
 * Tools), and nothing turns them off, so a console with the whole `electronAPI` in reach is one shortcut away.
 *
 * How it can fail, written before the code:
 * D1. A packaged build allows them (webPreferences.devTools true or unset), so any code path can open them.
 * D2. A packaged build's menu, on macOS or Linux, still has Toggle Developer Tools, anywhere in it, or its shortcut.
 * D3. The packaged menu loses what people use: Quit, Hide and About on macOS; Undo, Cut, Copy, Paste and Select All
 *     (on macOS a text field takes its shortcuts from the menu, so without Edit nothing can be pasted); Reload, the
 *     zoom and full screen; Minimize and Close.
 * D4. A development or test build loses them: `npm run electron:dev` opens them, the E2E suite keeps the rule it had.
 * D5. Windows gets a menu: it has none (core/desktop-lifecycle.ts).
 * D6. The test switch widens: DOROTHY_E2E_PACKAGED may only turn them off, and only with DOROTHY_E2E.
 * D7. A window Tars creates does not take the rule: every `new BrowserWindow(`, `new WebContentsView(` and
 *     `new BrowserView(` under electron/ passes `devTools: devToolsAllowed()` in its webPreferences. (The Audit's M1 on
 *     #861: D7 looked for BrowserWindow alone, so #854's artifacts view, a WebContentsView, escaped it.)
 */

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flatten(i.submenu as MenuItemConstructorOptions[]) : [])]);
}
const roles = (items: MenuItemConstructorOptions[]) => flatten(items).map((i) => String(i.role ?? '').toLowerCase());
const accelerators = (items: MenuItemConstructorOptions[]) => flatten(items).map((i) => String(i.accelerator ?? '').toLowerCase());

describe('Developer Tools by build', () => {
  it('D1. a packaged build allows none', () => {
    expect(devToolsAllowed({ isPackaged: true, env: {} })).toBe(false);
  });
  it('D4. a development or test build keeps them', () => {
    expect(devToolsAllowed({ isPackaged: false, env: {} })).toBe(true);
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E: '1' } })).toBe(true);
  });
  it('D6. the test switch only turns them off, and only in a test build', () => {
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E: '1', DOROTHY_E2E_PACKAGED: '1' } })).toBe(false);
    expect(devToolsAllowed({ isPackaged: false, env: { DOROTHY_E2E_PACKAGED: '1' } })).toBe(true);
    expect(devToolsAllowed({ isPackaged: true, env: { DOROTHY_E2E: '1', DOROTHY_E2E_PACKAGED: '0' } })).toBe(false);
  });
});

describe('the menu', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    it(`D2. ${platform}, packaged: no Toggle Developer Tools and no shortcut for it`, () => {
      const t = appMenuTemplate(platform, false)!;
      expect(roles(t)).not.toContain('toggledevtools');
      expect(accelerators(t).filter((a) => /alt\+(cmd|command)\+i|ctrl\+shift\+i|cmdorctrl\+shift\+i|f12/.test(a))).toEqual([]);
      expect(JSON.stringify(t)).not.toMatch(/devtools/i);
    });
    it(`D3. ${platform}, packaged: what people use is kept`, () => {
      const r = roles(appMenuTemplate(platform, false)!);
      for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'reload', 'resetzoom', 'zoomin', 'zoomout', 'togglefullscreen', 'minimize']) {
        expect(r, role).toContain(role);
      }
      if (platform === 'darwin') for (const role of ['about', 'hide', 'quit', 'close']) expect(r, role).toContain(role);
      else expect(r).toContain('quit');
    });
    it(`D4. ${platform}, development: no menu of Tars's own, Electron's default stays`, () => {
      expect(appMenuTemplate(platform, true)).toBeNull();
    });
  }
  it('D5. Windows gets no menu', () => {
    expect(appMenuTemplate('win32', false)).toBeNull();
    expect(appMenuTemplate('win32', true)).toBeNull();
  });
});

describe('D7. every window takes the rule', () => {
  it('each new BrowserWindow, WebContentsView and BrowserView under electron/ sets devTools from devToolsAllowed()', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'dist' || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.resolve('electron'));
    const windows: Array<{ file: string; ok: boolean }> = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/new (BrowserWindow|WebContentsView|BrowserView)\(/g)) {
        const at = m.index ?? 0;
        // The options object of this call: up to its closing `});`.
        const body = src.slice(at, src.indexOf('});', at) + 3);
        windows.push({ file: `${path.relative(process.cwd(), file)} (${m[1]})`, ok: /webPreferences:\s*\{[^}]*devTools:\s*devToolsAllowed\(\)/s.test(body) });
      }
    }
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows.filter((w) => !w.ok)).toEqual([]);
  });
});
