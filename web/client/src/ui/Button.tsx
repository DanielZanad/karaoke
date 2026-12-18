import { LoaderCircle, type LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';
import './Button.css';

export type ButtonTone = 'primary' | 'secondary' | 'ghost' | 'danger';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: ButtonTone;
  icon?: LucideIcon;
  /** Shows a spinner and blocks clicks while keeping the tone's colours. */
  loading?: boolean;
  /** Toggled on (the design's "active" state); sets `aria-pressed`. */
  pressed?: boolean;
  /** Takes the full width of its container. */
  block?: boolean;
};

/** Text button in four tones. Solid green is reserved for PlayButton. */
export function Button({
  tone = 'secondary',
  icon: Icon,
  loading = false,
  pressed,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('k-btn', `k-btn--${tone}`, block && 'k-btn--block', className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="k-btn__icon k-spin" size={16} aria-hidden />
      ) : (
        Icon && <Icon className="k-btn__icon" size={16} aria-hidden />
      )}
      <span className="k-btn__label">{children}</span>
    </button>
  );
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  icon: LucideIcon;
  /** Accessible name; also shown as a tooltip. */
  label: string;
  tone?: Exclude<ButtonTone, 'danger'>;
  pressed?: boolean;
  loading?: boolean;
};

/** Square 36 px button with only an icon. */
export function IconButton({
  icon: Icon,
  label,
  tone = 'ghost',
  pressed,
  loading = false,
  className,
  disabled,
  type = 'button',
  title,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cx('k-btn', `k-btn--${tone}`, 'k-btn--icon', className)}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <LoaderCircle className="k-spin" size={18} aria-hidden /> : <Icon size={18} aria-hidden />}
    </button>
  );
}
