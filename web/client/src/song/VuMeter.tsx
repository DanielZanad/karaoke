import { useEffect, useRef } from 'react';
import { needleStep, VU_MARKS, VU_REST, vuAngle } from './vu';

const CENTER = { x: 90, y: 128 };
const RADIUS = 88;

function point(angle: number, radius: number): [number, number] {
  const radians = (angle * Math.PI) / 180;
  return [CENTER.x + Math.sin(radians) * radius, CENTER.y - Math.cos(radians) * radius];
}
const at = (angle: number, radius: number) => point(angle, radius).map((value) => value.toFixed(2)).join(' ');
const arc = (from: number, to: number) => `M${at(from, RADIUS)}A${RADIUS} ${RADIUS} 0 0 1 ${at(to, RADIUS)}`;
const ticks = (marks: ReadonlyArray<{ angle: number }>) => marks.map(({ angle }) => `M${at(angle, RADIUS)}L${at(angle, RADIUS + 8)}`).join('');
const ZERO = 14;

/** One channel of the deck's stereo meter. The needle moves without re-rendering React. */
export function VuMeter({ channel, read }: { channel: 'L' | 'R'; read: () => number }) {
  const needle = useRef<SVGLineElement>(null);
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let angle = VU_REST;
    let before = performance.now();
    const tick = (now: number) => {
      const next = needleStep(angle, vuAngle(read()), now - before, calm.matches);
      before = now;
      if (next !== angle) needle.current?.setAttribute('transform', `rotate(${next.toFixed(2)} ${CENTER.x} ${CENTER.y})`);
      angle = next;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [read]);

  return (
    <svg className="k-vu" viewBox="0 0 180 104" aria-hidden>
      <path className="k-vu__scale" d={arc(-48, ZERO) + ticks(VU_MARKS.filter((mark) => mark.vu < 0))} />
      <path className="k-vu__red" d={arc(ZERO, 44)} />
      <path className="k-vu__red k-vu__red--ticks" d={ticks(VU_MARKS.filter((mark) => mark.vu >= 0))} />
      {VU_MARKS.map(({ label, angle, vu }) => {
        const [x, y] = point(angle, RADIUS + 18);
        return (
          <text key={label} className="k-vu__mark" data-red={vu >= 0 || undefined} x={x} y={y + 2.5}>
            {label}
          </text>
        );
      })}
      {/* On the right, where the resting needle doesn't cover it. */}
      <text className="k-vu__name" x={138} y={84}>VU</text>
      <text className="k-vu__channel" x={160} y={84}>{channel}</text>
      <line ref={needle} className="k-vu__needle" x1={CENTER.x} y1={98} x2={CENTER.x} y2={28} transform={`rotate(${VU_REST} ${CENTER.x} ${CENTER.y})`} />
      <rect className="k-vu__pivot" x={1} y={90} width={178} height={14} />
    </svg>
  );
}
