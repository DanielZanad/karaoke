import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { YouTubeAcquisitionQueue } from '../../app/songs/song.ports.js';
import type { YouTubeAcquisitionJobV1 } from '../../app/songs/song.types.js';

import { QUEUED_MARKER_TTL_SECONDS, queuedMarkerKey } from './queued-marker.js';

export const YOUTUBE_ACQUISITIONS_STREAM = 'karaoke:youtube:acquisitions:v1';

@Injectable()
export class RedisStreamYouTubeAcquisitionQueue
  implements YouTubeAcquisitionQueue, OnModuleDestroy
{
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis({
      host: config.get<string>('REDIS_HOST', '127.0.0.1'),
      port: Number(config.get('REDIS_PORT', 6379)),
      username: config.get<string>('REDIS_USERNAME') || undefined,
      password: config.get<string>('REDIS_PASSWORD') || undefined,
      maxRetriesPerRequest: 2,
      connectTimeout: 5_000,
      lazyConnect: true,
    });
  }

  async enqueue(job: YouTubeAcquisitionJobV1): Promise<void> {
    const results = await this.redis
      .multi()
      .set(
        queuedMarkerKey(
          YOUTUBE_ACQUISITIONS_STREAM,
          job.acquisitionJobId,
          job.attempt,
        ),
        '1',
        'EX',
        QUEUED_MARKER_TTL_SECONDS,
      )
      .xadd(
        YOUTUBE_ACQUISITIONS_STREAM,
        'MAXLEN',
        '~',
        '100000',
        '*',
        'acquisitionJobId',
        job.acquisitionJobId,
        'contractVersion',
        '1',
        'payload',
        JSON.stringify(job),
      )
      .exec();
    const failed = results?.find(([error]) => error)?.[0];
    if (!results || failed)
      throw failed ?? new Error('Redis aborted the enqueue');
  }

  async isQueued(jobId: string, attempt: number): Promise<boolean> {
    return (
      (await this.redis.exists(
        queuedMarkerKey(YOUTUBE_ACQUISITIONS_STREAM, jobId, attempt),
      )) === 1
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status !== 'end') await this.redis.quit();
  }
}
