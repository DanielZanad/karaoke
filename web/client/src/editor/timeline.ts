/** Geometry of the editor's timelines. */
import type { EditorLine } from './editor';

/** The zoomed timeline shows this much of the song. */
export const WINDOW_MS = 30_000;
export const GRID_MS = 5_000;
/** The window moves on before the playhead touches its edge. */
const EDGE_MS = 2_000;

/** Where the zoomed timeline starts, so that `ms` shows with a little before it. */
export function followWindow(startMs: number, ms: number): number {
  if (ms >= startMs && ms <= startMs + WINDOW_MS - EDGE_MS) return startMs;
  return Math.max(0, Math.floor(ms / GRID_MS) * GRID_MS - GRID_MS);
}

export const gridTimes = (startMs: number): number[] =>
  Array.from({ length: WINDOW_MS / GRID_MS }, (_, index) => startMs + index * GRID_MS);

export interface Marker {
  index: number;
  line: EditorLine;
  ms: number;
  /** Neighbours in time take turns on two rows, so their texts don't collide. */
  lane: 0 | 1;
  /** Percent of the window. */
  left: number;
  /** Room until the next marker of the same row. */
  width: number;
}

/**
 * The timed lines in the window, in time order, led by the line that is still
 * being sung when the window starts.
 */
export function windowMarkers(lines: readonly EditorLine[], startMs: number): Marker[] {
  const endMs = startMs + WINDOW_MS;
  const percent = (ms: number) => ((ms - startMs) / WINDOW_MS) * 100;
  const timed = lines
    .flatMap((line, index) => (line.timestampMs === null ? [] : [{ line, index, ms: line.timestampMs }]))
    .sort((a, b) => a.ms - b.ms || a.index - b.index);
  const first = timed.findIndex(({ ms }) => ms >= startMs);
  const from = Math.max(0, (first < 0 ? timed.length : first) - 1);
  return timed.slice(from).flatMap(({ line, index, ms }, offset) => {
    if (ms >= endMs) return [];
    const order = from + offset;
    const left = percent(Math.max(ms, startMs));
    const right = percent(Math.min(timed[order + 2]?.ms ?? endMs, endMs));
    return [{ index, line, ms, lane: (order % 2) as 0 | 1, left, width: Math.max(0, right - left) }];
  });
}
