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
import type { PublicUser } from '../../app/auth/auth.use-cases.js';
import type { AcquisitionUseCases } from '../../app/songs/acquisition.use-cases.js';
import { ACQUISITION_USE_CASES } from '../../app/songs/songs.module-tokens.js';
import type { YouTubeAcquisitionJobRecord } from '../../app/songs/song.types.js';
import { CurrentUser, UserAuthGuard } from './auth.guards.js';
import { logOutcome, processingJobDto } from './processing.controller.js';
import { WorkerAuthGuard } from './worker-auth.guard.js';
import { parseAcquisitionStatus } from './worker-status.parsers.js';

function acquisitionDto(job: YouTubeAcquisitionJobRecord) {
  return {
    id: job.id,
    songId: job.songId,
    status: job.status,
    progress: job.progress,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    permissionConfirmed: job.permissionConfirmed,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

@Controller('songs')
export class YouTubeAcquisitionsController {
  private readonly logger = new Logger('YouTubeAcquisitions');
  constructor(
    @Inject(ACQUISITION_USE_CASES)
    private readonly acquisitions: AcquisitionUseCases,
  ) {}

  /**
   * Starts an allowlisted acquisition. The caller attests that they own or
   * have permission to acquire and process the audio; this is recorded with
   * their user ID but is not a legal determination.
   */
  @Post('youtube/:videoId/acquisitions')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(UserAuthGuard)
  async create(
    @CurrentUser() user: PublicUser,
    @Param('videoId') videoId: string,
    @Body() body: { permissionConfirmed?: unknown } | undefined,
  ) {
    const result = await this.acquisitions.acquire(
      user,
      videoId,
      body?.permissionConfirmed === true,
    );
    return {
      duplicate: result.duplicate,
      songId: result.song.id,
      acquisition: acquisitionDto(result.job),
    };
  }

  @Get('acquisitions/:jobId')
  @UseGuards(UserAuthGuard)
  async get(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    const result = await this.acquisitions.get(jobId);
    return { songId: result.song.id, acquisition: acquisitionDto(result.job) };
  }

  @Post('acquisitions/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  async retry(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    const result = await this.acquisitions.retry(jobId);
    return { songId: result.song.id, acquisition: acquisitionDto(result.job) };
  }

  /** Acquisition worker callback (contract youtube-acquisition-status v1). */
  @Post('acquisitions/:jobId/status')
  @HttpCode(HttpStatus.OK)
  @UseGuards(WorkerAuthGuard)
  async updateStatus(
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body() body: unknown,
  ) {
    const status = parseAcquisitionStatus(body);
    const result = await this.acquisitions.handleWorkerStatus(jobId, status);
    logOutcome(this.logger, 'YouTube acquisition', result.job, status);
    return {
      acquisition: acquisitionDto(result.job),
      processingJob: result.processingJob
        ? processingJobDto(result.processingJob)
        : null,
    };
  }
}
