/**
 * The deck's waveform, computed in the browser while the instrumental streams
 * in. The worker writes 16-bit PCM WAV files, so the samples can be read
 * directly: decoding a whole song would hold over 100 MB in memory.
 */

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Reads a WAV file in pieces and measures how loud each of `bars` equal parts is. */
export class WavLoudness {
  private pending: Uint8Array = new Uint8Array(0);
  private format: { blockAlign: number; dataBytes: number } | null = null;
  private read = 0;
  private readonly sums: Float64Array;
  private readonly counts: Uint32Array;

  constructor(
    private readonly bars: number,
    /** The whole file's size, for files whose header doesn't say. */
    private readonly fileBytes: number,
  ) {
    this.sums = new Float64Array(bars);
    this.counts = new Uint32Array(bars);
  }

  /** Throws when the file isn't 16-bit PCM WAV. */
  push(chunk: Uint8Array): void {
    let bytes = join(this.pending, chunk);
    if (!this.format) {
      const start = this.header(bytes);
      if (start === null) {
        this.pending = bytes;
        return;
      }
      bytes = bytes.subarray(start);
    }
    const { blockAlign, dataBytes } = this.format!;
    const usable = Math.min(bytes.length - (bytes.length % blockAlign), dataBytes - this.read);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // One frame in four is plenty for a bar that covers a second or more.
    for (let at = 0; at + blockAlign <= usable; at += blockAlign * 4) {
      const bar = Math.min(this.bars - 1, Math.floor(((this.read + at) / dataBytes) * this.bars));
      const sample = view.getInt16(at, true) / 32768;
      this.sums[bar] += sample * sample;
      this.counts[bar] += 1;
    }
    this.read += Math.max(0, usable);
    this.pending = bytes.slice(Math.max(0, usable));
  }

  /** Loudness of each part from 0 to 1, where 1 is the loudest part of this song. */
  result(): number[] {
    const levels = Array.from(this.sums, (sum, bar) => (this.counts[bar] ? Math.sqrt(sum / this.counts[bar]) : 0));
    const loudest = Math.max(...levels);
    return loudest > 0 ? levels.map((level) => level / loudest) : levels;
  }

  /** Where the samples start, or null while the header is incomplete. */
  private header(bytes: Uint8Array): number | null {
    if (bytes.length < 12) return null;
    if (ascii(bytes, 0) !== 'RIFF' || ascii(bytes, 8) !== 'WAVE') throw new Error('Not a WAV file');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let blockAlign = 0;
    for (let at = 12; at + 8 <= bytes.length; ) {
      const name = ascii(bytes, at);
      const size = view.getUint32(at + 4, true);
      if (name === 'data') {
        if (!blockAlign) throw new Error('WAV data before its format');
        const available = this.fileBytes - at - 8;
        // Streamed WAVs may announce 0 or 4 GB; the file's own size is right then.
        const dataBytes = size > 0 && size <= available ? size : available;
        this.format = { blockAlign, dataBytes: Math.max(blockAlign, dataBytes) };
        return at + 8;
      }
      if (at + 8 + size > bytes.length) return null;
      if (name === 'fmt ') {
        const isPcm = [1, 0xfffe].includes(view.getUint16(at + 8, true));
        if (!isPcm || view.getUint16(at + 22, true) !== 16) throw new Error('Not 16-bit PCM');
        blockAlign = view.getUint16(at + 20, true);
      }
      at += 8 + size + (size % 2);
    }
    return null;
  }
}

/** Loudness of a WAV file's parts, or null when it can't be read as one. */
export async function loadWaveform(url: string, bars: number, signal: AbortSignal): Promise<number[] | null> {
  const response = await fetch(url, { signal });
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || !response.body || !size) return null;
  const loudness = new WavLoudness(bars, size);
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return loudness.result();
      loudness.push(value);
    }
  } catch (caught) {
    void reader.cancel().catch(() => undefined);
    if (signal.aborted) throw caught;
    return null;
  }
}

/** The bars as one SVG path, in a box of `bars.length` × 1 centred on the middle line. */
export function waveformPath(levels: readonly number[]): string {
  return levels
    .map((level, index) => {
      const height = Math.max(0.12, Math.min(1, level));
      const top = (0.5 - height / 2).toFixed(3);
      return `M${index + 0.12} ${top}h0.76v${height.toFixed(3)}h-0.76z`;
    })
    .join('');
}
