import { describe, expect, it } from 'vitest';
import { levelText, meterPosition, roundTripMs } from './meters';

describe('roundTripMs', () => {
  const pair = (id: string, seconds: number | undefined, rest = {}) => ({ id, type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: seconds, ...rest });
  it('reads the pair the transport selected', () => {
    expect(roundTripMs([pair('1', 0.2, { nominated: true }), pair('2', 0.038), { id: 't', type: 'transport', selectedCandidatePairId: '2' }])).toBeCloseTo(38);
  });
  it('falls back to the nominated pair that works', () => {
    expect(roundTripMs([pair('1', 0.2), pair('2', 0.3, { nominated: true, state: 'failed' }), pair('3', 0.041, { nominated: true })])).toBeCloseTo(41);
  });
  it('is unknown before the first measurement', () => {
    expect(roundTripMs([])).toBeNull();
    expect(roundTripMs([pair('1', undefined, { nominated: true })])).toBeNull();
  });
});

describe('meterPosition', () => {
  it('maps decibels to the meter', () => {
    expect([0, NaN, 0.001, 1, 2].map(meterPosition)).toEqual([0, 0, 0, 1, 1]);
    expect(meterPosition(10 ** (-24 / 20))).toBeCloseTo(0.5);
  });
});

describe('levelText', () => {
  it('says whether the voice is loud enough', () => {
    expect(levelText(0.25)).toEqual({ text: '−12 dB · good', tone: 'good' });
    expect([0, 0.001, 0.01, 0.9].map((rms) => levelText(rms).tone)).toEqual(['idle', 'idle', 'idle', 'loud']);
    expect(levelText(1).text).toBe('0 dB · too loud');
  });
});
