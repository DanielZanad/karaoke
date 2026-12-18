import { randomUUID } from 'node:crypto';
import type { Clock } from '../shared/clock.js';
import { TRANSIENT_FAILURE_CODES, youtubeStorageKey } from './audio-job.js';
import type { ProcessingUseCases } from './processing.use-cases.js';
import {
  YouTubeAcquisitionJobConflictError,
  YouTubeAcquisitionJobNotFoundError,
  YouTubeAcquisitionNotAllowedError,
  YouTubeVideoNotFoundError,
} from './song.errors.js';
import type {
  AcquisitionContext,
  FileStorage,
  SongRepository,
  YouTubeAcquisitionQueue,
  YouTubeVideoMetadataProvider,
} from './song.ports.js';
import type {
  ProcessingJobRecord,
  SongSearchCandidate,
  SongSearchResult,
  YouTubeAcquisitionJobRecord,
  YouTubeAcquisitionOutput,
} from './song.types.js';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export interface AcquisitionOptions {
  allowedChannelIds: ReadonlySet<string>;
  /**
   * Operator opt-out of the channel allowlist (YOUTUBE_ALLOW_ANY_CHANNEL) for
   * private, self-hosted use. The per-song attestation is still required.
   */
  allowAnyChannel?: boolean;
  maxAudioBytes: number;
  dispatchGraceMs: number;
  stallTimeoutMs: number;
}

export type AcquisitionWorkerStatus =
  | { status: 'RUNNING'; attempt: number; progress: number; videoId?: string }
  | {
      status: 'FAILED';
      attempt: number;
      errorCode: string;
      errorMessage: string;
    }
  | { status: 'SUCCEEDED'; attempt: number; output: YouTubeAcquisitionOutput };

/**
 * Allowlisted, permission-attested YouTube audio acquisition. Discovery never
 * downloads; this flow re-checks the channel against live video metadata and
 * the worker must echo the stored video ID before it may download anything.
 * The allowlist and attestation are safeguards, not proof of legal permission.
 */
export class AcquisitionUseCases {
  constructor(
    private readonly songs: SongRepository,
    private readonly storage: FileStorage,
    private readonly videos: YouTubeVideoMetadataProvider,
    private readonly queue: YouTubeAcquisitionQueue,
    private readonly processing: ProcessingUseCases,
    private readonly clock: Clock,
    private readonly options: AcquisitionOptions,
  ) {}

  async acquire(
    user: { id: string } | null,
    videoId: string,
    permissionConfirmed: boolean,
  ): Promise<AcquisitionContext & { duplicate: boolean }> {
    if (!VIDEO_ID.test(videoId))
      throw new YouTubeVideoNotFoundError('Invalid YouTube video ID');
    if (permissionConfirmed !== true)
      throw new YouTubeAcquisitionNotAllowedError(
        'Confirm that you own or have permission to acquire and process this video audio',
      );

    const existing = await this.songs.findYouTubeAcquisitionByVideoId(videoId);
    if (existing?.job)
      return { song: existing.song, job: existing.job, duplicate: true };

    const video = await this.videos.getVideo(videoId);
    if (!video)
      throw new YouTubeVideoNotFoundError(
        'YouTube video was not found or is unavailable',
      );
    if (
      video.provider !== 'youtube' ||
      video.providerId !== videoId ||
      !this.channelAllowed(video.providerAccountId)
    )
      throw new YouTubeAcquisitionNotAllowedError(
        'This video is not from a configured allowlisted YouTube channel',
      );

    const created = await this.songs.createYouTubeAcquisition({
      songId: randomUUID(),
      acquisitionJobId: randomUUID(),
      video,
      storageKey: youtubeStorageKey(videoId, 1),
      addedByUserId: user?.id ?? null,
      permissionConfirmedAt: this.clock.now(),
    });
    if (!created) {
      // A concurrent request created it first.
      const raced = await this.songs.findYouTubeAcquisitionByVideoId(videoId);
      if (raced?.job)
        return { song: raced.song, job: raced.job, duplicate: true };
      throw new YouTubeAcquisitionJobConflictError(
        'A song for this video already exists without an acquisition',
        'SONG_EXISTS',
      );
    }
    return { ...created, job: await this.dispatch(created), duplicate: false };
  }

  /**
   * Marks search results that may be acquired (allowlisted channel) and
   * those already in the library, so the client can offer Add or Open.
   * The allowlist is checked again on acquisition against live metadata.
   */
  async annotate(results: SongSearchResult[]): Promise<SongSearchCandidate[]> {
    const ids = results
      .filter((result) => result.provider === 'youtube')
      .map((result) => result.providerId);
    const existing = new Map(
      (await this.songs.findSongsByYouTubeVideoIds(ids)).map((song) => [
        song.sourceId,
        song,
      ]),
    );
    return results.map((result) => {
      const song =
        result.provider === 'youtube' ? existing.get(result.providerId) : null;
      return {
        ...result,
        acquirable:
          result.provider === 'youtube' &&
          this.channelAllowed(result.providerAccountId),
        songId: song?.id ?? null,
        acquisitionStatus: song?.acquisition?.status ?? null,
      };
    });
  }

  private channelAllowed(channelId: string | null): boolean {
    if (this.options.allowAnyChannel) return true;
    return !!channelId && this.options.allowedChannelIds.has(channelId);
  }

  async get(id: string): Promise<AcquisitionContext> {
    const result = await this.songs.findYouTubeAcquisition(id);
    if (!result)
      throw new YouTubeAcquisitionJobNotFoundError(
        `YouTube acquisition job ${id} was not found`,
      );
    return result;
  }

  async handleWorkerStatus(
    id: string,
    status: AcquisitionWorkerStatus,
  ): Promise<{
    job: YouTubeAcquisitionJobRecord;
    processingJob: ProcessingJobRecord | null;
  }> {
    const current = await this.get(id);
    const { job, song } = current;
    if (status.attempt !== job.attempt)
      throw new YouTubeAcquisitionJobConflictError(
        'Callback belongs to a stale acquisition attempt',
        'STALE_ATTEMPT',
      );
    if (job.status === 'SUCCEEDED' || job.status === 'FAILED') {
      if (job.status === status.status) return { job, processingJob: null };
      throw new YouTubeAcquisitionJobConflictError(
        'A terminal acquisition job cannot change state',
        'TERMINAL_STATE',
      );
    }

    if (status.status === 'RUNNING') {
      // The worker must confirm which video it is about to download, so a
      // forged or corrupted queue entry cannot reuse a valid job ID.
      if (status.videoId !== undefined && status.videoId !== song.sourceId)
        throw new YouTubeAcquisitionJobConflictError(
          'Queue entry does not match the stored acquisition',
          'JOB_MISMATCH',
        );
      const updated = await this.songs.updateYouTubeAcquisition({
        id,
        attempt: job.attempt,
        status: 'RUNNING',
        progress: Math.max(job.progress, status.progress),
      });
      return { job: updated ?? (await this.get(id)).job, processingJob: null };
    }

    if (status.status === 'FAILED') {
      let updated = await this.songs.updateYouTubeAcquisition({
        id,
        attempt: job.attempt,
        status: 'FAILED',
        progress: job.progress,
        errorCode: status.errorCode.slice(0, 100),
        errorMessage: status.errorMessage.slice(0, 2000),
      });
      if (updated) updated = await this.retryIfTransient(updated);
      return { job: updated ?? (await this.get(id)).job, processingJob: null };
    }

    const output = status.output;
    if (
      output.storageKey !== job.storageKey ||
      output.mimeType !== 'audio/flac' ||
      !Number.isSafeInteger(output.sizeBytes) ||
      output.sizeBytes < 1 ||
      output.sizeBytes > this.options.maxAudioBytes ||
      !/^[a-f0-9]{64}$/.test(output.checksum) ||
      !(await this.storage.exists(output.storageKey))
    )
      throw new YouTubeAcquisitionJobConflictError(
        'Acquired audio output is missing or has invalid metadata',
        'INVALID_OUTPUT',
      );
    const completed = await this.songs.completeYouTubeAcquisition({
      id,
      attempt: job.attempt,
      output,
    });
    if (!completed)
      return { job: (await this.get(id)).job, processingJob: null };
    return {
      job: completed.acquisition.job,
      processingJob: await this.processing.dispatch(completed.processing),
    };
  }

  /**
   * Retries a failed download. As for processing jobs, the attempt limit only
   * stops automatic retries.
   */
  async retry(id: string): Promise<AcquisitionContext> {
    const { job, song } = await this.get(id);
    if (job.status !== 'FAILED' || !song.sourceId)
      throw new YouTubeAcquisitionJobConflictError(
        'Only failed acquisitions can be retried',
        'RETRY_NOT_ALLOWED',
      );
    const reset = await this.songs.resetYouTubeAcquisitionForRetry({
      id,
      fromAttempt: job.attempt,
      maxAttempts: Math.max(job.maxAttempts, job.attempt + 1),
      storageKey: youtubeStorageKey(song.sourceId, job.attempt + 1),
    });
    if (!reset)
      throw new YouTubeAcquisitionJobConflictError(
        'Acquisition changed while retrying; reload it',
        'RETRY_NOT_ALLOWED',
      );
    return { ...reset, job: await this.dispatch(reset) };
  }

  async reconcile(): Promise<{ dispatched: number; stalled: number }> {
    const now = this.clock.now().getTime();
    let dispatched = 0;
    let stalled = 0;
    for (const context of await this.songs.findWaitingYouTubeAcquisitions(
      new Date(now - this.options.dispatchGraceMs),
    )) {
      const { job } = context;
      // Sent before: re-send only if the queue lost it (Redis emptied).
      if (job.enqueuedAt && (await this.stillQueued(job))) continue;
      await this.dispatch(context);
      dispatched += 1;
    }
    for (const job of await this.songs.findStalledYouTubeAcquisitions(
      new Date(now - this.options.stallTimeoutMs),
    )) {
      const failed = await this.songs.updateYouTubeAcquisition({
        id: job.id,
        attempt: job.attempt,
        status: 'FAILED',
        progress: job.progress,
        errorCode: 'STALLED',
        errorMessage: 'The acquisition worker stopped reporting progress.',
      });
      if (failed) {
        stalled += 1;
        await this.retryIfTransient(failed);
      }
    }
    return { dispatched, stalled };
  }

  /** True when queued, or when the queue cannot be asked right now. */
  private async stillQueued(
    job: YouTubeAcquisitionJobRecord,
  ): Promise<boolean> {
    try {
      return await this.queue.isQueued(job.id, job.attempt);
    } catch {
      return true;
    }
  }

  private async dispatch(
    context: AcquisitionContext,
  ): Promise<YouTubeAcquisitionJobRecord> {
    const { job, song } = context;
    if (!song.sourceId) return job;
    try {
      await this.queue.enqueue({
        contractVersion: 1,
        acquisitionJobId: job.id,
        songId: song.id,
        videoId: song.sourceId,
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        storageKey: job.storageKey,
      });
    } catch {
      return job; // Stays QUEUED without the outbox marker; reconcile retries.
    }
    await this.songs.markYouTubeAcquisitionEnqueued(job.id, job.attempt);
    return (await this.get(job.id)).job;
  }

  private async retryIfTransient(
    job: YouTubeAcquisitionJobRecord,
  ): Promise<YouTubeAcquisitionJobRecord> {
    if (
      job.status !== 'FAILED' ||
      !job.errorCode ||
      !TRANSIENT_FAILURE_CODES.has(job.errorCode) ||
      job.attempt >= job.maxAttempts
    )
      return job;
    try {
      return (await this.retry(job.id)).job;
    } catch {
      return job;
    }
  }
}
