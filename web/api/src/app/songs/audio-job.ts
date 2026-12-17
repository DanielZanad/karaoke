import type {
  AudioProcessingJobV1,
  ProcessingJobContext,
} from './song.ports.js';

/**
 * Worker failure codes that may succeed on another attempt. Input and FFmpeg
 * decoding failures are deterministic and are never retried automatically.
 */
export const TRANSIENT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'DEMUCS_FAILED',
  'OUTPUT_STORAGE_FAILED',
  'QUEUE_UNAVAILABLE',
  'STALLED',
  'YOUTUBE_DOWNLOAD_FAILED',
  'ACQUISITION_TIMEOUT',
  'TRANSCRIPTION_FAILED',
]);

export function processingOutputPrefix(
  songId: string,
  jobId: string,
  attempt: number,
): string {
  return `processed/${songId}/${jobId}/attempt-${attempt}/`;
}

export function youtubeStorageKey(videoId: string, attempt: number): string {
  return `original/youtube/${videoId}/attempt-${attempt}/source.flac`;
}

/**
 * Builds the versioned `karaoke:audio:jobs:v1` payload for the current
 * attempt: `remove-vocals` for separations, `transcribe-vocals` for
 * transcriptions of a separated vocals track.
 */
export function buildAudioJob({
  job,
  song,
  inputAsset,
}: ProcessingJobContext): AudioProcessingJobV1 {
  if (!inputAsset.checksum)
    throw new Error(`Input asset ${inputAsset.id} has no checksum`);
  const prefix = processingOutputPrefix(song.id, job.id, job.attempt);
  const transcription = job.kind === 'TRANSCRIPTION';
  return {
    contractVersion: 1,
    jobId: job.id,
    songId: song.id,
    mode: transcription ? 'transcribe-vocals' : 'remove-vocals',
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    input: {
      storageKey: inputAsset.storageKey,
      sha256: inputAsset.checksum,
      mimeType: inputAsset.mimeType,
    },
    outputs: transcription
      ? [
          {
            role: 'transcript',
            storageKey: `${prefix}transcript.json`,
            format: 'json',
          },
        ]
      : [
          {
            role: 'instrumental',
            storageKey: `${prefix}instrumental.wav`,
            format: 'wav',
          },
          { role: 'vocals', storageKey: `${prefix}vocals.wav`, format: 'wav' },
        ],
    createdAt: job.createdAt.toISOString(),
  };
}

export function errorMessage(error: unknown, fallback: string): string {
  return (error instanceof Error ? error.message : fallback).slice(0, 2000);
}
