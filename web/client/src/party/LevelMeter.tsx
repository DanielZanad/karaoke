import { useEffect, useRef } from 'react';

/** Animated input level bar; reads `level()` every frame without re-rendering React. */
export function LevelMeter({ level, label }: { level: () => number; label: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  const read = useRef(level);
  read.current = level;
  useEffect(() => {
    let frame = 0;
    let smoothed = 0;
    const tick = () => {
      smoothed = Math.max(read.current(), smoothed * 0.85);
      if (bar.current) bar.current.style.transform = `scaleX(${smoothed.toFixed(3)})`;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span className="meter" role="img" aria-label={label}>
      <span ref={bar} />
    </span>
  );
}
