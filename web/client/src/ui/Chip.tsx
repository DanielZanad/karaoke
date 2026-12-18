import { Check } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';
import './Chip.css';

type ChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-pressed'> & {
  selected: boolean;
  /** `micro` is the small monospace chip used for status counts. */
  size?: 'default' | 'micro';
};

/** Filter chip: one of a group of choices, pressed when it applies. */
export function Chip({ selected, size = 'default', className, children, type = 'button', ...rest }: ChipProps) {
  return (
    <button type={type} aria-pressed={selected} className={cx('k-chip', size === 'micro' && 'k-chip--micro', className)} {...rest}>
      {selected && size === 'default' && <Check size={14} aria-hidden />}
      {children}
    </button>
  );
}
