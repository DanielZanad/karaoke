import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AcquisitionUseCases } from '../../app/songs/acquisition.use-cases.js';
import type { ProcessingUseCases } from '../../app/songs/processing.use-cases.js';
import {
  ACQUISITION_USE_CASES,
  PROCESSING_USE_CASES,
} from '../../app/songs/songs.module-tokens.js';

/**
 * Periodically re-dispatches jobs that never reached the queue and fails
 * (then retries) jobs whose worker stopped sending heartbeats. Runs in the API
 * process; a single API instance is assumed (all changes are conditional on
 * the job attempt, so overlapping runs are still safe).
 */
@Injectable()
export class JobReconcilerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(JobReconcilerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: ConfigService,
    @Inject(PROCESSING_USE_CASES)
    private readonly processing: ProcessingUseCases,
    @Inject(ACQUISITION_USE_CASES)
    private readonly acquisitions: AcquisitionUseCases,
  ) {}

  onApplicationBootstrap(): void {
    const interval = Number(this.config.get('RECONCILE_INTERVAL_MS', 60_000));
    if (interval <= 0) return;
    this.timer = setInterval(() => void this.runOnce(), interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const processing = await this.processing.reconcile();
      const acquisitions = await this.acquisitions.reconcile();
      const total =
        processing.dispatched +
        processing.stalled +
        acquisitions.dispatched +
        acquisitions.stalled;
      if (total > 0)
        this.logger.log(
          `Reconciled jobs: processing ${JSON.stringify(processing)}, acquisitions ${JSON.stringify(acquisitions)}`,
        );
    } catch (error) {
      this.logger.warn(`Job reconciliation failed: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
