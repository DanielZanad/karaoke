import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import { clock } from '../shell/format';
import { cueTime } from '../song/song';
import type { EditorLine } from './editor';
import { followWindow, gridTimes, WINDOW_MS, windowMarkers } from './timeline';

/** Pointer travel that turns a click on a marker into a drag. */
const DRAG_PX = 3;

const wholeSeconds = (ms: number) => clock(ms / 1000).padStart(5, '0');

type TimelineProps = {
  player: AudioPlayer;
  lines: EditorLine[];
  problems: ReadonlyMap<number, number>;
  selected: number;
  onSelect: (index: number) => void;
  onMove: (index: number, ms: number) => void;
};

const Ticks = memo(function Ticks({ lines, problems, selected, totalMs }: Pick<TimelineProps, 'lines' | 'problems' | 'selected'> & { totalMs: number }) {
  return lines.map((line, index) =>
    line.timestampMs === null ? null : (
      <span
        key={line.key}
        className="k-overview__tick"
        data-state={problems.has(index) ? 'problem' : index === selected ? 'selected' : undefined}
        style={{ left: `${(line.timestampMs / totalMs) * 100}%` }}
      />
    ),
  );
});

/** Milliseconds per pixel, and the time under the pointer. */
function scale(strip: HTMLElement, spanMs: number, clientX: number): { perPx: number; ms: number } {
  const box = strip.getBoundingClientRect();
  const perPx = spanMs / Math.max(1, box.width);
  return { perPx, ms: (clientX - box.left) * perPx };
}

/**
 * The whole song, and half a minute of it to drag lines in. Both are for the
 * mouse: the line list and the shortcuts do the same from the keyboard.
 */
export function Timelines({ player, lines, problems, selected, onSelect, onMove }: TimelineProps) {
  const { position, duration } = usePlayerState(player);
  const positionMs = position * 1000;
  const lastMs = useMemo(() => lines.reduce((last, line) => Math.max(last, line.timestampMs ?? 0), 0), [lines]);
  const totalMs = Math.max(duration * 1000, lastMs, 1);
  const selectedMs = lines[selected]?.timestampMs ?? null;

  const [startMs, setStartMs] = useState(0);
  const [drag, setDrag] = useState<{ index: number; fromX: number; fromMs: number; ms: number; moved: boolean } | null>(null);
  const dragging = useRef(false);
  dragging.current = drag !== null;
  useEffect(() => {
    if (!dragging.current) setStartMs((start) => followWindow(start, positionMs));
  }, [positionMs]);
  // Selecting a line elsewhere shows it, unless that would lose the playhead.
  useEffect(() => {
    if (selectedMs !== null && !player.getState().playing) setStartMs((start) => followWindow(start, selectedMs));
  }, [player, selected, selectedMs]);

  const markers = useMemo(() => windowMarkers(lines, startMs), [lines, startMs]);
  const scrub = (event: PointerEvent<HTMLElement>) => player.seek(scale(event.currentTarget, totalMs, event.clientX).ms / 1000);
  const percent = (ms: number) => `${((ms - startMs) / WINDOW_MS) * 100}%`;

  return (
    <div className="k-timelines" aria-hidden>
      <div className="k-timelines__head">
        <span className="k-micro">Whole song · {lines.length} {lines.length === 1 ? 'line' : 'lines'}</span>
        <span className="k-micro">Click to jump</span>
      </div>
      <div
        className="k-overview"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          scrub(event);
        }}
        onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && scrub(event)}
      >
        <span className="k-overview__window" style={{ left: `${(startMs / totalMs) * 100}%`, width: `${(WINDOW_MS / totalMs) * 100}%` }} />
        <Ticks lines={lines} problems={problems} selected={selected} totalMs={totalMs} />
        <span className="k-playhead" style={{ left: `${(positionMs / totalMs) * 100}%` }} />
      </div>

      <div className="k-timelines__head">
        <span className="k-micro">
          {wholeSeconds(startMs)} – {wholeSeconds(startMs + WINDOW_MS)} · Drag a line to move it{problems.size > 0 && ' · Red is out of order'}
        </span>
        <span className="k-micro k-timelines__selected">
          Selected line {selected + 1} · {drag?.moved ? cueTime(drag.ms) : selectedMs === null ? 'no time yet' : cueTime(selectedMs)}
        </span>
      </div>
      <div
        className="k-detail"
        onPointerDown={(event) => {
          if (event.button === 0) player.seek((startMs + scale(event.currentTarget, WINDOW_MS, event.clientX).ms) / 1000);
        }}
      >
        {gridTimes(startMs).map((ms) => (
          <span key={ms} className="k-detail__grid" style={{ left: percent(ms) }}>{wholeSeconds(ms)}</span>
        ))}
        {markers.map(({ index, line, ms, lane, left, width }) => {
          const moved = drag?.index === index && drag.moved;
          const shownMs = moved ? drag.ms : ms;
          return (
            <span
              key={line.key}
              className="k-marker"
              data-lane={lane}
              data-state={index === selected ? 'selected' : problems.has(index) ? 'problem' : undefined}
              data-dragging={moved || undefined}
              style={{ left: moved ? percent(shownMs) : `${left}%`, width: `max(2px, min(240px, ${width}% - 4px))` }}
              title={`${cueTime(ms)} ${line.text || '♪'}`}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                onSelect(index);
                setDrag({ index, fromX: event.clientX, fromMs: ms, ms, moved: false });
              }}
              onPointerMove={(event) => {
                if (drag?.index !== index) return;
                const dx = event.clientX - drag.fromX;
                if (!drag.moved && Math.abs(dx) < DRAG_PX) return;
                const { perPx } = scale(event.currentTarget.parentElement as HTMLElement, WINDOW_MS, event.clientX);
                setDrag({ ...drag, moved: true, ms: Math.max(0, Math.round(drag.fromMs + dx * perPx)) });
              }}
              onPointerUp={() => {
                if (drag?.index !== index) return;
                if (drag.moved) onMove(index, drag.ms);
                setDrag(null);
              }}
              onPointerCancel={() => setDrag(null)}
            >
              <span className="k-marker__chip">
                <span className="k-marker__time">{cueTime(shownMs)}</span>
                <span className="k-marker__text">{line.text || '♪'}</span>
              </span>
            </span>
          );
        })}
        {positionMs >= startMs && positionMs <= startMs + WINDOW_MS && <span className="k-playhead" style={{ left: percent(positionMs) }} />}
      </div>
    </div>
  );
}
