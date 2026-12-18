import { describe, expect, it } from 'vitest';
import { hostMicProblem, parseHostMic } from './hostMic';

describe('parseHostMic', () => {
  it('reads what was saved', () => {
    expect(parseHostMic('{"deviceId":"usb","volume":1.2}')).toEqual({ deviceId: 'usb', volume: 1.2 });
    expect(parseHostMic('{"deviceId":null,"volume":0}')).toEqual({ deviceId: null, volume: 0 });
  });
  it('falls back to the default microphone and volume', () => {
    for (const raw of [null, '', 'oops', 'null', '[]', '{"deviceId":4,"volume":9}', '{"volume":"1"}'])
      expect(parseHostMic(raw)).toEqual({ deviceId: null, volume: 0.8 });
  });
});

describe('hostMicProblem', () => {
  it('says what to do', () => {
    expect(hostMicProblem(new DOMException('x', 'NotAllowedError'))).toContain('blocked');
    expect(hostMicProblem(new DOMException('x', 'NotFoundError'))).toContain('Connect one');
    expect(hostMicProblem(new DOMException('x', 'SecurityError'))).toContain('https://');
    expect(hostMicProblem(new Error('odd'))).toBe('The microphone could not be used: odd');
    expect(hostMicProblem(null)).toBe('The microphone could not be used.');
  });
});
