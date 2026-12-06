import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, ofType, type Mount } from './hook-runtime';
import { PageCard } from '../../src/components/NewShell/PageCard';
import { DialogShell } from '../../src/components/ui';
import { closeTopLayer, openLayerCount } from '../../src/lib/layer-stack';
import type { MorePage } from '../../src/components/NewShell/more-pages';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hook-runtime')).hooks,
}));

// A window with no document: what an effect may listen on.
vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });

/**
 * A page of More's card with a dialog opened from it (board 2: the templates
 * manager over the Agents card, a Claude account's sign-in over Settings).
 * One Escape closed both: the card listened on the window as the dialog did.
 * Written before the code, as the ways it can fail:
 *
 * 1. Escape in the dialog closes the card too;
 * 2. Escape in the dialog closes the card instead of the dialog;
 * 3. once the dialog has closed, Escape no longer closes the card;
 * 4. the card is no layer: alone, Escape does not close it;
 * 5. the card is still a layer once it has closed;
 * 6. the card is not a dialog a screen reader can name, or its box cannot take
 *    focus.
 * What only the window shows (focus kept inside the card, and back on More
 * once it closes) is driven by e2e/dialog-keyboard.spec.ts.
 */

type El = { type: unknown; props: Record<string, unknown> };
const mounted: Mount<unknown>[] = [];
const page = { id: 'agents', label: 'Agents', icon: () => null, Page: () => null } as unknown as MorePage;

function card(log: string[]) {
  const m = mount(() => PageCard({ page, onClose: () => log.push('card') }));
  mounted.push(m);
  return m;
}

function dialog(log: string[]) {
  const m = mount(() => DialogShell({ title: 'Agent templates', onClose: () => log.push('manager') }));
  mounted.push(m);
  return m;
}

const escape = () => {
  const event = { key: 'Escape', shiftKey: false, isComposing: false, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
  closeTopLayer(event);
};

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  expect(openLayerCount()).toBe(0);
});

describe('a dialog over a card', () => {
  it('closes the dialog only on Escape (1, 2)', () => {
    const log: string[] = [];
    card(log);
    dialog(log);
    escape();
    expect(log).toEqual(['manager']);
  });

  it('closes the card on the next Escape, once the dialog is gone (3)', () => {
    const log: string[] = [];
    card(log);
    const over = dialog(log);
    over.unmount();
    mounted.splice(mounted.indexOf(over), 1);
    escape();
    expect(log).toEqual(['card']);
  });

  it('closes the card alone on Escape (4)', () => {
    const log: string[] = [];
    card(log);
    escape();
    expect(log).toEqual(['card']);
  });

  it('stops being a layer once the card has closed (5)', () => {
    const log: string[] = [];
    const m = card(log);
    m.unmount();
    mounted.splice(mounted.indexOf(m), 1);
    expect(openLayerCount()).toBe(0);
    escape();
    expect(log).toEqual([]);
  });

  it('is a named modal dialog whose box takes focus (6)', () => {
    const m = card([]);
    const box = (ofType(m.result, 'div') as unknown as El[]).find(e => e.props.role === 'dialog')!;
    expect(box.props['aria-modal']).toBe('true');
    expect(box.props['aria-label']).toBe('Agents');
    expect(box.props.tabIndex).toBe(-1);
  });
});
