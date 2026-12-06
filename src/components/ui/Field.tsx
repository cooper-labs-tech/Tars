'use client';

import { createContext, useContext, useId, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AriaAttributes, InputHTMLAttributes, Ref, SelectHTMLAttributes, TextareaHTMLAttributes, ReactNode } from 'react';

/**
 * What names a field, and what describes it, by id: the words above it (a
 * Label in a Field, or a settings row's own), a hint, an error line. A field
 * was named only by its placeholder, which goes as soon as one types, and src/
 * held no htmlFor at all (board 1 of the design review, pieces 10 and 11): the
 * fields read these ids here, so a call site names its field by putting it in
 * a Field, or in a SettingsRow, and nothing else.
 */
interface FieldNameIds {
  /** The id the field takes, which a Label's htmlFor points at. Absent when the words are no <label>, as a settings row's. */
  control?: string;
  /** The words that name the field. */
  label: string;
  hint?: string;
  /** The FieldError's, read only while the field is in its error state. */
  error?: string;
}

const FieldNames = createContext<FieldNameIds | null>(null);

/** Names the fields inside it by these words, and describes them by this hint: a settings row's. */
export function NamedBy({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const ids = useMemo(() => ({ label, hint }), [label, hint]);
  return <FieldNames.Provider value={ids}>{children}</FieldNames.Provider>;
}

/**
 * A Label, its field and its error line, tied together: the Label names the
 * field (and a click on it puts the caret there), the error line describes it.
 * One field to a Field. `className` is the wrapper's, where the call site used
 * a `<div>` around the two.
 */
export function Field({ className, children }: { className?: string; children: ReactNode }) {
  const id = useId();
  const ids = useMemo(() => ({ control: `${id}-field`, label: `${id}-label`, error: `${id}-error` }), [id]);
  return (
    <FieldNames.Provider value={ids}>
      <div className={className}>{children}</div>
    </FieldNames.Provider>
  );
}

const joinIds = (...ids: Array<string | undefined | false>) => ids.filter(Boolean).join(' ') || undefined;

/**
 * The naming attributes a field takes from the Field or the row around it. A
 * field keeps what it brings: its own aria-label or aria-labelledby wins, its
 * own id stays (the words then name it by aria-labelledby, the Label's htmlFor
 * no longer reaching it), and its own aria-describedby comes first.
 */
function useFieldName(
  own: { id?: string } & Pick<AriaAttributes, 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid'>,
  error?: boolean,
) {
  const names = useContext(FieldNames);
  if (!names) return error ? { 'aria-invalid': own['aria-invalid'] ?? true } : {};
  const takesId = !!names.control && !own.id;
  const namesItself = !!own['aria-label'] || !!own['aria-labelledby'];
  return {
    id: own.id ?? names.control,
    'aria-labelledby': namesItself || takesId ? own['aria-labelledby'] : names.label,
    'aria-describedby': joinIds(own['aria-describedby'], names.hint, error && names.error),
    'aria-invalid': error ? own['aria-invalid'] ?? true : own['aria-invalid'],
  };
}

// Direction B: a field is the page's own background in a box of the strong
// line, its value at 15 (`field` in `B · pieces`, design/modern-a.pen).
const BASE = 'px-3.5 bg-background border text-[15px] text-foreground placeholder:text-muted-foreground outline-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
/** Same 40px as a md Button, so a field and the button beside it share edges. */
const CONTROL_HEIGHT = 'h-10';
/** The 32px row used in dense tables, e.g. a team's member grid. */
const CONTROL_HEIGHT_SM = 'h-8';

/** Fills its column, or the fixed 300px settings control column. One source for both. */
type Width = 'full' | 'control';
const WIDTHS: Record<Width, string> = {
  full: 'w-full',
  control: 'w-[300px]',
};

interface FieldProps {
  width?: Width;
  error?: boolean;
  /**
   * The 32px row used in dense tables, e.g. a team's member grid. Not called
   * `size` - `<input>` already has a native `size` attribute (a number of
   * characters), and intersecting it with a `'sm' | 'md'` union collapses to
   * `never`.
   */
  compact?: boolean;
}

/**
 * Read-only reads as read-only (frame XFApe, rows kjeqD and B85KKr): the
 * panel's `surface` fill instead of a field's `surface-raised`, the value in
 * `text-secondary` and the default cursor. On focus it takes the accent border
 * every field takes, the only sign a field holds the focus (state RKPfa).
 * The text stays selectable. `enabled:` leaves a disabled field alone, which
 * `:read-only` matches too; and not on Select, which `:read-only` always
 * matches.
 */
const READ_ONLY = 'read-only:enabled:bg-card read-only:enabled:text-text-secondary read-only:enabled:cursor-default';

// Five states: default, focus, error, disabled, read-only. Disabled lives in
// BASE because the browser owns it, read-only in READ_ONLY; the other three
// are all border colour.
const border = (error?: boolean) =>
  error ? 'border-danger focus:border-danger' : 'border-border-accent focus:border-primary';

/** The words above a field. In a Field they name it; outside one they are a caption and point at nothing. */
export function Label({ children, visuallyHidden }: {
  children: ReactNode;
  /** Names the field for a screen reader and is drawn nowhere: for a frame that draws no words above its field. */
  visuallyHidden?: boolean;
}) {
  const names = useContext(FieldNames);
  return <label id={names?.label} htmlFor={names?.control} className={visuallyHidden ? 'sr-only' : 'block text-[13.5px] font-medium text-text-secondary mb-2'}>{children}</label>;
}

/** The caption under a field in its error state. Pair with `error` on the field itself; in a Field, it describes it. */
export function FieldError({ children }: { children: ReactNode }) {
  const names = useContext(FieldNames);
  return <p id={names?.error} className="mt-1.5 text-[12.5px] text-danger">{children}</p>;
}

export function Input({ className = '', mono, width = 'full', error, compact, ...rest }: InputHTMLAttributes<HTMLInputElement> & FieldProps & { mono?: boolean }) {
  const named = useFieldName(rest, error);
  return <input className={`${BASE} ${READ_ONLY} ${compact ? CONTROL_HEIGHT_SM : CONTROL_HEIGHT} ${WIDTHS[width]} ${border(error)} ${mono ? 'font-mono' : ''} ${className}`} {...rest} {...named} />;
}

/**
 * A secret with a word, not a glyph: the reveal affordance reads `show`/`hide`
 * in muted mono at the right inside edge instead of an eye icon.
 */
export function PasswordInput({ className = '', width = 'full', error, disabled, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & FieldProps) {
  const [shown, setShown] = useState(false);
  const named = useFieldName(rest, error);
  return (
    <span className={`relative block ${WIDTHS[width]} ${className}`}>
      <input
        type={shown ? 'text' : 'password'}
        disabled={disabled}
        className={`${BASE} ${READ_ONLY} ${CONTROL_HEIGHT} w-full ${border(error)} font-mono pr-14`}
        {...rest}
        {...named}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        disabled={disabled}
        className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11.5px] text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        {shown ? 'hide' : 'show'}
      </button>
    </span>
  );
}

/**
 * The native indicator is a grey square no theme can reach, so it is suppressed
 * and a chevron drawn over the right inside edge. `className` lands on the
 * wrapper - it is the element that carries the field's box in the layout.
 */
export function Select({ className = '', children, width = 'full', error, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & FieldProps) {
  const named = useFieldName(rest, error);
  return (
    <span className={`relative block ${WIDTHS[width]} ${className}`}>
      <select className={`${BASE} ${CONTROL_HEIGHT} w-full ${border(error)} appearance-none pr-10`} {...rest} {...named}>{children}</select>
      <ChevronDown className="w-4 h-4 text-muted-foreground absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
    </span>
  );
}

export function Textarea({ className = '', width = 'full', error, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldProps) {
  const named = useFieldName(rest, error);
  return <textarea className={`${BASE} ${READ_ONLY} ${WIDTHS[width]} ${border(error)} py-2.5 resize-y ${className}`} {...rest} {...named} />;
}

/*
 * Fields drawn by their call site and named like the three above, by the
 * Field around them: for a surface whose frames draw their own fields (the
 * Vault's folder tree and editor), where Input's box would redraw them. They
 * add nothing to the look; what they bring is the name (board 14 of the
 * design review, item 4: those fields had only their placeholder).
 */
export function PlainInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const named = useFieldName(props);
  return <input {...props} {...named} />;
}

export function PlainSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const named = useFieldName(props);
  return <select {...props} {...named} />;
}

export function PlainTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  const named = useFieldName(props);
  return <textarea {...props} {...named} />;
}
