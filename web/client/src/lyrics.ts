export interface LyricsLine {
  position: number;
  timestampMs: number;
  text: string;
}

/**
 * Index of the line being sung at `positionMs`, or -1 before the first line.
 * Lines are sorted by timestamp; empty lines mark instrumental gaps and are
 * returned as active so the previous line stops highlighting.
 */
export function activeLineIndex(lines: readonly LyricsLine[], positionMs: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].timestampMs <= positionMs) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Lines shifted by the song's timing offset (positive = shown later). */
export function applyOffset(lines: readonly LyricsLine[], offsetMs: number): LyricsLine[] {
  if (!offsetMs) return [...lines];
  return lines.map((line) => ({ ...line, timestampMs: Math.max(0, line.timestampMs + offsetMs) }));
}

/**
 * Offset that makes the first sung line start at `positionMs` (the moment the
 * user taps "first line starts now"). Null without sung lines.
 */
export function offsetForFirstLine(lines: readonly LyricsLine[], positionMs: number): number | null {
  // Lyrics saved before the API dropped "Title - Artist" headers may still have one at 0:00.
  const first = lines.find(
    (line) => line.text.trim() !== '' && !(line.timestampMs === 0 && /^[^-–—]+\s[-–—]\s[^-–—]+$/.test(line.text)),
  );
  if (!first) return null;
  return Math.round((positionMs - first.timestampMs) / 10) * 10;
}

/** "+4.8 s", "−0.5 s", "0 s". */
export function formatOffset(offsetMs: number): string {
  if (offsetMs === 0) return '0 s';
  const seconds = (Math.abs(offsetMs) / 1000).toFixed(Math.abs(offsetMs) % 1000 === 0 ? 0 : 1);
  return `${offsetMs > 0 ? '+' : '−'}${seconds} s`;
}

/** How a lyrics version's length compares with the song's audio. */
export function lengthMatch(candidateSeconds: number | null, songDurationMs: number | null): string | null {
  if (candidateSeconds === null || songDurationMs === null) return null;
  const delta = Math.round(candidateSeconds - songDurationMs / 1000);
  if (Math.abs(delta) <= 2) return 'same length';
  return delta > 0 ? `${delta} s longer` : `${-delta} s shorter`;
}
