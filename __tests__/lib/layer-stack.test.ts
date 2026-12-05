import { describe, it, expect, afterEach } from 'vitest';
import { closeTopLayer, openLayer, openLayerCount, pickOpener, topLayerIs, trapTarget, type LayerKey } from '../../src/lib/layer-stack';

/**
 * The layers over the app: every dialog (`ui/DialogShell`, twenty of them) and
 * a page of More's card (`NewShell/PageCard`). A dialog opens over a card (a
 * Settings account's sign-in), and a dialog over a dialog (the templates
 * manager's New template). Each used to listen to Escape on its own, so one
 * keypress closed every layer open, in the order their listeners were added.
 * The review's gap 3, written before the code, as the ways it can fail:
 *
 * 1. Escape closes every open layer, not only the top one;
 * 2. Escape closes the bottom layer, the one opened first, instead of the top;
 * 3. once the top layer has closed, Escape no longer reaches the one below
 *    (the stack keeps the closed layer), or reaches a layer already closed;
 * 4. a layer closed out of order (its own Cancel, under another) takes the
 *    wrong entry with it, and the top changes;
 * 5. closing the same layer twice removes another layer;
 * 6. Escape a menu inside the dialog already used (its listbox, its picker:
 *    `defaultPrevented`) closes the dialog as well;
 * 7. Escape while an input method composes a character closes the dialog;
 * 8. a key other than Escape closes a layer;
 * 9. with no layer open, Escape is taken from the page (prevented) or throws;
 * 10. the top layer is told by the order of their effects, not by the stack:
 *     a layer opened later is not the top;
 * 11. Tab on the last control, or Shift+Tab on the first, leaves the dialog;
 * 12. focus outside the dialog (on the page under it, or on the dialog's own
 *     box after it opened) is not brought back in by Tab or Shift+Tab;
 * 13. a dialog with no control lets Tab leave it;
 * 14. Tab between two controls inside is taken over (the browser's own order
 *     must stand), or moves the wrong way.
 *
 * Focus back on close (board 2: a page of More's card, like a dialog, returns
 * focus to what opened it):
 * 15. focus does not come back to the opener when the top layer closes;
 * 16. a layer closed under another (out of order) pulls focus out of the top;
 * 17. an opener no longer in the document is focused;
 * 18. a layer opened from a menu item (the More menu's Agents, gone once the
 *     menu closes) returns focus nowhere, instead of to what had focus before
 *     the menu (More itself);
 * 19. with focus nowhere at open (a shortcut pressed from the page), focus is
 *     sent back to some control used long before;
 * 20. a control focused at open is not the opener (the menu's trigger wins
 *     over the control the user was actually on);
 * 21. a field inside the new layer, focused before the layer's own effect ran
 *     (autofocus, the terminal), is taken for the opener, and gone with it;
 * 22. a menu walked with the arrows (several items focused in turn) returns
 *     focus to its last item instead of its trigger.
 *
 * What only the real window can show (focus moved in on open, back to what
 * opened it on close, the dialog named by its title) is driven by
 * e2e/dialog-keyboard.spec.ts.
 */

function key(k: string, extra: Partial<LayerKey> = {}): LayerKey & { prevented: boolean } {
  const event = {
    key: k,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    prevented: false,
    preventDefault() { event.prevented = true; event.defaultPrevented = true; },
    ...extra,
  };
  return event;
}

const opened: Array<() => void> = [];
function layer(log: string[], name: string) {
  const close = openLayer({ element: () => null, onClose: () => log.push(name) });
  opened.push(close);
  return close;
}

afterEach(() => {
  while (opened.length) opened.pop()!();
  expect(openLayerCount()).toBe(0);
});

describe('Escape closes the top layer only', () => {
  it('closes the dialog opened last, and only it (1, 2, 10)', () => {
    const log: string[] = [];
    layer(log, 'card');
    layer(log, 'manager');
    layer(log, 'new template');
    const event = key('Escape');
    closeTopLayer(event);
    expect(log).toEqual(['new template']);
    expect(event.prevented).toBe(true);
  });

  it('reaches the layer below once the top has closed, never a closed one (3)', () => {
    const log: string[] = [];
    layer(log, 'manager');
    const closeTop = layer(log, 'new template');
    closeTop();
    closeTopLayer(key('Escape'));
    expect(log).toEqual(['manager']);
  });

  it('keeps the top when a layer under it closes out of order (4)', () => {
    const log: string[] = [];
    layer(log, 'card');
    const closeMiddle = layer(log, 'manager');
    layer(log, 'new template');
    closeMiddle();
    closeTopLayer(key('Escape'));
    expect(log).toEqual(['new template']);
    expect(openLayerCount()).toBe(2);
  });

  it('removes nothing else when a layer is closed twice (5)', () => {
    const log: string[] = [];
    layer(log, 'card');
    const closeTop = layer(log, 'manager');
    closeTop();
    closeTop();
    expect(openLayerCount()).toBe(1);
    closeTopLayer(key('Escape'));
    expect(log).toEqual(['card']);
  });

  it('leaves the dialog open when a menu inside it used the Escape (6)', () => {
    const log: string[] = [];
    layer(log, 'manager');
    const event = key('Escape', { defaultPrevented: true });
    closeTopLayer(event);
    expect(log).toEqual([]);
  });

  it('leaves the dialog open while a character is being composed (7)', () => {
    const log: string[] = [];
    layer(log, 'manager');
    const event = key('Escape', { isComposing: true });
    closeTopLayer(event);
    expect(log).toEqual([]);
    expect(event.prevented).toBe(false);
  });

  it('closes nothing on another key (8)', () => {
    const log: string[] = [];
    layer(log, 'manager');
    for (const k of ['Enter', 'Esc ', 'a', 'Tab', 'Backspace']) closeTopLayer(key(k));
    expect(log).toEqual([]);
  });

  it('leaves Escape to the page when no layer is open (9)', () => {
    const event = key('Escape');
    expect(() => closeTopLayer(event)).not.toThrow();
    expect(event.prevented).toBe(false);
  });

  it('knows which layer is the top (10)', () => {
    const a = { element: () => null, onClose: () => {} };
    const b = { element: () => null, onClose: () => {} };
    const closeA = openLayer(a);
    const closeB = openLayer(b);
    opened.push(closeA, closeB);
    expect(topLayerIs(b)).toBe(true);
    expect(topLayerIs(a)).toBe(false);
    closeB();
    expect(topLayerIs(a)).toBe(true);
  });
});

describe('Tab stays inside the top layer', () => {
  it('wraps from the last control to the first, and back (11)', () => {
    expect(trapTarget(4, 3, false)).toBe(0);
    expect(trapTarget(4, 0, true)).toBe(3);
    expect(trapTarget(1, 0, false)).toBe(0);
    expect(trapTarget(1, 0, true)).toBe(0);
  });

  it('brings focus from outside the controls in, at the edge Tab goes to (12)', () => {
    expect(trapTarget(4, -1, false)).toBe(0);
    expect(trapTarget(4, -1, true)).toBe(3);
  });

  it('keeps focus on the dialog itself when it has no control (13)', () => {
    expect(trapTarget(0, -1, false)).toBe(-1);
    expect(trapTarget(0, -1, true)).toBe(-1);
  });

  it('leaves a move between two controls inside to the browser (14)', () => {
    expect(trapTarget(4, 0, false)).toBeNull();
    expect(trapTarget(4, 1, false)).toBeNull();
    expect(trapTarget(4, 2, false)).toBeNull();
    expect(trapTarget(4, 3, true)).toBeNull();
    expect(trapTarget(4, 1, true)).toBeNull();
  });
});

describe('Focus goes back to what opened the layer', () => {
  const control = (log: string[], name: string, isConnected = true) =>
    ({ isConnected, focus: () => { log.push(name); } });

  it('focuses the opener when the top layer closes (15)', () => {
    const log: string[] = [];
    const close = openLayer({ element: () => null, onClose: () => {}, opener: control(log, 'Templates') });
    close();
    expect(log).toEqual(['Templates']);
  });

  it('leaves focus in the top layer when one under it closes (16)', () => {
    const log: string[] = [];
    const closeCard = openLayer({ element: () => null, onClose: () => {}, opener: control(log, 'More') });
    const closeDialog = openLayer({ element: () => null, onClose: () => {}, opener: control(log, 'Templates') });
    opened.push(closeDialog);
    closeCard();
    expect(log).toEqual([]);
  });

  it('focuses no opener that has left the document (17)', () => {
    const log: string[] = [];
    const close = openLayer({ element: () => null, onClose: () => {}, opener: control(log, 'Agents item', false) });
    close();
    expect(log).toEqual([]);
  });

  // What had focus, most recent first: whether it was in a menu when focused, and whether it is inside the new layer.
  const was = (el: object, inMenu = false, inside = false) => ({ el, inMenu, inside });
  const more = { name: 'More' };
  const item = { name: 'Agents item' };
  const templates = { name: 'Templates' };

  it('takes what had focus before the menu when a menu item opened the layer (18)', () => {
    expect(pickOpener([was(item, true), was(more)], false)).toBe(more);
    // The item already gone when the layer opens: focus is on the body, the last focus was in the menu.
    expect(pickOpener([was(item, true), was(more)], true)).toBe(more);
  });

  it('returns focus nowhere when focus was nowhere and not in a menu (19)', () => {
    expect(pickOpener([was({ name: 'a control used long before' })], true)).toBeNull();
    expect(pickOpener([], true)).toBeNull();
  });

  it('takes the control focused at open (20)', () => {
    expect(pickOpener([was(templates), was(item, true), was(more)], false)).toBe(templates);
  });

  it('skips what is inside the new layer itself (21)', () => {
    const field = { name: 'Name field' };
    expect(pickOpener([was(field, false, true), was(templates)], false)).toBe(templates);
    expect(pickOpener([was(field, false, true), was(item, true), was(more)], false)).toBe(more);
  });

  it('skips every item of a menu walked with the arrows (22)', () => {
    const other = { name: 'Review item' };
    expect(pickOpener([was(item, true), was(other, true), was(more)], false)).toBe(more);
    expect(pickOpener([was(item, true), was(other, true)], false)).toBeNull();
  });
});
