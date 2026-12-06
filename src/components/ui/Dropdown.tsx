'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { filterOptions, initialIndex, stepIndex } from './dropdown-logic';

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  /** Ink for `hint`, a status token class, when it reports something that
   *  needs the eye: an account past its threshold. Muted when absent. */
  hintClassName?: string;
  disabled?: boolean;
  /** A rule above this option, between a choice that stands for the rest and
   *  the rest: Automatic, then the accounts. */
  dividerBefore?: boolean;
}

// The ids of a list's rows, one list to a number. Not useId: the unit suite
// calls this component outside React (__tests__/components/hook-runtime.ts),
// which serves no useId; and the ids reach the page only while the list is
// open, which no prerendered page is, so they cannot differ between the two.
let lists = 0;

/**
 * Themed replacement for <select>. Native selects render their popup through
 * the OS, so they ignore the app's palette entirely: every model, provider and
 * project picker opened as a stock macOS menu, white-on-light in a dark modal.
 * This renders the list ourselves.
 *
 * Replacing a native control means re-earning what it gave for free, so the
 * panel keeps the keyboard: Up/Down move the highlight, Enter commits, Escape
 * closes without changing anything, Home/End jump the ends, Tab closes it and
 * goes on from the trigger, and the highlighted row is scrolled into view.
 * `searchable` adds a filter field for lists too long to scan - the model
 * catalogue runs to fifty entries and the project list grows without bound.
 *
 * A screen reader hears the highlight: the list takes the focus when it opens
 * and names its highlighted row by aria-activedescendant, as the filter does
 * while it holds the focus, and a pick or Escape gives the focus back to the
 * trigger (the collapsible listbox of the ARIA practices). The arrows used to
 * move a highlight while the focus stayed on the trigger, and nothing said
 * which row Enter would take (board 1 of the design review, piece 13).
 */
export function Dropdown<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  className = '',
  align = 'left',
  mono = false,
  searchable = false,
  searchPlaceholder = 'filter',
  ariaLabel,
  title,
  size = 'md',
  drop = 'down',
  quiet = false,
  triggerLabel,
  caption,
  footer,
  panelMinWidth,
}: {
  value: T | '';
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  className?: string;
  align?: 'left' | 'right';
  /** Mono type for the trigger and the options, or `'trigger'` for the trigger
   *  alone: a control that names a value in mono over a menu of words. */
  mono?: boolean | 'trigger';
  /** Show a filter field above the list. Worth it past roughly a dozen options. */
  searchable?: boolean;
  searchPlaceholder?: string;
  ariaLabel?: string;
  /** Native tooltip on the trigger, for a consequence the label cannot hold. */
  title?: string;
  /** 40px (default), or 32 in dense rows, e.g. a team's member grid or the Pager. */
  size?: 'sm' | 'md';
  /** Which way the panel opens. `up` for a control near the bottom of the
   *  window, where a downward panel would open off-screen: the Chat composer
   *  sits on the last row of the page. */
  drop?: 'down' | 'up';
  /** Drops the box: text and a chevron, gaining a surface only on hover. For a
   *  picker that describes something rather than acting on it, where a full
   *  bordered control would carry the same weight as the button beside it. */
  quiet?: boolean;
  /** What the trigger says instead of the picked option's label, when the
   *  pick is not the thing to name: an agent pinned to nothing still runs on
   *  an account, and the trigger names that account. */
  triggerLabel?: ReactNode;
  /** A section label at the head of the panel, above the options. */
  caption?: string;
  /** A note at the foot of the panel, under the options, as wide as they are. */
  footer?: ReactNode;
  /** The panel's width at least, when its frame draws it wider than its rows. */
  panelMinWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [listId] = useState(() => `dropdown-${(lists += 1)}`);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const current = options.find(o => o.value === value);

  const visible = useMemo(
    () => (searchable ? filterOptions(options, query) : options),
    [options, query, searchable],
  );
  const optionId = (i: number) => `${listId}-${i}`;
  const highlighted = activeIndex >= 0 && visible[activeIndex] ? optionId(activeIndex) : undefined;

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
  }, []);

  const commit = useCallback((option: DropdownOption<T>) => {
    if (option.disabled) return;
    onChange(option.value);
    close();
  }, [onChange, close]);

  // Opening starts on the current value, so Up/Down move from where the user is
  // rather than from the top of the list.
  useEffect(() => {
    if (!open) return;
    setActiveIndex(initialIndex(visible, value));
    // The filter is not focused on open. It used to be, which meant clicking a
    // picker put the caret in a search box the user had not asked for: in the
    // Chat composer that reads as being dropped into a field mid-sentence. The
    // list takes the focus instead (below), the keys work from it, and typing
    // a filter is a click away for the lists long enough to need one.
    // Only when the panel opens: re-running on `visible` would fight the filter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The list takes the focus once it is on the page. When it closes with the
  // focus inside it, or on the page it left, the focus goes back to the
  // trigger; a click elsewhere keeps the focus where it went.
  useEffect(() => {
    if (!open) return;
    const wrapper = ref.current;
    const trigger = triggerRef.current;
    listRef.current?.focus({ preventScroll: true });
    return () => {
      if (!wrapper || !trigger) return;
      const active = wrapper.ownerDocument.activeElement;
      if (!active || active === wrapper.ownerDocument.body || (wrapper.contains(active) && active !== trigger)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [open]);

  // Filtering invalidates the highlight, so put it back on the first match.
  useEffect(() => {
    if (!open || query === '') return;
    setActiveIndex(initialIndex(visible, ''));
  }, [query, open, visible]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open, close]);

  // Keep the highlighted row on screen while arrowing through a long list.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  function step(direction: 1 | -1) {
    const next = stepIndex(visible, activeIndex, direction);
    if (next >= 0) setActiveIndex(next);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    switch (e.key) {
      case 'Escape':
        // Kept here: a dialog around it closes on Escape too.
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      case 'Tab':
        // Not prevented: from the trigger, Tab goes on to whatever follows it.
        triggerRef.current?.focus({ preventScroll: true });
        close();
        break;
      case 'ArrowDown':
        e.preventDefault();
        step(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        step(-1);
        break;
      case 'Home':
        e.preventDefault();
        setActiveIndex(initialIndex(visible, ''));
        break;
      case 'End':
        // Stepping backward from the first row wraps to the last enabled one.
        e.preventDefault();
        setActiveIndex(stepIndex(visible, 0, -1));
        break;
      case 'Enter':
        e.preventDefault();
        if (activeIndex >= 0 && visible[activeIndex]) commit(visible[activeIndex]);
        break;
      // Space types into the filter field, so it commits only from the list.
      case ' ':
        if (e.target === searchRef.current) break;
        e.preventDefault();
        if (activeIndex >= 0 && visible[activeIndex]) commit(visible[activeIndex]);
        break;
    }
  }

  return (
    <div ref={ref} className={`relative ${className}`} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        onClick={e => {
          // Take the caret out of whatever was focused before opening. The
          // Chat pickers sit inside the composer, so the message box kept
          // focus and typing a filter went into the message instead.
          if (!open) (e.currentTarget as HTMLButtonElement).focus();
          setOpen(o => !o);
        }}
        title={title}
        className={`w-full flex items-center justify-between gap-2 transition-colors ${
          quiet
            ? 'bg-transparent border border-transparent text-muted-foreground hover:text-foreground hover:border-border'
            : 'bg-background border text-foreground'
        } ${
          // The control scale (DESIGN.md): 32 small, 40 standard, the same box as ui/Field (`B · New agent`).
          size === 'sm' ? 'h-8 px-3 text-[13.5px]' : 'h-10 px-3.5 text-[15px]'
        } ${
          open
            ? 'border-primary'
            : quiet ? '' : 'border-border-accent'
        } ${mono ? 'font-mono' : ''}`}
      >
        <span className={`truncate ${current || quiet ? '' : 'text-muted-foreground'}`}>
          {triggerLabel ?? current?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`${size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-muted-foreground shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          /* Sized by its content, not by its trigger. `min-w-full` alone made
             the panel exactly as wide as the control it hangs off, so the model
             picker in a team's member grid - a 1fr column of a 920px dialog,
             about 130px - truncated every row to a few characters. The cap
             keeps a long label from running off the window; rows still
             truncate, so one degrades gracefully instead of widening the page. */
          className={`absolute z-[90] w-max min-w-full max-w-[min(24rem,calc(100vw-2rem))] bg-card border border-border ${drop === 'up' ? 'bottom-full mb-1' : 'mt-1'} ${align === 'right' ? 'right-0' : 'left-0'}`}
          style={panelMinWidth ? { minWidth: panelMinWidth } : undefined}
        >
          {searchable && (
            <div className="flex items-center gap-2 h-8 px-2.5 border-b border-border">
              <Search className="w-3 h-3 text-muted-foreground shrink-0" />
              <input
                ref={searchRef}
                role="combobox"
                aria-label={searchPlaceholder}
                aria-expanded
                aria-autocomplete="list"
                aria-controls={listId}
                aria-activedescendant={highlighted}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
              />
            </div>
          )}

          {caption && (
            <p className="h-7 px-3 flex items-center text-[10px] uppercase tracking-[0.08em] text-muted-foreground">{caption}</p>
          )}
          {/* Focused, it draws no ring of its own: the highlighted row is where the focus shows. */}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            tabIndex={-1}
            aria-activedescendant={highlighted}
            className="max-h-64 overflow-y-auto outline-none"
          >
            {visible.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">No match for “{query}”.</p>
            ) : visible.map((o, i) => (
              <Fragment key={o.value}>
              {o.dividerBefore && <div role="separator" className="h-px bg-border" />}
              <button
                id={optionId(i)}
                data-index={i}
                data-value={o.value}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled || undefined}
                type="button"
                tabIndex={-1}
                onMouseEnter={() => { if (!o.disabled) setActiveIndex(i); }}
                onClick={() => commit(o)}
                className={`w-full h-8 px-3 flex items-center gap-2 text-left text-xs transition-colors aria-disabled:opacity-40 aria-disabled:cursor-not-allowed ${
                  o.value === value
                    ? 'bg-accent-dim text-foreground'
                    : i === activeIndex
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground'
                }`}
              >
                {/* 4px accent square marks the selection; kept in flow when unselected so labels stay aligned */}
                <span className={`w-1 h-1 shrink-0 ${o.value === value ? 'bg-primary' : 'opacity-0'}`} />
                <span className={`min-w-0 truncate ${mono === true ? 'font-mono' : ''}`}>{o.label}</span>
                {o.hint && (
                  <span className={`ml-auto shrink-0 text-[10px] ${o.hintClassName ?? 'text-muted-foreground'}`}>{o.hint}</span>
                )}
              </button>
              </Fragment>
            ))}
          </div>
          {footer && (
            // As wide as the options, never wider: `w-0 min-w-full` keeps a
            // long note from widening the panel it sits in.
            <p className="w-0 min-w-full px-3 py-2 border-t border-border text-[11px] leading-snug text-muted-foreground">{footer}</p>
          )}
        </div>
      )}
    </div>
  );
}
