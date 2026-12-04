interface ToggleProps {
  enabled: boolean;
  onChange: () => void;
  disabled?: boolean;
  /** What the switch turns on, for assistive technology: the words beside it are not its label. */
  label?: string;
}

/** Square switch, 46 by 26 with an 18 knob (`toggle` in `B · pieces`): the accent
 *  when on, the raised surface in the strong line when off. */
export const Toggle = ({ enabled, onChange, disabled, label }: ToggleProps) => (
  <button
    role="switch"
    aria-checked={enabled}
    aria-label={label}
    onClick={onChange}
    disabled={disabled}
    className={`w-[46px] h-[26px] border transition-colors relative shrink-0 ${
      enabled ? 'bg-primary border-primary' : 'bg-secondary border-border-accent'
    } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
  >
    <span
      className={`block w-[18px] h-[18px] transition-all absolute top-[3px] ${
        enabled ? 'bg-knob left-[23px]' : 'bg-text-muted left-[3px]'
      }`}
    />
  </button>
);
