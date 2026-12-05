/**
 * The layers open over the app, in the order they opened: every dialog
 * (`ui/DialogShell`) and a page of More's card (`NewShell/PageCard`). A dialog
 * opens over a card (a Settings account's sign-in) and over another dialog
 * (the templates manager's New template), so the keyboard needs one answer to
 * "which layer is on top": Escape closes that one only, and Tab and Shift+Tab
 * go round its controls without leaving it. One listener on the window serves
 * every layer, so the order of their effects decides nothing.
 *
 * A key a control inside already used (a listbox's Escape, `defaultPrevented`)
 * is left alone, and so is one stopped before the window: the terminal keeps
 * its own Escape and Tab. Pinned in __tests__/lib/layer-stack.test.ts.
 */

/** What focus goes back to when a layer closes. */
export interface Opener {
  readonly isConnected: boolean;
  focus: (options?: FocusOptions) => void;
}

export interface Layer {
  /** Its box, which takes focus when it has no control. Null outside a window (and in unit tests). */
  element: () => HTMLElement | null;
  onClose: () => void;
  /** Focused again when this layer closes on top (`currentOpener()` at open). */
  opener?: Opener | null;
}

/** What the stack reads of a keydown: the window's own event has all of it. */
export interface LayerKey {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  preventDefault: () => void;
}

const stack: Layer[] = [];
let listening = false;

/** Opens a layer on top of the others; the function it returns closes it, once. */
export function openLayer(layer: Layer): () => void {
  stack.push(layer);
  listen();
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    const wasTop = topLayerIs(layer);
    const at = stack.lastIndexOf(layer);
    if (at >= 0) stack.splice(at, 1);
    if (stack.length === 0) unlisten();
    // Only the top: a layer closing under another leaves focus where the user is.
    const opener = layer.opener;
    if (wasTop && opener && opener.isConnected) opener.focus({ preventScroll: true });
  };
}

/** An element focused, most recent first: whether it was in a menu then, and whether it is inside the new layer. */
export interface Focused<T> {
  el: T;
  inMenu: boolean;
  inside: boolean;
}

/**
 * Who opened a layer, from what had focus, most recent first (`nowhere`:
 * focus is on the page's body now). What is inside the new layer itself is
 * skipped (a field it focused before its own effect ran, its box), and so is
 * every item of a menu, which goes with its menu: a layer opened from one
 * returns focus to what had focus before the menu, its trigger, also when the
 * item is already gone at open. With focus nowhere and not last in a menu (a
 * shortcut pressed from the page), nobody opened it.
 */
export function pickOpener<T>(history: ReadonlyArray<Focused<T>>, nowhere: boolean): T | null {
  if (nowhere && !history[0]?.inMenu) return null;
  const found = history.find(h => !h.inside && !h.inMenu);
  return found ? found.el : null;
}

const MENU = '[role="menu"]';
// What had focus, most recent first, a few deep: enough to see past a menu and a layer's own field.
const history: Array<{ el: HTMLElement; inMenu: boolean }> = [];

if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (event) => {
    const el = event.target as HTMLElement | null;
    if (!el || typeof el.closest !== 'function') return;
    history.unshift({ el, inMenu: !!el.closest(MENU) });
    history.length = Math.min(history.length, 8);
  }, true);
}

/** The opener of a layer opening now, whose box is `box`. */
export function currentOpener(box: HTMLElement | null): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement as HTMLElement | null;
  const nowhere = !active || active === document.body;
  const seen = history.slice();
  if (!nowhere && active && seen[0]?.el !== active) seen.unshift({ el: active, inMenu: !!active.closest(MENU) });
  return pickOpener(seen.map(h => ({ ...h, inside: !!box && box.contains(h.el) })), nowhere);
}

export function topLayerIs(layer: Layer): boolean {
  return stack.length > 0 && stack[stack.length - 1] === layer;
}

export function openLayerCount(): number {
  return stack.length;
}

/** Escape: the top layer closes, and the key goes no further. Any other key, or one already used, is left alone. */
export function closeTopLayer(event: LayerKey): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  event.preventDefault();
  top.onClose();
}

/**
 * Where Tab goes among a layer's `count` controls, from the one at `index`
 * (-1: focus is on the layer's own box, or outside it). A number is the
 * control to focus (-1: the box itself, when it has none); null leaves the
 * move to the browser, which is right between two controls inside.
 */
export function trapTarget(count: number, index: number, backwards: boolean): number | null {
  if (count === 0) return -1;
  if (index < 0) return backwards ? count - 1 : 0;
  if (backwards && index === 0) return count - 1;
  if (!backwards && index === count - 1) return 0;
  return null;
}

const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

/** The controls Tab can reach in a box, in document order: shown, not inert. */
function controlsOf(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter(el => el.getClientRects().length > 0 && !el.closest('[inert]'));
}

function keepTabInside(event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const box = stack[stack.length - 1]?.element();
  if (!box) return;
  const controls = controlsOf(box);
  const active = document.activeElement as HTMLElement | null;
  const index = active ? controls.indexOf(active) : -1;
  // Focus inside the box on something Tab cannot reach by itself: the browser knows where it goes next.
  if (index < 0 && active && active !== box && box.contains(active)) return;
  const target = trapTarget(controls.length, index, event.shiftKey);
  if (target === null) return;
  event.preventDefault();
  (target < 0 ? box : controls[target]).focus();
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeTopLayer(event);
  else keepTabInside(event);
}

function listen(): void {
  if (listening || typeof window === 'undefined') return;
  window.addEventListener('keydown', onKeyDown);
  listening = true;
}

function unlisten(): void {
  if (!listening || typeof window === 'undefined') return;
  window.removeEventListener('keydown', onKeyDown);
  listening = false;
}
