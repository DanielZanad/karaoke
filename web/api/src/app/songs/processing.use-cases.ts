import type { Clock } from '../shared/clock.js';
import {
  buildAudioJob,
  processingOutputPrefix,
  TRANSIENT_FAILURE_CODES,
} from './audio-job.js';
import {
  ProcessingJobConflictError,
  ProcessingJobNotFoundError,
  SongNotFoundError,
} from './song.errors.js';
import type {
  AudioJobQueue,
  FileStorage,
  ProcessingJobContext,
  SongRepository,
} from './song.ports.js';
import type {
  ProcessingJobRecord,
  ProcessingOutput,
  SeparatedOutput,
  TranscriptDocument,
} from './song.types.js';
import { MAX_TRANSCRIPT_BYTES, parseTranscript } from './transcript.js';

/** Whisper runs are slow but rarely flaky: one automatic retry is enough. */
const TRANSCRIPTION_MAX_ATTEMPTS = 2;

export interface ProcessingOptions {
  /** QUEUED jobs never put on the queue are re-dispatched after this delay. */
  dispatchGraceMs: number;
  /** RUNNING jobs without a worker heartbeat for this long are failed as STALLED. */
  stallTimeoutMs: number;
}

export type WorkerStatus =
  | { status: 'RUNNING'; attempt: number; progress: number }
  | {
      status: 'FAILED';
      attempt: number;
      errorCode: string;
      errorMessage: string;
    }
  | { status: 'SUCCEEDED'; attempt: number; outputs: ProcessingOutput[] };

/**
 * Offline audio-processing lifecycle: dispatch to the worker queue, apply
 * versioned worker callbacks, retry transient failures, and reconcile jobs
 * lost between the database and the queue.
 */
export class ProcessingUseCases {
  constructor(
    private readonly songs: SongRepository,
    private readonly storage: FileStorage,
    private readonly queue: AudioJobQueue,
    private readonly clock: Clock,
    private readonly options: ProcessingOptions,
  ) {}

  async getJob(id: string): Promise<ProcessingJobContext> {
    const context = await this.songs.findProcessingJob(id);
    if (!context)
      throw new ProcessingJobNotFoundError(
        `Processing job ${id} was not found`,
      );
    return context;
  }

  /**
   * Puts the current attempt on the queue and records it (outbox marker). If
   * the queue is unreachable the job simply stays QUEUED without the marker,
   * and `reconcile` dispatches it once the queue is back.
   */
  async dispatch(context: ProcessingJobContext): Promise<ProcessingJobRecord> {
    try {
      await this.queue.enqueue(buildAudioJob(context));
    } catch {
      return context.job;
    }
    await this.songs.markProcessingJobEnqueued(
      context.job.id,
      context.job.attempt,
    );
    return (await this.getJob(context.job.id)).job;
  }

  /** Applies a worker status callback. Idempotent for repeated deliveries. */
  async handleWorkerStatus(
    id: string,
    status: WorkerStatus,
  ): Promise<ProcessingJobRecord> {
    const current = await this.getJob(id);
    const { job } = current;
    if (status.attempt !== job.attempt)
      throw new ProcessingJobConflictError(
        'Worker callback belongs to a stale processing attempt',
        'STALE_ATTEMPT',
      );
    if (job.status === 'SUCCEEDED' || job.status === 'FAILED') {
      if (job.status === status.status) return job;
      throw new ProcessingJobConflictError(
        'A terminal processing job cannot change state',
        'TERMINAL_STATE',
      );
    }

    let updated: ProcessingJobRecord | null;
    if (status.status === 'SUCCEEDED' && job.kind === 'TRANSCRIPTION') {
      updated = await this.songs.completeTranscriptionJob({
        id,
        attempt: job.attempt,
        transcript: await this.readTranscript(current, status.outputs),
      });
    } else if (status.status === 'SUCCEEDED') {
      updated = await this.songs.completeProcessingJob({
        id,
        attempt: job.attempt,
        outputs: await this.validateOutputs(current, status.outputs),
      });
    } else if (status.status === 'RUNNING') {
      updated = await this.songs.updateProcessingJob({
        id,
        attempt: job.attempt,
        status: 'RUNNING',
        progress: Math.max(job.progress, status.progress),
      });
    } else {
      updated = await this.songs.updateProcessingJob({
        id,
        attempt: job.attempt,
        status: 'FAILED',
        progress: job.progress,
        errorCode: status.errorCode.slice(0, 100),
        errorMessage: status.errorMessage.slice(0, 2000),
      });
      if (updated) updated = await this.retryIfTransient(updated);
    }
    // Lost a race with another callback: report what is stored now.
    return updated ?? (await this.getJob(id)).job;
  }

  /**
   * Starts transcribing the song's separated vocals, or returns the
   * transcription already in progress. The result becomes a lyrics option.
   */
  async requestTranscription(songId: string): Promise<ProcessingJobRecord> {
    const song = await this.songs.findSong(songId);
    if (!song) throw new SongNotFoundError(`Song ${songId} was not found`);
    const vocals = song.audioAssets
      .filter((asset) => asset.role === 'VOCALS' && asset.status === 'READY')
      .at(-1);
    if (!vocals)
      throw new ProcessingJobConflictError(
        'The vocals have not been separated yet; wait until the song is ready',
        'VOCALS_NOT_READY',
      );
    const active = async () => {
      const latest = await this.songs.findLatestTranscriptionJob(songId);
      return latest?.status === 'QUEUED' || latest?.status === 'RUNNING'
        ? latest
        : null;
    };
    const running = await active();
    if (running) return running;
    const created = await this.songs.createTranscriptionJob({
      songId,
      inputAssetId: vocals.id,
      maxAttempts: TRANSCRIPTION_MAX_ATTEMPTS,
    });
    if (created) return this.dispatch(created);
    // Another request created one first.
    const other = await active();
    if (other) return other;
    throw new ProcessingJobConflictError(
      'Transcription changed while starting it; try again',
      'TRANSCRIPTION_CONFLICT',
    );
  }

  /**
   * Retries a failed job. The attempt limit only stops automatic retries
   * (`retryIfTransient`): a person may ask for one more attempt at any time,
   * e.g. after freeing GPU memory.
   */
  async retry(id: string): Promise<ProcessingJobRecord> {
    const { job } = await this.getJob(id);
    if (job.status !== 'FAILED')
      throw new ProcessingJobConflictError(
        'Only failed jobs can be retried',
        'RETRY_NOT_ALLOWED',
      );
    const reset = await this.songs.resetProcessingJobForRetry({
      id,
      fromAttempt: job.attempt,
      maxAttempts: Math.max(job.maxAttempts, job.attempt + 1),
    });
    if (!reset)
      throw new ProcessingJobConflictError(
        'Job changed while retrying; reload it',
        'RETRY_NOT_ALLOWED',
      );
    return this.dispatch(reset);
  }

  /**
   * Recovers jobs the queue never received (crash between commit and enqueue)
   * and jobs whose worker went silent. Safe to run repeatedly and concurrently
   * with workers: every change is conditional on the attempt.
   */
  async reconcile(): Promise<{ dispatched: number; stalled: number }> {
    const now = this.clock.now().getTime();
    let dispatched = 0;
    let stalled = 0;
    for (const context of await this.songs.findWaitingProcessingJobs(
      new Date(now - this.options.dispatchGraceMs),
    )) {
      const { job } = context;
      // Sent before: re-send only if the queue lost it (Redis emptied).
      if (job.enqueuedAt && (await this.stillQueued(job))) continue;
      await this.dispatch(context);
      dispatched += 1;
    }
    for (const job of await this.songs.findStalledProcessingJobs(
      new Date(now - this.options.stallTimeoutMs),
    )) {
      const failed = await this.songs.updateProcessingJob({
        id: job.id,
        attempt: job.attempt,
        status: 'FAILED',
        progress: job.progress,
        errorCode: 'STALLED',
        errorMessage: 'The audio worker stopped reporting progress.',
      });
      if (failed) {
        stalled += 1;
        await this.retryIfTransient(failed);
      }
    }
    return { dispatched, stalled };
  }

  /** True when queued, or when the queue cannot be asked right now. */
  private async stillQueued(job: ProcessingJobRecord): Promise<boolean> {
    try {
      return await this.queue.isQueued(job.id, job.attempt);
    } catch {
      return true;
    }
  }

  private async retryIfTransient(
    job: ProcessingJobRecord,
  ): Promise<ProcessingJobRecord> {
    if (
      job.status !== 'FAILED' ||
      !job.errorCode ||
      !TRANSIENT_FAILURE_CODES.has(job.errorCode) ||
      job.attempt >= job.maxAttempts
    )
      return job;
    try {
      return await this.retry(job.id);
    } catch {
      return job;
    }
  }

  /** Checks a transcription's single TRANSCRIPT output and parses it. */
  private async readTranscript(
    { job, song }: ProcessingJobContext,
    outputs: ProcessingOutput[],
  ): Promise<TranscriptDocument> {
    const invalid = (message: string) =>
      new ProcessingJobConflictError(message, 'INVALID_OUTPUT');
    const [output] = outputs;
    if (outputs.length !== 1 || output.role !== 'TRANSCRIPT')
      throw invalid('Transcription jobs must return exactly one transcript');
    const prefix = processingOutputPrefix(song.id, job.id, job.attempt);
    if (
      !output.storageKey.startsWith(prefix) ||
      output.storageKey.includes('..') ||
      output.mimeType !== 'application/json' ||
      !Number.isSafeInteger(output.sizeBytes) ||
      output.sizeBytes < 1 ||
      output.sizeBytes > MAX_TRANSCRIPT_BYTES
    )
      throw invalid('Transcript output metadata is invalid');
    if (!(await this.storage.exists(output.storageKey)))
      throw invalid('Worker reported a transcript that is not in storage');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of await this.storage.read(output.storageKey)) {
      const buffer = Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > MAX_TRANSCRIPT_BYTES)
        throw invalid('Transcript file is too large');
      chunks.push(buffer);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw invalid('Transcript file is not valid JSON');
    }
    const transcript = parseTranscript(parsed);
    if (!transcript)
      throw invalid('Transcript file does not match transcript.v1');
    return transcript;
  }

  private async validateOutputs(
    { job, song }: ProcessingJobContext,
    outputs: ProcessingOutput[],
  ): Promise<SeparatedOutput[]> {
    const invalid = (message: string) =>
      new ProcessingJobConflictError(message, 'INVALID_OUTPUT');
    const roles = outputs.map((output) => output.role);
    if (
      outputs.length !== 2 ||
      !roles.includes('INSTRUMENTAL') ||
      !roles.includes('VOCALS')
    )
      throw invalid(
        'Successful jobs must include exactly one instrumental and one vocal asset',
      );
    const prefix = processingOutputPrefix(song.id, job.id, job.attempt);
    for (const output of outputs) {
      if (
        !output.storageKey.startsWith(prefix) ||
        output.storageKey.includes('..')
      )
        throw invalid(
          'Worker output storage key is outside its assigned job directory',
        );
      if (
        output.mimeType !== 'audio/wav' ||
        !Number.isSafeInteger(output.sizeBytes) ||
        output.sizeBytes < 1 ||
        !/^[a-f0-9]{64}$/.test(output.checksum)
      )
        throw invalid('Worker output metadata is invalid');
      if (!(await this.storage.exists(output.storageKey)))
        throw invalid(
          'Worker reported an output asset that is not present in storage',
        );
    }
    return outputs as SeparatedOutput[];
  }
}
