import { describe, expect, it } from 'vitest';
import { followWindow, gridTimes, windowMarkers } from './timeline';

const lines = (...times: Array<number | null>) => times.map((timestampMs, key) => ({ key, timestampMs, text: `line ${key}` }));

describe('followWindow', () => {
  it('stays while the time is inside, and moves on before the edge', () => {
    expect(followWindow(60_000, 72_400)).toBe(60_000);
    expect(followWindow(60_000, 88_000)).toBe(60_000);
    expect(followWindow(60_000, 88_100)).toBe(80_000);
  });

  it('jumps back, never before the start of the song', () => {
    expect(followWindow(60_000, 41_000)).toBe(35_000);
    expect(followWindow(60_000, 1_000)).toBe(0);
  });
});

it('draws the grid every five seconds', () => {
  expect(gridTimes(60_000)).toEqual([60_000, 65_000, 70_000, 75_000, 80_000, 85_000]);
});

describe('windowMarkers', () => {
  it('starts with the line being sung and alternates rows', () => {
    const markers = windowMarkers(lines(10_000, 58_200, 63_900, 69_600, 95_000), 60_000);
    expect(markers.map(({ index, lane, left }) => [index, lane, left])).toEqual([
      [1, 1, 0],
      [2, 0, 13],
      [3, 1, 32],
    ]);
  });

  it('gives each marker the room until the next one on its row', () => {
    const [a, b, c] = windowMarkers(lines(0, 3_000, 9_000), 0);
    expect([a.width, b.width, c.width]).toEqual([30, 90, 70]);
  });

  it('orders by time, not by position, and skips untimed lines', () => {
    expect(windowMarkers(lines(9_000, null, 3_000), 0).map((marker) => marker.index)).toEqual([2, 0]);
    expect(windowMarkers(lines(null), 0)).toEqual([]);
  });

  it('shows the last line after the lyrics end', () => {
    expect(windowMarkers(lines(1_000, 2_000), 60_000).map((marker) => marker.index)).toEqual([1]);
  });
});
