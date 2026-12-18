import { useEffect, useRef } from 'react';
import { cx } from './cx';
import { meterSegments, type SegmentColor } from './logic';
import './LevelMeter.css';

type LevelMeterProps = {
  /** Accessible description, like "Bia's microphone level". */
  label: string;
  /** A fixed level from 0 to 1. */
  level?: number;
  /** A live level from 0 to 1, read every animation frame without re-rendering React. */
  read?: () => number;
  segments?: number;
  className?: string;
};

/** Segmented level meter (green, then amber and red near the top). */
export function LevelMeter({ label, level = 0, read, segments = 24, className }: LevelMeterProps) {
  const root = useRef<HTMLSpanElement>(null);
  const reader = useRef(read);
  reader.current = read;
  const live = Boolean(read);

  useEffect(() => {
    if (!live) return;
    let frame = 0;
    let smoothed = 0;
    let shown: SegmentColor[] = [];
    const tick = () => {
      smoothed = Math.max(reader.current?.() ?? 0, smoothed * 0.85);
      const next = meterSegments(smoothed, segments);
      const cells = root.current?.children;
      if (cells)
        next.forEach((color, index) => {
          if (shown[index] !== color) cells[index]?.setAttribute('data-color', color);
        });
      shown = next;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [live, segments]);

  const initial = meterSegments(live ? 0 : level, segments);
  return (
    <span
      ref={root}
      className={cx('k-meter', className)}
      {...(live
        ? { role: 'img', 'aria-label': label }
        : { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(level * 100) })}
    >
      {initial.map((color, index) => (
        <span key={index} className="k-meter__segment" data-color={color} />
      ))}
    </span>
  );
}
