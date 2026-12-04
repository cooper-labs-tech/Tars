import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactElement } from 'react';
import { mount, settle, ofType, elements, textOf } from './hook-runtime';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));

/**
 * The NOTICE line of Settings, System, under Tars's version, as the frame
 * `Settings · System · folders no agent owns` (Z167Q, ReV2P) draws it:
 * "Includes code from other projects under their own licences. See NOTICE.",
 * NOTICE a link to the NOTICE of the version this build is, on GitHub, opened
 * through updates.openExternal, the channel the update button already uses.
 *
 * How it fails:
 * 1. The line names projects one by one, so it goes stale the day another one
 *    joins the NOTICE (a binary, the fonts) and nobody edits Settings.
 * 2. NOTICE is plain text: the file sits in the app's resources, where nobody
 *    looks, and the line leads nowhere.
 * 3. The link points at main, or at another version, so it shows what a later
 *    build ships, not what this one does.
 * 4. The tag is written without its v (the tags are v2.0.6), which is a 404.
 * 5. Before the version is known ('...' while it loads, or nothing), the link
 *    is built on it (blob/v.../NOTICE), a 404: it falls back to main's NOTICE.
 * 6. Something that is not a version (a path, "../", a suffix) reaches the URL.
 * 7. The repository is the old one or upstream's, not cooper-labs-tech/Tars.
 * 8. The link opens through another channel than updates.openExternal, or in
 *    the window itself.
 */

import { SystemSection } from '../../src/components/Settings/SystemSection';
import { SettingsRow } from '../../src/components/Settings/SettingsRow';
import { noticeUrl } from '../../src/components/Settings/constants';

const g = globalThis as unknown as { window?: unknown };
const REPO = 'https://github.com/cooper-labs-tech/Tars';

afterEach(() => {
  delete g.window;
});

describe('noticeUrl', () => {
  it('3, 4, 7. is the NOTICE of the tag of this version, in the fork', () => {
    expect(noticeUrl('2.0.7')).toBe(`${REPO}/blob/v2.0.7/NOTICE`);
    expect(noticeUrl('10.12.3')).toBe(`${REPO}/blob/v10.12.3/NOTICE`);
  });

  it('5. falls back to main before the version is known', () => {
    for (const v of ['...', '', null, undefined]) expect(noticeUrl(v), String(v)).toBe(`${REPO}/blob/main/NOTICE`);
  });

  it('6. never puts anything but a version in the path', () => {
    for (const v of ['../../evil', '2.0.7/../../x', '2.0', 'v2.0.7', '2.0.7 ', '2.0.7?x=1', '2.0.7#a'])
      expect(noticeUrl(v), v).toBe(`${REPO}/blob/main/NOTICE`);
  });
});

/** The Tars row's description once the version has come in, and the opener's calls. */
async function tarsLine(version: string) {
  const opened: string[] = [];
  g.window = {
    electronAPI: {
      app: { getVersion: async () => ({ version }) },
      updates: { openExternal: async (url: string) => { opened.push(url); return { success: true }; } },
    },
  };
  const m = mount(() => SystemSection({ info: null, appSettings: {} as never, onSaveAppSettings: () => {} }));
  await settle();
  const row = ofType(m.result, SettingsRow).find(r => r.props.label === 'Tars');
  m.unmount();
  expect(row, 'the Tars row is drawn').toBeDefined();
  const description = row!.props.description as ReactElement;
  return { description, opened };
}

describe('the NOTICE line of Settings, System', () => {
  it('1. says it without naming the projects', async () => {
    const { description } = await tarsLine('2.0.7');
    const text = textOf(description);
    expect(text).toContain('Includes code from other projects under their own licences. See NOTICE.');
    expect(text).not.toMatch(/Codex|Orca/);
  });

  it('2, 3, 8. NOTICE opens this version\'s NOTICE through updates.openExternal', async () => {
    const { description, opened } = await tarsLine('2.0.7');
    const link = elements(description).find(e => textOf(e) === 'NOTICE' && typeof e.props.onClick === 'function');
    expect(link, 'NOTICE is a link').toBeDefined();
    expect(link!.props.href, 'not a link the window would follow itself').toBeUndefined();
    (link!.props.onClick as () => void)();
    expect(opened).toEqual([`${REPO}/blob/v2.0.7/NOTICE`]);
  });
});
