import type { LucideIcon } from 'lucide-react';
import type { AnchorHTMLAttributes } from 'react';
import { cx } from './cx';
import './NavItem.css';

type NavItemProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  icon: LucideIcon;
  label: string;
  count?: number | string;
  /** The current page; sets `aria-current="page"`. */
  selected?: boolean;
};

/** Sidebar link with an icon, a label and an optional count. */
export function NavItem({ icon: Icon, label, count, selected = false, className, ...rest }: NavItemProps) {
  return (
    <a className={cx('k-nav', className)} aria-current={selected ? 'page' : undefined} {...rest}>
      <Icon className="k-nav__icon" size={20} aria-hidden />
      <span className="k-nav__label">{label}</span>
      {count !== undefined && <span className="k-nav__count">{count}</span>}
    </a>
  );
}
