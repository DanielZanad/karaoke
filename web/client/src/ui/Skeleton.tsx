import type { CSSProperties, ReactNode } from 'react';
import { cx } from './cx';
import './Skeleton.css';

type Size = number | string;

/** A grey shape where something is about to appear. */
export function Skeleton({ width = '100%', height, radius, soft = false, style }: { width?: Size; height: Size; radius?: Size; /** For whole panels: as quiet as a real card. */ soft?: boolean; style?: CSSProperties }) {
  return <span className="k-skeleton" data-soft={soft || undefined} style={{ width, height, borderRadius: radius, ...style }} />;
}

// Uneven, like real titles; fixed, so the shapes don't change while waiting.
const WIDTHS = [46, 62, 38, 55, 44, 67];

/** List rows: a picture, two lines of text and something at the end. */
export function SkeletonRows({ count = 5, art = 44, artHeight = art, end = 72 }: { count?: number; art?: number; artHeight?: number; end?: number }) {
  return (
    <span className="k-skeleton-rows">
      {Array.from({ length: count }, (_, index) => (
        <span key={index}>
          <Skeleton width={art} height={artHeight} />
          <span>
            <Skeleton width={`${WIDTHS[index % WIDTHS.length]}%`} height={14} />
            <Skeleton width={`${WIDTHS[(index + 2) % WIDTHS.length] / 2}%`} height={11} />
          </span>
          <Skeleton width={end} height={22} />
        </span>
      ))}
    </span>
  );
}

/** Wraps skeletons: says what is loading to screen readers, and hides the shapes from them. */
export function Loading({ label, page = false, className, children }: { label: string; /** The whole page waits: the label is its heading. */ page?: boolean; className?: string; children: ReactNode }) {
  const Label = page ? 'h1' : 'span';
  return (
    <div className={cx('k-loading', className)} role="status">
      <Label className="k-visually-hidden">{label}</Label>
      <div aria-hidden style={{ display: 'contents' }}>{children}</div>
    </div>
  );
}
