/**
 * Worker-side rules for the v1 callback protocol (see
 * packages/contracts/README.md). Shared by the Node acquisition worker; the
 * Rust audio worker implements the same table.
 */

/** The callback cannot apply anymore: acknowledge the message and stop. */
export const OBSOLETE_CALLBACK_CODES = new Set([
  'STALE_ATTEMPT',
  'TERMINAL_STATE',
  'UNKNOWN_JOB',
  'JOB_MISMATCH',
]);

export type CallbackOutcome =
  | { kind: 'ok' }
  /** Job was superseded or finished elsewhere: ack, do not report. */
  | { kind: 'obsolete'; errorCode: string }
  /** The API rejected our outputs: report FAILED, then ack. */
  | { kind: 'rejected'; errorCode: string; message: string }
  /** We sent an invalid body (worker bug): log and ack, retrying cannot help. */
  | { kind: 'invalid'; errorCode: string; message: string }
  /** Auth, server or network problem: keep the message pending. */
  | { kind: 'retry'; message: string };

export function classifyCallbackResponse(
  status: number,
  body: unknown,
): CallbackOutcome {
  if (status >= 200 && status < 300) return { kind: 'ok' };
  const errorCode =
    typeof body === 'object' && body !== null && 'errorCode' in body
      ? String((body as { errorCode: unknown }).errorCode)
      : '';
  const message =
    typeof body === 'object' && body !== null && 'message' in body
      ? String((body as { message: unknown }).message).slice(0, 500)
      : `HTTP ${status}`;
  if (OBSOLETE_CALLBACK_CODES.has(errorCode))
    return { kind: 'obsolete', errorCode };
  if (errorCode === 'INVALID_OUTPUT')
    return { kind: 'rejected', errorCode, message };
  if (status === 400)
    return { kind: 'invalid', errorCode: errorCode || 'BAD_REQUEST', message };
  return { kind: 'retry', message: `${status} ${errorCode} ${message}`.trim() };
}

export class CallbackOutcomeError extends Error {
  constructor(readonly outcome: Exclude<CallbackOutcome, { kind: 'ok' }>) {
    super(
      outcome.kind === 'obsolete'
        ? `Callback obsolete: ${outcome.errorCode}`
        : outcome.message,
    );
  }
}

/** A failure with a contract error code (see TRANSIENT_FAILURE_CODES in the API). */
export class JobFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const UNAVAILABLE_PATTERNS = [
  /video unavailable/i,
  /private video/i,
  /this video is not available/i,
  /has been removed/i,
  /members-only/i,
  /sign in to confirm your age/i,
  /copyright/i,
];

/** YouTube's bot check: it passes later, or with a signed-in browser's cookies. */
const SIGN_IN_PATTERN = /sign in to confirm you.{1,3}re not a bot/i;

/** yt-dlp's options for one video, written to stdout. */
export function ytDlpArguments(
  videoId: string,
  cookiesFile: string | null,
): string[] {
  return [
    '--no-playlist',
    '--no-progress',
    '--no-warnings',
    // YouTube needs a JavaScript runtime. yt-dlp enables only Deno by
    // default; this image has Node.
    '--js-runtimes',
    'node',
    ...(cookiesFile ? ['--cookies', cookiesFile] : []),
    '--format',
    'bestaudio/best',
    '--output',
    '-',
    `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
  ];
}

/** Maps yt-dlp/FFmpeg exit information to a contract failure code. */
export function classifyAcquisitionExit(input: {
  downloadCode: number | null;
  ffmpegCode: number | null;
  downloaderStderr: string;
  ffmpegStderr: string;
}): JobFailure {
  // When the download fails, FFmpeg only complains about its empty input, so
  // yt-dlp has the reason. The exception is FFmpeg stopping first, which
  // yt-dlp reports as a broken pipe.
  const downloaderFirst =
    input.downloadCode !== 0 && !/broken pipe/i.test(input.downloaderStderr);
  const detail = (
    (downloaderFirst
      ? input.downloaderStderr || input.ffmpegStderr
      : input.ffmpegStderr || input.downloaderStderr) ||
    'media acquisition failed'
  ).slice(-1500);
  if (input.downloadCode !== 0) {
    if (SIGN_IN_PATTERN.test(input.downloaderStderr))
      return new JobFailure(
        'YOUTUBE_SIGN_IN_REQUIRED',
        'YouTube asked this server to prove it is not a bot. Try again later, or add YouTube cookies to the server (see docs/self-hosting.md).',
      );
    if (
      UNAVAILABLE_PATTERNS.some((pattern) =>
        pattern.test(input.downloaderStderr),
      )
    )
      return new JobFailure(
        'VIDEO_UNAVAILABLE',
        `Video cannot be downloaded: ${detail}`,
      );
    return new JobFailure(
      'YOUTUBE_DOWNLOAD_FAILED',
      `yt-dlp exited with ${input.downloadCode}: ${detail}`,
    );
  }
  return new JobFailure(
    'AUDIO_CONVERSION_FAILED',
    `FFmpeg exited with ${input.ffmpegCode}: ${detail}`,
  );
}

export function parseStreamFields(fields: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2)
    result[fields[index]] = fields[index + 1];
  return result;
}
