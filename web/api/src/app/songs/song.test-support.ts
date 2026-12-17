import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { vi } from 'vitest';
import { AcquisitionUseCases } from './acquisition.use-cases.js';
import { ProcessingUseCases } from './processing.use-cases.js';
import type {
  AcquisitionContext,
  AudioProcessingJobV1,
  FileStorage,
  ProcessingJobContext,
  ProviderLyrics,
  SongRepository,
  YouTubeVideoMetadataProvider,
} from './song.ports.js';
import type {
  AudioAssetRecord,
  LyricsRecord,
  ProcessingJobRecord,
  SongRecord,
  SongSearchResult,
  TranscriptRecord,
  YouTubeAcquisitionJobRecord,
  YouTubeAcquisitionJobV1,
} from './song.types.js';
import { SongUseCases } from './song.use-cases.js';

type StoredSong = Omit<SongRecord, 'audioAssets' | 'jobs' | 'acquisition'>;

/** In-memory SongRepository mirroring the Prisma adapter's conditional updates. */
export class InMemorySongRepository implements SongRepository {
  songs = new Map<string, StoredSong>();
  assets = new Map<string, AudioAssetRecord & { songId: string }>();
  jobs = new Map<string, ProcessingJobRecord>();
  acquisitions = new Map<string, YouTubeAcquisitionJobRecord>();
  lyrics = new Map<string, LyricsRecord>();
  transcripts = new Map<string, TranscriptRecord>();

  constructor(private readonly now: () => Date) {}

  private song(id: string): SongRecord | null {
    const song = this.songs.get(id);
    if (!song) return null;
    return {
      ...song,
      audioAssets: [...this.assets.values()].filter((a) => a.songId === id),
      jobs: [...this.jobs.values()]
        .filter((j) => j.songId === id && j.kind === 'SEPARATION')
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      acquisition:
        [...this.acquisitions.values()].find((j) => j.songId === id) ?? null,
    };
  }

  private createSong(
    fields: Partial<StoredSong> & { title: string; source: string },
  ) {
    const now = this.now();
    const song: StoredSong = {
      id: fields.id ?? randomUUID(),
      title: fields.title,
      artist: fields.artist ?? null,
      album: fields.album ?? null,
      durationMs: fields.durationMs ?? null,
      thumbnailUrl: fields.thumbnailUrl ?? null,
      source: fields.source,
      sourceId: fields.sourceId ?? null,
      sourceAccountId: fields.sourceAccountId ?? null,
      sourceUrl: fields.sourceUrl ?? null,
      addedByUserId: fields.addedByUserId ?? null,
      permissionConfirmedAt: fields.permissionConfirmedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.songs.set(song.id, song);
    return song;
  }

  private createAsset(
    songId: string,
    fields: Omit<AudioAssetRecord, 'id' | 'createdAt'>,
  ) {
    if (
      [...this.assets.values()].some((a) => a.storageKey === fields.storageKey)
    )
      throw new Error('unique storageKey');
    const asset = {
      ...fields,
      id: randomUUID(),
      createdAt: this.now(),
      songId,
    };
    this.assets.set(asset.id, asset);
    return asset;
  }

  private createJob(
    songId: string,
    inputAssetId: string,
    kind: ProcessingJobRecord['kind'] = 'SEPARATION',
    maxAttempts = 3,
  ): ProcessingJobRecord {
    const now = this.now();
    const job: ProcessingJobRecord = {
      id: randomUUID(),
      songId,
      inputAssetId,
      kind,
      status: 'QUEUED',
      progress: 0,
      attempt: 1,
      maxAttempts,
      errorCode: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      enqueuedAt: null,
      startedAt: null,
      finishedAt: null,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  private touch<T extends { updatedAt: Date }>(
    record: T,
    patch: Partial<T>,
  ): T {
    return Object.assign(record, patch, { updatedAt: this.now() });
  }

  async findSong(id: string) {
    return this.song(id);
  }

  async findSongByOriginalChecksum(checksum: string) {
    const asset = [...this.assets.values()].find(
      (a) => a.role === 'ORIGINAL' && a.checksum === checksum,
    );
    return asset ? this.song(asset.songId) : null;
  }

  async createUploadedSong(
    input: Parameters<SongRepository['createUploadedSong']>[0],
  ) {
    if (
      [...this.assets.values()].some((a) => a.storageKey === input.storageKey)
    )
      return null;
    const song = this.createSong(input);
    const asset = this.createAsset(song.id, {
      role: 'ORIGINAL',
      status: 'READY',
      acquisitionMethod: input.acquisitionMethod,
      permittedUse: true,
      storageKey: input.storageKey,
      checksum: input.checksum,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
    });
    this.createJob(song.id, asset.id);
    return this.song(song.id);
  }

  async findSongsByYouTubeVideoIds(videoIds: string[]) {
    const wanted = new Set(videoIds);
    return [...this.songs.values()]
      .filter(
        (s) => s.source === 'youtube' && s.sourceId && wanted.has(s.sourceId),
      )
      .map((s) => this.song(s.id)!);
  }

  async findYouTubeAcquisitionByVideoId(videoId: string) {
    const song = [...this.songs.values()].find(
      (s) => s.source === 'youtube' && s.sourceId === videoId,
    );
    if (!song) return null;
    const job =
      [...this.acquisitions.values()].find((j) => j.songId === song.id) ?? null;
    return { song: this.song(song.id)!, job };
  }

  async createYouTubeAcquisition(
    input: Parameters<SongRepository['createYouTubeAcquisition']>[0],
  ) {
    if (await this.findYouTubeAcquisitionByVideoId(input.video.providerId))
      return null;
    const song = this.createSong({
      id: input.songId,
      title: input.video.title,
      artist: input.video.artist,
      durationMs: input.video.durationMs,
      source: 'youtube',
      sourceId: input.video.providerId,
      sourceAccountId: input.video.providerAccountId,
      sourceUrl: input.video.sourceUrl,
      addedByUserId: input.addedByUserId,
      permissionConfirmedAt: input.permissionConfirmedAt,
    });
    const now = this.now();
    this.acquisitions.set(input.acquisitionJobId, {
      id: input.acquisitionJobId,
      songId: song.id,
      status: 'QUEUED',
      progress: 0,
      attempt: 1,
      maxAttempts: 3,
      permissionConfirmed: true,
      storageKey: input.storageKey,
      errorCode: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      enqueuedAt: null,
      startedAt: null,
      finishedAt: null,
    });
    return this.findYouTubeAcquisition(input.acquisitionJobId);
  }

  async findYouTubeAcquisition(id: string): Promise<AcquisitionContext | null> {
    const job = this.acquisitions.get(id);
    return job ? { job: { ...job }, song: this.song(job.songId)! } : null;
  }

  async updateYouTubeAcquisition(
    input: Parameters<SongRepository['updateYouTubeAcquisition']>[0],
  ) {
    const job = this.acquisitions.get(input.id);
    if (
      !job ||
      job.attempt !== input.attempt ||
      !['QUEUED', 'RUNNING'].includes(job.status)
    )
      return null;
    this.touch(job, {
      status: input.status,
      progress: input.progress,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage ?? null,
      startedAt:
        job.startedAt ?? (input.status === 'RUNNING' ? this.now() : null),
      finishedAt: input.status === 'FAILED' ? this.now() : null,
    });
    return { ...job };
  }

  async completeYouTubeAcquisition(
    input: Parameters<SongRepository['completeYouTubeAcquisition']>[0],
  ) {
    const job = this.acquisitions.get(input.id);
    if (
      !job ||
      job.attempt !== input.attempt ||
      !['QUEUED', 'RUNNING'].includes(job.status)
    )
      return null;
    this.touch(job, {
      status: 'SUCCEEDED',
      progress: 100,
      finishedAt: this.now(),
    });
    const asset = this.createAsset(job.songId, {
      role: 'ORIGINAL',
      status: 'READY',
      acquisitionMethod: 'YOUTUBE_YT_DLP_FFMPEG',
      permittedUse: true,
      storageKey: input.output.storageKey,
      checksum: input.output.checksum,
      mimeType: input.output.mimeType,
      sizeBytes: input.output.sizeBytes,
    });
    const processing = this.createJob(job.songId, asset.id);
    return {
      acquisition: (await this.findYouTubeAcquisition(input.id))!,
      processing: (await this.findProcessingJob(processing.id))!,
    };
  }

  async resetYouTubeAcquisitionForRetry(
    input: Parameters<SongRepository['resetYouTubeAcquisitionForRetry']>[0],
  ) {
    const job = this.acquisitions.get(input.id);
    if (!job || job.status !== 'FAILED' || job.attempt !== input.fromAttempt)
      return null;
    this.touch(job, {
      status: 'QUEUED',
      attempt: input.fromAttempt + 1,
      progress: 0,
      storageKey: input.storageKey,
      errorCode: null,
      errorMessage: null,
      enqueuedAt: null,
      startedAt: null,
      finishedAt: null,
    });
    return this.findYouTubeAcquisition(input.id);
  }

  async markYouTubeAcquisitionEnqueued(id: string, attempt: number) {
    const job = this.acquisitions.get(id);
    if (job && job.attempt === attempt && !job.enqueuedAt)
      job.enqueuedAt = this.now();
  }

  async findUndispatchedYouTubeAcquisitions(before: Date) {
    const result: AcquisitionContext[] = [];
    for (const job of this.acquisitions.values())
      if (job.status === 'QUEUED' && !job.enqueuedAt && job.updatedAt < before)
        result.push((await this.findYouTubeAcquisition(job.id))!);
    return result;
  }

  async findStalledYouTubeAcquisitions(before: Date) {
    return [...this.acquisitions.values()]
      .filter((job) => job.status === 'RUNNING' && job.updatedAt < before)
      .map((job) => ({ ...job }));
  }

  async findLyrics(songId: string) {
    return this.lyrics.get(songId) ?? null;
  }

  async setLyricsOffset(songId: string, offsetMs: number) {
    const current = this.lyrics.get(songId);
    if (!current) return null;
    const next = { ...current, offsetMs };
    this.lyrics.set(songId, next);
    return next;
  }

  async saveLyrics(input: Parameters<SongRepository['saveLyrics']>[0]) {
    const record: LyricsRecord = {
      id: randomUUID(),
      songId: input.songId,
      provider: input.provider ?? 'LRCLIB',
      status: input.status,
      language: input.language,
      rawSyncedLyrics: input.rawSyncedLyrics,
      plainLyrics: input.plainLyrics,
      providerId: input.providerId,
      offsetMs: 0,
      fetchedAt: this.now(),
      lines: input.lines,
    };
    this.lyrics.set(input.songId, record);
    return record;
  }

  async findProcessingJob(id: string): Promise<ProcessingJobContext | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    return {
      job: { ...job },
      song: this.song(job.songId)!,
      inputAsset: this.assets.get(job.inputAssetId)!,
    };
  }

  async createTranscriptionJob(
    input: Parameters<SongRepository['createTranscriptionJob']>[0],
  ) {
    const active = [...this.jobs.values()].some(
      (j) =>
        j.songId === input.songId &&
        j.kind === 'TRANSCRIPTION' &&
        (j.status === 'QUEUED' || j.status === 'RUNNING'),
    );
    if (active) return null;
    const job = this.createJob(
      input.songId,
      input.inputAssetId,
      'TRANSCRIPTION',
      input.maxAttempts,
    );
    return this.findProcessingJob(job.id);
  }

  async findLatestTranscriptionJob(songId: string) {
    return (
      [...this.jobs.values()]
        .filter((j) => j.songId === songId && j.kind === 'TRANSCRIPTION')
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ??
      null
    );
  }

  async completeTranscriptionJob(
    input: Parameters<SongRepository['completeTranscriptionJob']>[0],
  ) {
    const job = this.jobs.get(input.id);
    if (
      !job ||
      job.kind !== 'TRANSCRIPTION' ||
      job.attempt !== input.attempt ||
      (job.status !== 'QUEUED' && job.status !== 'RUNNING')
    )
      return null;
    this.touch(job, {
      status: 'SUCCEEDED',
      progress: 100,
      finishedAt: this.now(),
      errorCode: null,
      errorMessage: null,
    });
    this.transcripts.set(job.songId, {
      ...input.transcript,
      songId: job.songId,
      jobId: job.id,
      createdAt: this.now(),
    });
    return job;
  }

  async findTranscript(songId: string) {
    return this.transcripts.get(songId) ?? null;
  }

  async updateProcessingJob(
    input: Parameters<SongRepository['updateProcessingJob']>[0],
  ) {
    const job = this.jobs.get(input.id);
    if (
      !job ||
      job.attempt !== input.attempt ||
      !['QUEUED', 'RUNNING'].includes(job.status)
    )
      return null;
    this.touch(job, {
      status: input.status,
      progress: input.progress,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage ?? null,
      startedAt:
        job.startedAt ?? (input.status === 'RUNNING' ? this.now() : null),
      finishedAt: input.status === 'FAILED' ? this.now() : null,
    });
    return { ...job };
  }

  async completeProcessingJob(
    input: Parameters<SongRepository['completeProcessingJob']>[0],
  ) {
    const job = this.jobs.get(input.id);
    if (
      !job ||
      job.attempt !== input.attempt ||
      !['QUEUED', 'RUNNING'].includes(job.status)
    )
      return null;
    this.touch(job, {
      status: 'SUCCEEDED',
      progress: 100,
      finishedAt: this.now(),
    });
    for (const output of input.outputs)
      this.createAsset(job.songId, {
        role: output.role,
        status: 'READY',
        acquisitionMethod: 'AUDIO_WORKER',
        permittedUse: true,
        storageKey: output.storageKey,
        checksum: output.checksum,
        mimeType: output.mimeType,
        sizeBytes: output.sizeBytes,
      });
    return { ...job };
  }

  async resetProcessingJobForRetry(input: { id: string; fromAttempt: number }) {
    const job = this.jobs.get(input.id);
    if (!job || job.status !== 'FAILED' || job.attempt !== input.fromAttempt)
      return null;
    this.touch(job, {
      status: 'QUEUED',
      attempt: input.fromAttempt + 1,
      progress: 0,
      errorCode: null,
      errorMessage: null,
      enqueuedAt: null,
      startedAt: null,
      finishedAt: null,
    });
    return this.findProcessingJob(input.id);
  }

  async markProcessingJobEnqueued(id: string, attempt: number) {
    const job = this.jobs.get(id);
    if (job && job.attempt === attempt && !job.enqueuedAt)
      job.enqueuedAt = this.now();
  }

  async findUndispatchedProcessingJobs(before: Date) {
    const result: ProcessingJobContext[] = [];
    for (const job of this.jobs.values())
      if (job.status === 'QUEUED' && !job.enqueuedAt && job.updatedAt < before)
        result.push((await this.findProcessingJob(job.id))!);
    return result;
  }

  async findStalledProcessingJobs(before: Date) {
    return [...this.jobs.values()]
      .filter((job) => job.status === 'RUNNING' && job.updatedAt < before)
      .map((job) => ({ ...job }));
  }
}

export class InMemoryStorage implements FileStorage {
  files = new Map<string, Uint8Array>();
  async write(key: string, contents: Uint8Array) {
    if (this.files.has(key)) return false;
    this.files.set(key, contents);
    return true;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
  async exists(key: string) {
    return this.files.has(key);
  }
  async read(key: string) {
    return Readable.from([this.files.get(key) ?? new Uint8Array()]);
  }
}

export const ALLOWED_CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';

export function wav(seed = 0): Buffer {
  const buffer = Buffer.alloc(64, seed);
  buffer.write('RIFF', 0, 'ascii');
  buffer.write('WAVE', 8, 'ascii');
  return buffer;
}

/** Wires the song-area use cases to in-memory ports with a controllable clock. */
export function makeSongs(options: { allowAnyChannel?: boolean } = {}) {
  let now = new Date('2026-12-17T12:00:00.000Z');
  const clock = { now: () => now };
  const repository = new InMemorySongRepository(clock.now);
  const storage = new InMemoryStorage();
  const audioJobs: AudioProcessingJobV1[] = [];
  const audioQueue = {
    fail: false,
    enqueue: vi.fn(async (job: AudioProcessingJobV1) => {
      if (audioQueue.fail) throw new Error('redis down');
      audioJobs.push(job);
    }),
  };
  const acquisitionJobs: YouTubeAcquisitionJobV1[] = [];
  const acquisitionQueue = {
    enqueue: vi.fn(async (job: YouTubeAcquisitionJobV1) => {
      acquisitionJobs.push(job);
    }),
  };
  const videos: YouTubeVideoMetadataProvider & {
    video: SongSearchResult | null;
  } = {
    video: null,
    getVideo: vi.fn(async () => videos.video),
  };
  const lyricsProvider = {
    find: vi.fn(async (): Promise<ProviderLyrics | null> => null),
    search: vi.fn(async (): Promise<ProviderLyrics[]> => []),
    getById: vi.fn(async (): Promise<ProviderLyrics | null> => null),
  };
  const search = {
    search: vi.fn(async () => ({ results: [], nextPageToken: null })),
  };
  const processing = new ProcessingUseCases(
    repository,
    storage,
    audioQueue,
    clock,
    {
      dispatchGraceMs: 60_000,
      stallTimeoutMs: 600_000,
    },
  );
  const acquisitions = new AcquisitionUseCases(
    repository,
    storage,
    videos,
    acquisitionQueue,
    processing,
    clock,
    {
      allowedChannelIds: new Set([ALLOWED_CHANNEL]),
      allowAnyChannel: options.allowAnyChannel,
      maxAudioBytes: 1024,
      dispatchGraceMs: 60_000,
      stallTimeoutMs: 600_000,
    },
  );
  const songs = new SongUseCases(
    repository,
    storage,
    search,
    lyricsProvider,
    processing,
    clock,
    1024,
  );
  return {
    repository,
    storage,
    audioQueue,
    audioJobs,
    acquisitionQueue,
    acquisitionJobs,
    videos,
    lyricsProvider,
    processing,
    acquisitions,
    songs,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    async upload(seed = 0) {
      return songs.uploadSong(
        { id: 'user-1' },
        { title: 'Song', permissionConfirmed: true, buffer: wav(seed) },
      );
    },
    /** Puts the worker outputs for the job's current attempt into storage. */
    async writeOutputs(jobId: string) {
      const { job, song } = (await repository.findProcessingJob(jobId))!;
      const prefix = `processed/${song.id}/${job.id}/attempt-${job.attempt}/`;
      await storage.write(`${prefix}instrumental.wav`, wav(1));
      await storage.write(`${prefix}vocals.wav`, wav(2));
      return [
        {
          role: 'INSTRUMENTAL' as const,
          storageKey: `${prefix}instrumental.wav`,
          mimeType: 'audio/wav',
          sizeBytes: 64,
          checksum: 'a'.repeat(64),
        },
        {
          role: 'VOCALS' as const,
          storageKey: `${prefix}vocals.wav`,
          mimeType: 'audio/wav',
          sizeBytes: 64,
          checksum: 'b'.repeat(64),
        },
      ];
    },
  };
}
