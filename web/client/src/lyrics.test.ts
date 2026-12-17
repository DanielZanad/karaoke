import { describe, expect, it } from 'vitest';
import { activeLineIndex, applyOffset, formatOffset, formatTime, lengthMatch, offsetForFirstLine } from './lyrics';

const lines = [
  { position: 0, timestampMs: 1_000, text: 'One' },
  { position: 1, timestampMs: 3_000, text: 'Two' },
  { position: 2, timestampMs: 5_000, text: '' },
  { position: 3, timestampMs: 9_000, text: 'Three' },
];

describe('activeLineIndex', () => {
  it('returns -1 before the first line and the latest started line after', () => {
    expect(activeLineIndex(lines, 0)).toBe(-1);
    expect(activeLineIndex(lines, 1_000)).toBe(0);
    expect(activeLineIndex(lines, 2_999)).toBe(0);
    expect(activeLineIndex(lines, 3_000)).toBe(1);
    expect(activeLineIndex(lines, 6_000)).toBe(2);
    expect(activeLineIndex(lines, 60_000)).toBe(3);
    expect(activeLineIndex([], 1_000)).toBe(-1);
  });
});

describe('formatTime', () => {
  it('formats seconds as m:ss', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.9)).toBe('1:05');
    expect(formatTime(Number.NaN)).toBe('0:00');
  });
});

describe('lyrics timing offset', () => {
  const lines = [
    { position: 0, timestampMs: 0, text: 'Song - Artist' },
    { position: 1, timestampMs: 1_060, text: 'First sung line' },
    { position: 2, timestampMs: 4_760, text: '' },
  ];

  it('shifts lines without going below zero', () => {
    expect(applyOffset(lines, 4_800).map((line) => line.timestampMs)).toEqual([4_800, 5_860, 9_560]);
    expect(applyOffset(lines, -2_000).map((line) => line.timestampMs)).toEqual([0, 0, 2_760]);
    expect(applyOffset(lines, 0)).toEqual(lines);
  });

  it('computes the offset from the tap on the first line', () => {
    // Vocals start at 5.83 s in the video; the lyrics say 1.06 s.
    expect(offsetForFirstLine(lines.slice(1), 5_834)).toBe(4_770);
    // The 0:00 "Song - Artist" header is skipped.
    expect(offsetForFirstLine(lines, 5_834)).toBe(4_770);
    expect(offsetForFirstLine([{ position: 0, timestampMs: 2_000, text: ' ' }], 5_000)).toBeNull();
  });

  it('formats offsets and length comparisons', () => {
    expect(formatOffset(4_800)).toBe('+4.8 s');
    expect(formatOffset(-500)).toBe('−0.5 s');
    expect(formatOffset(2_000)).toBe('+2 s');
    expect(formatOffset(0)).toBe('0 s');
    expect(lengthMatch(157, 157_000)).toBe('same length');
    expect(lengthMatch(162, 157_000)).toBe('5 s longer');
    expect(lengthMatch(150, 157_000)).toBe('7 s shorter');
    expect(lengthMatch(null, 157_000)).toBeNull();
  });
});
