import { describe, expect, it } from 'vitest';
import { needleStep, VU_MARKS, VU_MAX, VU_REST, vuAngle, vuLevel } from './vu';

describe('VU meter', () => {
  it('reads 0 VU at -14 dBFS', () => {
    const level = 10 ** (-14 / 20);
    expect(vuLevel([level, -level, level, -level])).toBeCloseTo(0, 5);
    expect(vuLevel([level * 2])).toBeCloseTo(6.02, 1);
    expect(vuLevel([0, 0])).toBe(-Infinity);
    expect(vuLevel([])).toBe(-Infinity);
  });

  it('points at the marks, and between them', () => {
    for (const mark of VU_MARKS) expect(vuAngle(mark.vu)).toBeCloseTo(mark.angle, 5);
    expect(vuAngle(-2)).toBeCloseTo(1, 5);
  });

  it('stays inside its case', () => {
    expect(vuAngle(-Infinity)).toBe(VU_REST);
    expect(vuAngle(-90)).toBe(VU_REST);
    expect(vuAngle(-30)).toBeCloseTo(-50, 5);
    expect(vuAngle(40)).toBe(VU_MAX);
  });

  it('settles in about 300 ms, slower with reduced motion', () => {
    let angle = 0;
    for (let frame = 0; frame < 19; frame += 1) angle = needleStep(angle, 10, 16);
    expect(angle).toBeGreaterThan(9.8);
    expect(needleStep(0, 10, 300, true)).toBeLessThan(5);
    expect(needleStep(9.99, 10, 16)).toBe(10);
  });
});
