import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  OnModuleDestroy,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { Redis } from 'ioredis';
import { PrismaService } from '../database/prisma/prisma.service.js';
import {
  readWorkerHealth,
  WORKER_GROUPS,
  type WorkerHealth,
} from './worker-health.js';

async function probe(check: () => Promise<unknown>): Promise<'up' | 'down'> {
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 2_000),
      ),
    ]);
    return 'up';
  } catch {
    return 'down';
  }
}

@Injectable()
export class HealthRedis implements OnModuleDestroy {
  readonly client: Redis;
  constructor(config: ConfigService) {
    this.client = new Redis({
      host: config.get<string>('REDIS_HOST', '127.0.0.1'),
      port: Number(config.get('REDIS_PORT', 6379)),
      username: config.get<string>('REDIS_USERNAME') || undefined,
      password: config.get<string>('REDIS_PASSWORD') || undefined,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      lazyConnect: true,
      enableOfflineQueue: true,
    });
    this.client.on('error', () => undefined);
  }
  async onModuleDestroy() {
    this.client.disconnect();
  }
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: HealthRedis,
  ) {}

  /** Liveness: the process is serving requests. */
  @Get()
  live() {
    return { status: 'ok' };
  }

  /** Readiness: PostgreSQL and Redis are reachable. 503 when either is down. */
  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready(@Res({ passthrough: true }) response: Response) {
    const [database, redis] = await Promise.all([
      probe(() => this.prisma.$queryRaw`SELECT 1`),
      probe(() => this.redis.client.ping()),
    ]);
    const ok = database === 'up' && redis === 'up';
    if (!ok) response.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? 'ok' : 'degraded', checks: { database, redis } };
  }

  /**
   * Whether the audio and YouTube workers are listening, and their queues.
   * Separate from readiness: the API serves fine without workers (they start
   * after it), but songs then wait. 503 only when Redis cannot be read.
   */
  @Get('workers')
  async workers(@Res({ passthrough: true }) response: Response) {
    try {
      const [audio, youtube] = await Promise.all([
        readWorkerHealth(this.redis.client, WORKER_GROUPS.audio),
        readWorkerHealth(this.redis.client, WORKER_GROUPS.youtube),
      ]);
      const workers: Record<keyof typeof WORKER_GROUPS, WorkerHealth> = {
        audio,
        youtube,
      };
      return { status: 'ok', workers };
    } catch {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { status: 'unavailable', workers: null };
    }
  }
}
