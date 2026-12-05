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

export interface Layer {
  /** Its box, which takes focus when it has no control. Null outside a window (and in unit tests). */
  element: () => HTMLElement | null;
  onClose: () => void;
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
    const at = stack.lastIndexOf(layer);
    if (at >= 0) stack.splice(at, 1);
    if (stack.length === 0) unlisten();
  };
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
