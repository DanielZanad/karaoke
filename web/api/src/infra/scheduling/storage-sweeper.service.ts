import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { StorageJanitor } from '../../app/songs/storage-janitor.js';
import { STORAGE_JANITOR } from '../../app/songs/songs.module-tokens.js';

/** First sweep shortly after start, then every STORAGE_SWEEP_INTERVAL_MS. */
const FIRST_SWEEP_DELAY_MS = 60_000;

/**
 * Removes stored files nothing references any more (see `StorageJanitor`).
 * STORAGE_SWEEP_INTERVAL_MS=0 turns it off.
 */
@Injectable()
export class StorageSweeperService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(StorageSweeperService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly config: ConfigService,
    @Inject(STORAGE_JANITOR) private readonly janitor: StorageJanitor,
  ) {}

  onApplicationBootstrap(): void {
    const interval = Number(
      this.config.get('STORAGE_SWEEP_INTERVAL_MS', 21_600_000),
    );
    if (interval <= 0) return;
    const first = setTimeout(() => void this.runOnce(), FIRST_SWEEP_DELAY_MS);
    const repeat = setInterval(() => void this.runOnce(), interval);
    for (const timer of [first, repeat]) timer.unref();
    this.timers = [first, repeat];
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const report = await this.janitor.sweep();
      if (report.skipped)
        this.logger.warn(`Storage sweep skipped: ${report.skippedReason}`);
      else if (report.deletedFiles > 0)
        this.logger.log(
          `Storage sweep removed ${report.deletedFiles} unused files (${Math.round(report.deletedBytes / 1_048_576)} MiB); ${report.keptFiles} kept`,
        );
    } catch (error) {
      this.logger.warn(`Storage sweep failed: ${String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
