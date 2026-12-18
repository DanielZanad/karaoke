import { cx } from './cx';
import { avatarColors, initials } from './logic';
import './Avatar.css';

type AvatarProps = {
  name: string;
  /** Diameter in pixels (32 by default). */
  size?: number;
  /** Hidden from screen readers when the name is already written next to it. */
  decorative?: boolean;
  className?: string;
};

/** Initials in a coloured circle; the colour is stable for a name. */
export function Avatar({ name, size = 32, decorative = false, className }: AvatarProps) {
  const colors = avatarColors(name);
  return (
    <span
      className={cx('k-avatar', className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.375),
        background: colors.background,
        borderColor: colors.border,
        color: colors.color,
      }}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name })}
    >
      {initials(name)}
    </span>
  );
}
