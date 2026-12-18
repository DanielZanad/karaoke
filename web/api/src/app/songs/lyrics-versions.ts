import { createHash } from 'node:crypto';
import { InvalidLyricsRequestError } from './song.errors.js';
import type { LyricsStatus, LyricsVersionLine } from './song.types.js';
import { lrcTime } from './transcript.js';

/** Provider name of lyrics saved from the editor. */
export const EDIT_PROVIDER = 'EDIT';
export const MAX_EDITED_LINES = 1_000;
export const MAX_LINE_TEXT = 500;
export const MAX_LINE_TIMESTAMP_MS = 24 * 3600 * 1000;
export const MAX_VERSION_NOTE = 200;

/**
 * Identifies lyrics content: the same provider entry, transcript or edit
 * saved twice gets one version (re-selecting it activates the old one).
 */
export function lyricsChecksum(input: {
  provider: string;
  providerId: string | null;
  status: LyricsStatus;
  plainLyrics: string | null;
  lines: readonly LyricsVersionLine[];
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.provider,
        input.providerId,
        input.status,
        input.plainLyrics,
        input.lines.map((line) => [line.timestampMs, line.text]),
      ]),
    )
    .digest('hex');
}

/** LRC text for timed lines, stored with the version like provider lyrics. */
export function linesToLrc(lines: readonly LyricsVersionLine[]): string {
  return lines
    .map((line) => `${lrcTime(line.timestampMs)}${line.text}`)
    .join('\n');
}

/**
 * Validates lines sent by the editor and returns them in time order (lines
 * with equal times keep their order). Empty text is allowed: LRC uses it
 * for instrumental breaks.
 */
export function parseEditedLines(value: unknown): LyricsVersionLine[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new InvalidLyricsRequestError('lines must be a non-empty array');
  if (value.length > MAX_EDITED_LINES)
    throw new InvalidLyricsRequestError(
      `lyrics can have at most ${MAX_EDITED_LINES} lines`,
    );
  const lines = value.map((line: unknown, index): LyricsVersionLine => {
    const { timestampMs, text } = (line ?? {}) as Record<string, unknown>;
    if (
      typeof timestampMs !== 'number' ||
      !Number.isInteger(timestampMs) ||
      timestampMs < 0 ||
      timestampMs > MAX_LINE_TIMESTAMP_MS
    )
      throw new InvalidLyricsRequestError(
        `lines[${index}].timestampMs must be a whole number of milliseconds within 24 hours`,
      );
    if (typeof text !== 'string')
      throw new InvalidLyricsRequestError(`lines[${index}].text must be text`);
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length > MAX_LINE_TEXT)
      throw new InvalidLyricsRequestError(
        `lines[${index}].text is longer than ${MAX_LINE_TEXT} characters`,
      );
    return { timestampMs, text: cleaned };
  });
  if (!lines.some((line) => line.text !== ''))
    throw new InvalidLyricsRequestError('the lyrics have no text');
  return lines
    .map((line, index) => ({ line, index }))
    .sort(
      (a, b) => a.line.timestampMs - b.line.timestampMs || a.index - b.index,
    )
    .map(({ line }) => line);
}

export function parseVersionNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string')
    throw new InvalidLyricsRequestError('note must be text');
  const note = value.replace(/\s+/g, ' ').trim();
  if (note.length > MAX_VERSION_NOTE)
    throw new InvalidLyricsRequestError(
      `note is longer than ${MAX_VERSION_NOTE} characters`,
    );
  return note || null;
}
