import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';
import './Toggle.css';

type ToggleProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'children'> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name, when no visible label points at the switch with `aria-labelledby`. */
  label?: string;
};

/** On/off switch (`role="switch"`). */
export function Toggle({ checked, onCheckedChange, label, className, type = 'button', ...rest }: ToggleProps) {
  return (
    <button
      type={type}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cx('k-toggle', className)}
      onClick={() => onCheckedChange(!checked)}
      {...rest}
    >
      <span className="k-toggle__knob" aria-hidden />
    </button>
  );
}
