import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type {
  AudioJobQueue,
  AudioProcessingJobV1,
} from '../../app/songs/song.ports.js';

import { QUEUED_MARKER_TTL_SECONDS, queuedMarkerKey } from './queued-marker.js';

export const AUDIO_JOBS_STREAM = 'karaoke:audio:jobs:v1';

@Injectable()
export class RedisStreamAudioQueue implements AudioJobQueue, OnModuleDestroy {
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

  async enqueue(job: AudioProcessingJobV1): Promise<void> {
    const results = await this.redis
      .multi()
      .set(
        queuedMarkerKey(AUDIO_JOBS_STREAM, job.jobId, job.attempt),
        '1',
        'EX',
        QUEUED_MARKER_TTL_SECONDS,
      )
      .xadd(
        AUDIO_JOBS_STREAM,
        'MAXLEN',
        '~',
        '100000',
        '*',
        'jobId',
        job.jobId,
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
        queuedMarkerKey(AUDIO_JOBS_STREAM, jobId, attempt),
      )) === 1
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status !== 'end') await this.redis.quit();
  }
}
