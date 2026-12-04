import { describe, it, expect } from 'vitest';
import { addProject, PROJECTS_CHANGED } from '../../src/lib/add-project';
import { settingsButtonAria, slashGoesToSearch } from '../../src/lib/new-shell';

/**
 * Three things the sidebar decides (direction B, #759), written before the code
 * after the Audit of #759 (S1, N3, N4). Frames `B · Home, a folder refused` and
 * the `B · …` sidebars, design/modern-a.pen.
 *
 * Add a project (src/lib/add-project.ts). How it can fail:
 * 1. Tars refuses the folder (not found, a folder of credentials or of Tars's
 *    own: fs:add-custom-project answers { success: false, error }) and the
 *    sidebar goes on as if it were added: to Projects, where it is not listed
 *    and nothing says why;
 * 2. the refusal is said, but not in Tars's own words, which are written for a
 *    person, or not as a sentence;
 * 3. a dialog closed without a folder reads as a refusal, or as an addition;
 * 4. outside the desktop app the folder dialog throws, and the rejection goes
 *    unhandled; or the add itself throws, or has no answer at all;
 * 5. the folder is added with its trailing slash, a second entry for one folder;
 * 6. a Projects page already open never hears that its list changed, so the
 *    folder is missing until the page is opened again; or it hears it for a
 *    folder that was refused, or for a closed dialog.
 *
 * The Settings icon (N3). How it can fail:
 * 7. it says aria-expanded at the /settings address, where no card is open;
 * 8. it does not say aria-expanded while the card is open;
 * 9. at /settings with no card, it does not say it is the page on screen;
 * 10. it loses its box (the tint) in either case.
 *
 * "/" to the search (N4). How it can fail:
 * 11. with a card open (More's pages and Settings, over a full-screen scrim),
 *     "/" moves the focus to the search behind it;
 * 12. it takes a "/" typed in a field, an editable element or a terminal;
 * 13. it takes "/" with a modifier (a shortcut of something else), or another key.
 */

const folder = (path: string | null) => async () => path;
const answer = (a: { success: boolean; error?: string } | undefined) => async () => a;

/** The events a Projects page would hear. */
function listener() {
  const target = new EventTarget();
  let heard = 0;
  target.addEventListener(PROJECTS_CHANGED, () => { heard++; });
  return { target, heard: () => heard };
}

describe('addProject', () => {
  it('1, 2, 6. a refusal is said in Tars\'s words, as a sentence, and changes no list', async () => {
    const l = listener();
    expect(await addProject(folder('/Users/x/.ssh'), answer({ success: false, error: 'A folder of credentials or of Tars\'s own cannot be a project' }), l.target))
      .toEqual({ kind: 'refused', reason: 'A folder of credentials or of Tars\'s own cannot be a project.' });
    expect(await addProject(folder('/gone'), answer({ success: false, error: 'Folder not found' }), l.target))
      .toEqual({ kind: 'refused', reason: 'Folder not found.' });
    expect(await addProject(folder('/gone'), answer({ success: false, error: 'Already a sentence.' }), l.target))
      .toEqual({ kind: 'refused', reason: 'Already a sentence.' });
    expect(l.heard()).toBe(0);
  });

  it('2. a refusal with no words of its own still says something', async () => {
    const out = await addProject(folder('/x'), answer({ success: false }), new EventTarget());
    expect(out.kind).toBe('refused');
    expect(out.kind === 'refused' && out.reason.length > 0).toBe(true);
  });

  it('3, 6. a closed dialog is neither a refusal nor an addition', async () => {
    const l = listener();
    let asked = false;
    expect(await addProject(folder(null), async () => { asked = true; return { success: true }; }, l.target)).toEqual({ kind: 'cancelled' });
    expect(asked).toBe(false);
    expect(l.heard()).toBe(0);
  });

  it('4. outside the desktop app, a throwing dialog or add, or no answer, is a refusal, never a rejection', async () => {
    const thrown = async () => { throw new Error('Electron API not available'); };
    for (const [pick, add] of [
      [thrown, answer({ success: true })],
      [folder('/a'), thrown],
      [folder('/a'), answer(undefined)],
      [folder('/a'), undefined],
    ] as const) {
      const out = await addProject(pick, add, new EventTarget());
      expect(out.kind).toBe('refused');
    }
  });

  it('5, 6. an added folder loses its trailing slash, and an open Projects page hears it once', async () => {
    const l = listener();
    const sent: string[] = [];
    const out = await addProject(folder('/Users/x/atlas-api//'), async p => { sent.push(p); return { success: true }; }, l.target);
    expect(out).toEqual({ kind: 'added', path: '/Users/x/atlas-api' });
    expect(sent).toEqual(['/Users/x/atlas-api']);
    expect(l.heard()).toBe(1);
  });
});

describe('settingsButtonAria', () => {
  it('7, 9, 10. at /settings with no card: the page on screen, not an open dialog, in its box', () => {
    expect(settingsButtonAria('settings', null)).toEqual({ expanded: false, current: 'page', lit: true });
  });

  it('8, 10. with the Settings card open: expanded, in its box, wherever the page is', () => {
    expect(settingsButtonAria('home', 'settings')).toEqual({ expanded: true, current: undefined, lit: true });
    expect(settingsButtonAria('settings', 'settings')).toEqual({ expanded: true, current: undefined, lit: true });
  });

  it('7, 10. elsewhere, or under another card: neither', () => {
    expect(settingsButtonAria('home', null)).toEqual({ expanded: false, current: undefined, lit: false });
    expect(settingsButtonAria('settings', 'usage')).toEqual({ expanded: false, current: undefined, lit: false });
  });
});

describe('slashGoesToSearch', () => {
  const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });
  const page = { tagName: 'BODY', isContentEditable: false, inTerminal: false };

  it('takes "/" on the page, with no card open', () => {
    expect(slashGoesToSearch(key('/'), page, false)).toBe(true);
  });

  it('11. never with a card open', () => {
    expect(slashGoesToSearch(key('/'), page, true)).toBe(false);
  });

  it('12. never in a field, an editable element or a terminal', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) expect(slashGoesToSearch(key('/'), { ...page, tagName }, false), tagName).toBe(false);
    expect(slashGoesToSearch(key('/'), { ...page, isContentEditable: true }, false)).toBe(false);
    expect(slashGoesToSearch(key('/'), { ...page, inTerminal: true }, false)).toBe(false);
  });

  it('13. never with a modifier, nor for another key', () => {
    for (const m of ['metaKey', 'ctrlKey', 'altKey'] as const) expect(slashGoesToSearch(key('/', { [m]: true }), page, false), m).toBe(false);
    expect(slashGoesToSearch(key('?'), page, false)).toBe(false);
  });
});
