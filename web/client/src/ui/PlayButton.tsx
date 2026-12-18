import { LoaderCircle, Pause, Play } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';
import './PlayButton.css';

type PlayButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  playing: boolean;
  loading?: boolean;
  /** 56 px by default; `small` is 44 px. */
  size?: 'default' | 'small';
  /** Accessible name; defaults to "Play" or "Pause". */
  label?: string;
};

/** The round solid-green button: the single main action of a screen. */
export function PlayButton({
  playing,
  loading = false,
  size = 'default',
  label,
  className,
  disabled,
  type = 'button',
  ...rest
}: PlayButtonProps) {
  const Icon = loading ? LoaderCircle : playing ? Pause : Play;
  const iconSize = size === 'small' ? 20 : 24;
  return (
    <button
      type={type}
      className={cx('k-play', size === 'small' && 'k-play--small', className)}
      aria-label={label ?? (playing ? 'Pause' : 'Play')}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      {...rest}
    >
      <Icon className={cx(loading && 'k-spin', !playing && !loading && 'k-play__triangle')} size={iconSize} aria-hidden />
    </button>
  );
}
