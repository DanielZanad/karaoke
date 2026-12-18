import type { Clock } from '../shared/clock.js';
import type { FileStorage, SongRepository } from './song.ports.js';

/** Storage areas owned by the API and the workers (not `.worker-tmp`). */
export const SWEPT_PREFIXES = ['original/', 'processed/'] as const;

export interface SweepReport {
  /** True when the sweep refused to run (see `skippedReason`). */
  skipped: boolean;
  skippedReason?: string;
  deletedFiles: number;
  deletedBytes: number;
  keptFiles: number;
}

/**
 * Deletes stored files nothing points to any more: outputs of failed or
 * superseded attempts, files of deleted songs, and leftovers of crashed
 * writes. A file is kept when an asset references it, when a queued or
 * running job attempt may still write it, or when it is younger than the
 * grace period (an upload or worker output not yet recorded).
 */
export class StorageJanitor {
  constructor(
    private readonly songs: SongRepository,
    private readonly storage: FileStorage,
    private readonly clock: Clock,
    private readonly graceMs: number,
  ) {}

  async sweep(): Promise<SweepReport> {
    const report: SweepReport = {
      skipped: false,
      deletedFiles: 0,
      deletedBytes: 0,
      keptFiles: 0,
    };
    const files = (
      await Promise.all(
        SWEPT_PREFIXES.map((prefix) => this.storage.list(prefix)),
      )
    ).flat();
    const references = await this.songs.storageReferences();
    // A storage folder full of files with a database that knows none of them
    // is far more likely a misconfiguration (wrong STORAGE_ROOT or database,
    // a restore in progress) than garbage: never empty it automatically.
    if (references.keys.size === 0 && files.length > 0)
      return {
        ...report,
        skipped: true,
        skippedReason:
          'The database references no stored files but storage is not empty',
        keptFiles: files.length,
      };
    const cutoff = this.clock.now().getTime() - this.graceMs;
    for (const file of files) {
      const keep =
        references.keys.has(file.key) ||
        references.inFlightPrefixes.some((prefix) =>
          file.key.startsWith(prefix),
        ) ||
        file.modifiedAt.getTime() > cutoff;
      if (keep) {
        report.keptFiles += 1;
        continue;
      }
      try {
        await this.storage.delete(file.key);
        report.deletedFiles += 1;
        report.deletedBytes += file.sizeBytes;
      } catch {
        // Already gone or not removable now; the next sweep tries again.
        report.keptFiles += 1;
      }
    }
    for (const prefix of SWEPT_PREFIXES)
      await this.storage.removeEmptyFolders(prefix, new Date(cutoff));
    return report;
  }
}
