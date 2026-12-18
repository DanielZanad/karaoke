import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import { AUTH_SIGNING_KEY } from './app/auth/auth.ports.js';
import { AuthModule } from './auth.module.js';
import { CLOCK, systemClock } from './app/shared/clock.js';
import type { Clock } from './app/shared/clock.js';
import { AcquisitionUseCases } from './app/songs/acquisition.use-cases.js';
import { ProcessingUseCases } from './app/songs/processing.use-cases.js';
import {
  AUDIO_JOB_QUEUE,
  FILE_STORAGE,
  LYRICS_PROVIDER,
  SONG_REPOSITORY,
  SONG_SEARCH_PROVIDER,
  YOUTUBE_ACQUISITION_QUEUE,
  YOUTUBE_VIDEO_PROVIDER,
} from './app/songs/song.ports.js';
import type {
  AudioJobQueue,
  FileStorage,
  LyricsProvider,
  SongRepository,
  SongSearchProvider,
  YouTubeAcquisitionQueue,
  YouTubeVideoMetadataProvider,
} from './app/songs/song.ports.js';
import { SongUseCases } from './app/songs/song.use-cases.js';
import {
  ACQUISITION_USE_CASES,
  ASSET_URL_SIGNER,
  PROCESSING_USE_CASES,
  SONG_USE_CASES,
  STORAGE_JANITOR,
} from './app/songs/songs.module-tokens.js';
import { AssetUrlSigner } from './infra/auth/asset-url.signer.js';
import { PrismaSongRepository } from './infra/database/prisma/prisma-song.repository.js';
import { MemberAuthGuard } from './infra/http/auth.guards.js';
import { ProcessingController } from './infra/http/processing.controller.js';
import { SongsController } from './infra/http/songs.controller.js';
import { WorkerAuthGuard } from './infra/http/worker-auth.guard.js';
import { YouTubeAcquisitionsController } from './infra/http/youtube-acquisitions.controller.js';
import { LRCLibProvider } from './infra/providers/lrclib/lrclib.provider.js';
import { YouTubeSearchProvider } from './infra/providers/youtube/youtube-search.provider.js';
import { RedisStreamAudioQueue } from './infra/queues/redis-stream-audio-queue.js';
import { RedisStreamYouTubeAcquisitionQueue } from './infra/queues/redis-stream-youtube-acquisition.queue.js';
import { JobReconcilerService } from './infra/scheduling/job-reconciler.service.js';
import { StorageSweeperService } from './infra/scheduling/storage-sweeper.service.js';
import { StorageJanitor } from './app/songs/storage-janitor.js';
import { LocalFileStorage } from './infra/storage/local-file-storage.js';
import { PartiesModule } from './parties.module.js';

const number = (config: ConfigService, key: string, fallback: number) =>
  Number(config.get(key, fallback));

function allowAnyChannel(config: ConfigService): boolean {
  const enabled =
    config.get<string>('YOUTUBE_ALLOW_ANY_CHANNEL', '') === 'true';
  if (enabled)
    new Logger('YouTubeAcquisition').warn(
      'YOUTUBE_ALLOW_ANY_CHANNEL=true: the channel allowlist is off. Only for private use; the operator is responsible for having the right to download and process what is added.',
    );
  return enabled;
}

@Module({
  imports: [
    AuthModule,
    PartiesModule,
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        limits: {
          fileSize: number(config, 'MAX_UPLOAD_BYTES', 104_857_600),
          files: 1,
        },
      }),
    }),
  ],
  controllers: [
    SongsController,
    ProcessingController,
    YouTubeAcquisitionsController,
  ],
  providers: [
    { provide: CLOCK, useValue: systemClock },
    { provide: SONG_REPOSITORY, useClass: PrismaSongRepository },
    { provide: FILE_STORAGE, useClass: LocalFileStorage },
    { provide: AUDIO_JOB_QUEUE, useClass: RedisStreamAudioQueue },
    YouTubeSearchProvider,
    { provide: SONG_SEARCH_PROVIDER, useExisting: YouTubeSearchProvider },
    { provide: YOUTUBE_VIDEO_PROVIDER, useExisting: YouTubeSearchProvider },
    { provide: LYRICS_PROVIDER, useClass: LRCLibProvider },
    {
      provide: YOUTUBE_ACQUISITION_QUEUE,
      useClass: RedisStreamYouTubeAcquisitionQueue,
    },
    {
      provide: ASSET_URL_SIGNER,
      inject: [AUTH_SIGNING_KEY, ConfigService],
      useFactory: (keyHex: string, config: ConfigService) =>
        new AssetUrlSigner(
          Buffer.from(keyHex, 'hex'),
          number(config, 'ASSET_URL_TTL_SECONDS', 21_600),
        ),
    },
    {
      provide: PROCESSING_USE_CASES,
      inject: [
        SONG_REPOSITORY,
        FILE_STORAGE,
        AUDIO_JOB_QUEUE,
        CLOCK,
        ConfigService,
      ],
      useFactory: (
        songs: SongRepository,
        storage: FileStorage,
        queue: AudioJobQueue,
        clock: Clock,
        config: ConfigService,
      ) =>
        new ProcessingUseCases(songs, storage, queue, clock, {
          dispatchGraceMs: number(
            config,
            'PROCESSING_DISPATCH_GRACE_MS',
            60_000,
          ),
          stallTimeoutMs: number(
            config,
            'PROCESSING_STALL_TIMEOUT_MS',
            600_000,
          ),
        }),
    },
    {
      provide: ACQUISITION_USE_CASES,
      inject: [
        SONG_REPOSITORY,
        FILE_STORAGE,
        YOUTUBE_VIDEO_PROVIDER,
        YOUTUBE_ACQUISITION_QUEUE,
        PROCESSING_USE_CASES,
        CLOCK,
        ConfigService,
      ],
      useFactory: (
        songs: SongRepository,
        storage: FileStorage,
        videos: YouTubeVideoMetadataProvider,
        queue: YouTubeAcquisitionQueue,
        processing: ProcessingUseCases,
        clock: Clock,
        config: ConfigService,
      ) =>
        new AcquisitionUseCases(
          songs,
          storage,
          videos,
          queue,
          processing,
          clock,
          {
            allowedChannelIds: new Set(
              config
                .get<string>('YOUTUBE_ALLOWED_CHANNEL_IDS', '')
                .split(',')
                .map((channelId) => channelId.trim())
                .filter(Boolean),
            ),
            allowAnyChannel: allowAnyChannel(config),
            maxAudioBytes: number(
              config,
              'MAX_YOUTUBE_AUDIO_BYTES',
              104_857_600,
            ),
            dispatchGraceMs: number(
              config,
              'PROCESSING_DISPATCH_GRACE_MS',
              60_000,
            ),
            stallTimeoutMs: number(
              config,
              'ACQUISITION_STALL_TIMEOUT_MS',
              600_000,
            ),
          },
        ),
    },
    {
      provide: SONG_USE_CASES,
      inject: [
        SONG_REPOSITORY,
        FILE_STORAGE,
        SONG_SEARCH_PROVIDER,
        LYRICS_PROVIDER,
        PROCESSING_USE_CASES,
        CLOCK,
        ConfigService,
      ],
      useFactory: (
        songs: SongRepository,
        storage: FileStorage,
        search: SongSearchProvider,
        lyrics: LyricsProvider,
        processing: ProcessingUseCases,
        clock: Clock,
        config: ConfigService,
      ) =>
        new SongUseCases(
          songs,
          storage,
          search,
          lyrics,
          processing,
          clock,
          number(config, 'MAX_UPLOAD_BYTES', 104_857_600),
        ),
    },
    {
      provide: STORAGE_JANITOR,
      inject: [SONG_REPOSITORY, FILE_STORAGE, CLOCK, ConfigService],
      useFactory: (
        songs: SongRepository,
        storage: FileStorage,
        clock: Clock,
        config: ConfigService,
      ) =>
        new StorageJanitor(
          songs,
          storage,
          clock,
          number(config, 'STORAGE_SWEEP_GRACE_MS', 3_600_000),
        ),
    },
    MemberAuthGuard,
    WorkerAuthGuard,
    JobReconcilerService,
    StorageSweeperService,
  ],
})
export class SongsModule {}
