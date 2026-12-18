import {
  Logger,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PROCESSING_USE_CASES } from '../../app/songs/songs.module-tokens.js';
import type { ProcessingUseCases } from '../../app/songs/processing.use-cases.js';
import type { ProcessingJobRecord } from '../../app/songs/song.types.js';
import { UserAuthGuard } from './auth.guards.js';
import { WorkerAuthGuard } from './worker-auth.guard.js';
import { parseProcessingStatus } from './worker-status.parsers.js';

export function processingJobDto(job: ProcessingJobRecord) {
  return {
    id: job.id,
    songId: job.songId,
    inputAssetId: job.inputAssetId,
    status: job.status,
    progress: job.progress,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

/**
 * One log line per finished attempt, so failures show up in `docker compose
 * logs api` with the job, song and error code.
 */
export function logOutcome(
  logger: Logger,
  kind: string,
  job: {
    id: string;
    songId: string;
    status: string;
    attempt: number;
    maxAttempts: number;
  },
  reported: {
    status: string;
    attempt: number;
    errorCode?: string;
    errorMessage?: string;
  },
): void {
  const subject = `${kind} job ${job.id} (song ${job.songId}) attempt ${reported.attempt}`;
  if (reported.status === 'SUCCEEDED') logger.log(`${subject} succeeded`);
  else if (reported.status === 'FAILED')
    logger.warn(
      `${subject} failed: ${reported.errorCode ?? 'UNKNOWN'} ${reported.errorMessage ?? ''}`.trim() +
        (job.status === 'FAILED'
          ? ` (no automatic retry; attempt ${job.attempt}/${job.maxAttempts})`
          : ` (retrying as attempt ${job.attempt}/${job.maxAttempts})`),
    );
}

@Controller('processing/jobs')
export class ProcessingController {
  private readonly logger = new Logger(ProcessingController.name);
  constructor(
    @Inject(PROCESSING_USE_CASES)
    private readonly processing: ProcessingUseCases,
  ) {}

  @Get(':jobId')
  @UseGuards(UserAuthGuard)
  async get(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    const { job, song, inputAsset } = await this.processing.getJob(jobId);
    return {
      job: processingJobDto(job),
      songId: song.id,
      inputAsset: {
        id: inputAsset.id,
        role: inputAsset.role,
        status: inputAsset.status,
        mimeType: inputAsset.mimeType,
        sizeBytes: inputAsset.sizeBytes,
      },
    };
  }

  @Post(':jobId/retry')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  async retry(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return { job: processingJobDto(await this.processing.retry(jobId)) };
  }

  /**
   * Rust worker callback (contract audio-processing-status v1). Conflicts carry
   * `errorCode` STALE_ATTEMPT / TERMINAL_STATE / INVALID_OUTPUT, and unknown
   * jobs UNKNOWN_JOB, so the worker can decide whether to acknowledge.
   */
  @Post(':jobId/status')
  @HttpCode(HttpStatus.OK)
  @UseGuards(WorkerAuthGuard)
  async updateStatus(
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body() body: unknown,
  ) {
    const status = parseProcessingStatus(body);
    const job = await this.processing.handleWorkerStatus(jobId, status);
    logOutcome(this.logger, 'Processing', job, status);
    return { job: processingJobDto(job) };
  }
}
