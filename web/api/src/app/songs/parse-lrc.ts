import type { LyricsLineRecord } from './song.types.js';

/** `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]` and the `[mm:ss:xx]` variant. */
const TIMESTAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
/** Enhanced-LRC word timing tags, e.g. `<00:12.34>`. */
const WORD_TAG = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;
const OFFSET = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i;
/**
 * Credit lines some sources time as lyrics ("Lyrics by：…", "作曲 : …").
 * They need a colon, so sung lines starting with "Music" are kept.
 */
const CREDIT =
  /^(?:lyrics|lyricist|words|written|writer|composed|composer|music|produced|producer|arranged|arranger|arrangement|mixed|mixing|mastered|mastering|recorded|作词|作詞|作曲|编曲|編曲|制作人|製作人|词|詞|曲)(?:\s+by)?\s*[:：]/i;

function fractionToMilliseconds(value: string | undefined): number {
  if (!value) return 0;
  return Number(value.padEnd(3, '0').slice(0, 3));
}

/**
 * Parses line-synchronized LRC into ordered lines.
 *
 * - Lines with only a timestamp are kept with empty text: they mark
 *   instrumental gaps where the previous line must stop being highlighted.
 * - `[offset:+/-ms]` shifts every timestamp (positive = lyrics appear earlier,
 *   per the LRC convention).
 * - Metadata tags, lines without timestamps and credit lines ("Produced
 *   by: …") are ignored; word-level tags are stripped from the display text.
 */
/** "Song (Explicit) - Artist", as some sources put before the lyrics. */
export const TITLE_HEADER = /^[^-–—]+\s[-–—]\s[^-–—]+$/;

export function parseLrc(input: string): LyricsLineRecord[] {
  const lines: Array<{ timestampMs: number; text: string; order: number }> = [];
  let offsetMs = 0;
  let order = 0;

  for (const rawLine of input.split(/\r?\n/)) {
    const offset = OFFSET.exec(rawLine);
    if (offset) {
      offsetMs = Number(offset[1]);
      continue;
    }
    const timestamps = [...rawLine.matchAll(TIMESTAMP)];
    if (timestamps.length === 0) continue;
    const text = rawLine
      .replace(TIMESTAMP, '')
      .replace(WORD_TAG, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (CREDIT.test(text)) continue;
    for (const match of timestamps) {
      const seconds = Number(match[2]);
      if (seconds > 59) continue;
      lines.push({
        timestampMs:
          Number(match[1]) * 60_000 +
          seconds * 1_000 +
          fractionToMilliseconds(match[3]),
        text,
        order: order++,
      });
    }
  }

  const sorted = lines
    .map((line) => ({
      ...line,
      timestampMs: Math.max(0, line.timestampMs - offsetMs),
    }))
    .sort((a, b) => a.timestampMs - b.timestampMs || a.order - b.order);
  // A "Title - Artist" header timed at 0:00 is not sung.
  if (sorted[0]?.timestampMs === 0 && TITLE_HEADER.test(sorted[0].text))
    sorted.shift();
  // Leading/trailing gap markers carry no information.
  while (sorted.length > 0 && sorted[0].text === '') sorted.shift();
  while (sorted.length > 0 && sorted[sorted.length - 1].text === '')
    sorted.pop();
  // Collapse consecutive gap markers.
  const result = sorted.filter(
    (line, index) => line.text !== '' || sorted[index - 1]?.text !== '',
  );
  return result.map(({ timestampMs, text }, position) => ({
    position,
    timestampMs,
    text,
  }));
}
