import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, ofType, type Mount } from './hook-runtime';
import { DialogShell } from '../../src/components/ui';
import { closeTopLayer, openLayerCount } from '../../src/lib/layer-stack';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));

/**
 * `ui/DialogShell`, the one dialog of the app (twenty callers), as a screen
 * reader and a keyboard meet it. The layer logic itself is pinned in
 * __tests__/lib/layer-stack.test.ts; this file pins that the dialog takes part
 * in it. Written before the code, as the ways it can fail:
 *
 * 1. the dialog has no name: `aria-labelledby` missing, or pointing at an id
 *    no element of the dialog carries;
 * 2. two dialogs open at once share one title id, so one names the other;
 * 3. the dialog's box cannot take focus, so focus cannot move into it on open;
 * 4. an open dialog is not a layer, so Escape does not reach it, or reaches
 *    the dialog under it;
 * 5. a dialog mounted with `open={false}` is a layer (Escape goes to a dialog
 *    nobody sees);
 * 6. a closed dialog stays a layer, so Escape goes nowhere afterwards;
 * 7. Escape calls an `onClose` from an earlier render, not the latest one;
 * 8. a dialog with no title (the agent's terminal) has no name, though its
 *    caller gives one (`label`).
 */

// A window with no document: what an effect may listen on, so a dialog fails these on what it does, not on node having no window.
vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });

type El = { type: unknown; props: Record<string, unknown> };
const mounted: Mount<unknown>[] = [];

function shell(props: Partial<Parameters<typeof DialogShell>[0]> & { onClose: () => void }) {
  const m = mount(() => DialogShell(props));
  mounted.push(m);
  return m;
}

const dialogOf = (m: Mount<unknown>) => (ofType(m.result, 'div') as unknown as El[]).find(e => e.props.role === 'dialog')!;
const headingOf = (m: Mount<unknown>) => (ofType(m.result, 'h2') as unknown as El[])[0];

const escape = () => {
  const event = { key: 'Escape', shiftKey: false, isComposing: false, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
  closeTopLayer(event);
  return event;
};

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  expect(openLayerCount()).toBe(0);
});

describe('DialogShell is named by its title', () => {
  it('points aria-labelledby at its title (1)', () => {
    const m = shell({ title: 'Agent templates', onClose: () => {} });
    const id = dialogOf(m).props['aria-labelledby'];
    expect(typeof id).toBe('string');
    expect(id).not.toBe('');
    expect(headingOf(m).props.id).toBe(id);
  });

  it('gives two open dialogs two ids (2)', () => {
    const a = shell({ title: 'Agent templates', onClose: () => {} });
    const b = shell({ title: 'New template', onClose: () => {} });
    expect(dialogOf(a).props['aria-labelledby']).not.toBe(dialogOf(b).props['aria-labelledby']);
  });

  it('is named by its label when it has no title (8)', () => {
    const m = shell({ label: 'Frontend', onClose: () => {} });
    expect(dialogOf(m).props['aria-label']).toBe('Frontend');
    expect(dialogOf(m).props['aria-labelledby']).toBeUndefined();
  });

  it('can take focus itself, out of the Tab order (3)', () => {
    const m = shell({ title: 'Agent templates', onClose: () => {} });
    expect(dialogOf(m).props.tabIndex).toBe(-1);
  });
});

describe('DialogShell is a layer while it is open', () => {
  it('closes the top dialog on Escape, and only it (4)', () => {
    const log: string[] = [];
    shell({ title: 'Agent templates', onClose: () => log.push('manager') });
    shell({ title: 'New template', onClose: () => log.push('new template') });
    expect(escape().defaultPrevented).toBe(true);
    expect(log).toEqual(['new template']);
  });

  it('is no layer while open is false (5)', () => {
    const log: string[] = [];
    shell({ title: 'Agent templates', onClose: () => log.push('manager') });
    shell({ open: false, title: 'New template', onClose: () => log.push('hidden') });
    escape();
    expect(log).toEqual(['manager']);
  });

  it('stops being a layer once unmounted (6)', () => {
    const log: string[] = [];
    shell({ title: 'Agent templates', onClose: () => log.push('manager') });
    const top = shell({ title: 'New template', onClose: () => log.push('new template') });
    top.unmount();
    mounted.splice(mounted.indexOf(top), 1);
    escape();
    expect(log).toEqual(['manager']);
  });

  it('calls the onClose of its latest render (7)', () => {
    const log: string[] = [];
    let onClose = () => log.push('first');
    const m = mount(() => DialogShell({ title: 'Agent templates', onClose }));
    mounted.push(m);
    onClose = () => log.push('latest');
    m.rerender();
    escape();
    expect(log).toEqual(['latest']);
  });
});
