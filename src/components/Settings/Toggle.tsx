interface ToggleProps {
  enabled: boolean;
  onChange: () => void;
  disabled?: boolean;
  /**
   * What the switch turns on, its name for assistive technology: the words of
   * its row, which are beside it and not its label. Required: 24 of the 29
   * switches had none and were read as "switch, on" (board 1 of the design
   * review, piece 9).
   */
  label: string;
}

/** Square switch, 46 by 26 with an 18 knob (`toggle` in `B · pieces`): the accent
 *  when on, the raised surface in the strong line when off. Disabled, it stays
 *  in the Tab order and says so (aria-disabled), and a press does nothing. */
export const Toggle = ({ enabled, onChange, disabled, label }: ToggleProps) => (
  <button
    type="button"
    role="switch"
    aria-checked={enabled}
    aria-label={label}
    aria-disabled={disabled || undefined}
    onClick={disabled ? undefined : onChange}
    className={`w-[46px] h-[26px] border transition-colors relative shrink-0 ${
      enabled ? 'bg-primary border-primary' : 'bg-secondary border-border-accent'
    } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
  >
    <span
      className={`block w-[18px] h-[18px] transition-all motion-reduce:transition-none absolute top-[3px] ${
        enabled ? 'bg-knob left-[23px]' : 'bg-text-muted left-[3px]'
      }`}
    />
  </button>
);
