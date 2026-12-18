import { describe, expect, it } from 'vitest';
import { WavLoudness, waveformPath } from './waveform';

/** A stereo 16-bit WAV with an extra chunk before the samples, like FFmpeg writes. */
function wav(samples: number[], options: { bits?: number; dataSize?: number } = {}): Uint8Array {
  const data = samples.length * 4;
  const bytes = new Uint8Array(12 + 24 + 8 + 6 + 8 + data);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  text(0, 'RIFF');
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, options.bits ?? 16, true);
  text(36, 'LIST');
  view.setUint32(40, 5, true); // odd, so one padding byte follows
  text(50, 'data');
  view.setUint32(54, options.dataSize ?? data, true);
  samples.forEach((sample, i) => {
    view.setInt16(58 + i * 4, sample * 32767, true);
    view.setInt16(60 + i * 4, sample * 32767, true);
  });
  return bytes;
}

const quietThenLoud = [...Array(400).fill(0.25), ...Array(400).fill(-0.5)] as number[];

describe('WavLoudness', () => {
  it('measures each part against the loudest one', () => {
    const file = wav(quietThenLoud);
    const loudness = new WavLoudness(4, file.length);
    loudness.push(file);
    loudness.result().forEach((level, i) => expect(level).toBeCloseTo(i < 2 ? 0.5 : 1, 2));
  });

  it('gives the same answer however the download is split', () => {
    const file = wav(quietThenLoud);
    const loudness = new WavLoudness(4, file.length);
    for (let at = 0; at < file.length; at += 7) loudness.push(file.slice(at, at + 7));
    loudness.result().forEach((level, i) => expect(level).toBeCloseTo(i < 2 ? 0.5 : 1, 2));
  });

  it('uses the file size when the header does not know the length', () => {
    const file = wav(quietThenLoud, { dataSize: 0xffffffff });
    const loudness = new WavLoudness(2, file.length);
    loudness.push(file);
    expect(loudness.result()[0]).toBeCloseTo(0.5, 2);
    expect(loudness.result()[1]).toBe(1);
  });

  it('refuses other formats and stays flat for silence', () => {
    expect(() => new WavLoudness(2, 99).push(wav([0.1], { bits: 24 }))).toThrow('16-bit');
    expect(() => new WavLoudness(2, 99).push(new TextEncoder().encode('fLaC, not a wav file'))).toThrow('Not a WAV');
    const silent = wav(Array(40).fill(0) as number[]);
    const loudness = new WavLoudness(2, silent.length);
    loudness.push(silent);
    expect(loudness.result()).toEqual([0, 0]);
  });
});

describe('waveformPath', () => {
  it('draws one centred bar per part, never invisible', () => {
    expect(waveformPath([1, 0])).toBe('M0.12 0.000h0.76v1.000h-0.76zM1.12 0.440h0.76v0.120h-0.76z');
  });
});
