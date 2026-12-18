import type { TranscriptDocument, TranscriptLine } from './song.types.js';

/** Id under which a song's transcript is offered among lyrics options. */
export const TRANSCRIPT_CANDIDATE_ID = 'transcript';
/** `Lyrics.provider` for lyrics taken from the vocal transcript. */
export const TRANSCRIPT_PROVIDER = 'TRANSCRIPT';
/** Larger transcript files are rejected (2,000 lines of 300 characters fit). */
export const MAX_TRANSCRIPT_BYTES = 1_048_576;

const MAX_LINES = 2000;
const MAX_LINE_CHARS = 300;
const MAX_START_MS = 86_400_000;

/**
 * Validates a transcript.v1 document (packages/contracts). Returns null when
 * it does not match, so a bad worker output fails the job instead of
 * storing junk.
 */
export function parseTranscript(value: unknown): TranscriptDocument | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return null;
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (
    keys.some(
      (key) => !['contractVersion', 'language', 'model', 'lines'].includes(key),
    ) ||
    body.contractVersion !== 1 ||
    !(
      body.language === null ||
      (typeof body.language === 'string' && body.language.length <= 20)
    ) ||
    typeof body.model !== 'string' ||
    !body.model ||
    body.model.length > 50 ||
    !Array.isArray(body.lines) ||
    body.lines.length > MAX_LINES
  )
    return null;
  const lines: TranscriptLine[] = [];
  for (const line of body.lines as unknown[]) {
    if (typeof line !== 'object' || line === null) return null;
    const { startMs, text, ...rest } = line as Record<string, unknown>;
    if (
      Object.keys(rest).length > 0 ||
      !Number.isSafeInteger(startMs) ||
      (startMs as number) < 0 ||
      (startMs as number) > MAX_START_MS ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > MAX_LINE_CHARS
    )
      return null;
    lines.push({ startMs: startMs as number, text: text.trim() });
  }
  lines.sort((a, b) => a.startMs - b.startMs);
  return {
    language: (body.language as string | null) || null,
    model: body.model,
    lines,
  };
}

export function lrcTime(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const hundredths = Math.floor((ms % 1000) / 10);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `[${pad(minutes)}:${pad(seconds)}.${pad(hundredths)}]`;
}

/** The transcript as LRC text, stored like provider lyrics. */
export function transcriptToLrc(lines: readonly TranscriptLine[]): string {
  return lines.map((line) => `${lrcTime(line.startMs)}${line.text}`).join('\n');
}
