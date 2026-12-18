import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AcquisitionContext,
  ProcessingJobContext,
  SongRepository,
  DeleteSongResult,
  StorageReferences,
} from '../../../app/songs/song.ports.js';
import { processingOutputPrefix } from '../../../app/songs/audio-job.js';
import type {
  AudioAssetRecord,
  LyricsRecord,
  ProcessingJobRecord,
  SeparatedOutput,
  SongRecord,
  SongSearchResult,
  TranscriptDocument,
  TranscriptLine,
  TranscriptRecord,
  YouTubeAcquisitionJobRecord,
  YouTubeAcquisitionOutput,
  LyricsVersionLine,
  LyricsVersionRecord,
} from '../../../app/songs/song.types.js';
import { PrismaService } from './prisma.service.js';

const songInclude = {
  audioAssets: { orderBy: { createdAt: 'asc' } },
  // Song status follows vocal separation; transcriptions are read separately.
  jobs: { where: { kind: 'SEPARATION' }, orderBy: { createdAt: 'desc' } },
  acquisitions: true,
} as const satisfies Prisma.SongInclude;

type PrismaSong = Prisma.SongGetPayload<{ include: typeof songInclude }>;
type PrismaAsset = Prisma.AudioAssetGetPayload<object>;
type PrismaJob = Prisma.ProcessingJobGetPayload<object>;
type PrismaAcquisition = Prisma.YouTubeAcquisitionJobGetPayload<object>;

const ACTIVE = ['QUEUED', 'RUNNING'] as const;

function mapAsset(asset: PrismaAsset): AudioAssetRecord {
  return {
    id: asset.id,
    role: asset.role,
    status: asset.status,
    acquisitionMethod: asset.acquisitionMethod,
    permittedUse: asset.permittedUse,
    storageKey: asset.storageKey,
    checksum: asset.checksum,
    mimeType: asset.mimeType,
    sizeBytes: Number(asset.sizeBytes),
    createdAt: asset.createdAt,
  };
}

function mapJob(job: PrismaJob): ProcessingJobRecord {
  return { ...job };
}

function mapAcquisition(job: PrismaAcquisition): YouTubeAcquisitionJobRecord {
  return { ...job };
}

function mapSong(song: PrismaSong): SongRecord {
  return {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album,
    durationMs: song.durationMs,
    thumbnailUrl: song.thumbnailUrl,
    source: song.source,
    sourceId: song.sourceId,
    sourceAccountId: song.sourceAccountId,
    sourceUrl: song.sourceUrl,
    addedByUserId: song.addedByUserId,
    permissionConfirmedAt: song.permissionConfirmedAt,
    createdAt: song.createdAt,
    updatedAt: song.updatedAt,
    audioAssets: song.audioAssets.map(mapAsset),
    jobs: song.jobs.map(mapJob),
    acquisition: song.acquisitions[0]
      ? mapAcquisition(song.acquisitions[0])
      : null,
  };
}

function mapLyrics(
  lyrics: Prisma.LyricsGetPayload<{ include: { lines: true } }>,
): LyricsRecord {
  return {
    id: lyrics.id,
    songId: lyrics.songId,
    provider: lyrics.provider,
    status: lyrics.status,
    language: lyrics.language,
    rawSyncedLyrics: lyrics.rawSyncedLyrics,
    plainLyrics: lyrics.plainLyrics,
    providerId: lyrics.providerId,
    offsetMs: lyrics.offsetMs,
    fetchedAt: lyrics.fetchedAt,
    versionId: lyrics.versionId,
    lines: [...lyrics.lines]
      .sort((a, b) => a.position - b.position)
      .map(({ position, timestampMs, text }) => ({
        position,
        timestampMs,
        text,
      })),
  };
}

const versionInclude = {
  createdBy: { select: { id: true, displayName: true } },
} as const;

function mapVersion(
  version: Prisma.LyricsVersionGetPayload<{ include: typeof versionInclude }>,
): LyricsVersionRecord {
  return {
    id: version.id,
    songId: version.songId,
    number: version.number,
    provider: version.provider,
    providerId: version.providerId,
    status: version.status,
    language: version.language,
    rawSyncedLyrics: version.rawSyncedLyrics,
    plainLyrics: version.plainLyrics,
    lines: Array.isArray(version.lines)
      ? (version.lines as unknown as LyricsVersionLine[])
      : [],
    offsetMs: version.offsetMs,
    note: version.note,
    basedOnVersionId: version.basedOnVersionId,
    createdBy: version.createdBy,
    createdAt: version.createdAt,
  };
}

const jsonOrNull = (value: unknown) =>
  value === null || value === undefined
    ? Prisma.JsonNull
    : (value as Prisma.InputJsonValue);

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class PrismaSongRepository implements SongRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findSong(id: string): Promise<SongRecord | null> {
    const song = await this.prisma.song.findUnique({
      where: { id },
      include: songInclude,
    });
    return song ? mapSong(song) : null;
  }

  async deleteSong(id: string): Promise<DeleteSongResult> {
    return this.prisma.$transaction(async (tx) => {
      // Lock the song row so a concurrent queue add waits for the outcome.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Song" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return { status: 'not-found' as const };
      const active = await tx.queueItem.findFirst({
        where: {
          songId: id,
          status: { in: ['QUEUED', 'PLAYING'] },
          party: { status: 'OPEN' },
        },
        select: { id: true },
      });
      if (active) return { status: 'in-use' as const };
      const assets = await tx.audioAsset.findMany({
        where: { songId: id },
        select: { storageKey: true },
      });
      // Finished queue entries keep the song row (onDelete: Restrict).
      await tx.queueItem.deleteMany({ where: { songId: id } });
      await tx.song.delete({ where: { id } });
      return {
        status: 'deleted' as const,
        storageKeys: assets.map((asset) => asset.storageKey),
      };
    });
  }

  async storageReferences(): Promise<StorageReferences> {
    // One snapshot: a job finishing between the reads cannot drop out of
    // both the in-flight and the referenced sets.
    const [assets, jobs, acquisitions] = await this.prisma.$transaction(
      [
        this.prisma.audioAsset.findMany({ select: { storageKey: true } }),
        this.prisma.processingJob.findMany({
          where: { status: { in: ['QUEUED', 'RUNNING'] } },
          select: { id: true, songId: true, attempt: true },
        }),
        this.prisma.youTubeAcquisitionJob.findMany({
          where: { status: { in: ['QUEUED', 'RUNNING'] } },
          select: { storageKey: true },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return {
      keys: new Set(assets.map((asset) => asset.storageKey)),
      inFlightPrefixes: [
        ...jobs.map((job) =>
          processingOutputPrefix(job.songId, job.id, job.attempt),
        ),
        ...acquisitions.map(
          (job) =>
            `${job.storageKey.slice(0, job.storageKey.lastIndexOf('/'))}/`,
        ),
      ],
    };
  }

  async findSongByOriginalChecksum(
    checksum: string,
  ): Promise<SongRecord | null> {
    const asset = await this.prisma.audioAsset.findFirst({
      where: { checksum, role: 'ORIGINAL' },
      orderBy: { createdAt: 'asc' },
      include: { song: { include: songInclude } },
    });
    return asset ? mapSong(asset.song) : null;
  }

  async createUploadedSong(
    input: Parameters<SongRepository['createUploadedSong']>[0],
  ): Promise<SongRecord | null> {
    try {
      const songId = await this.prisma.$transaction(async (tx) => {
        const song = await tx.song.create({
          data: {
            title: input.title,
            artist: input.artist,
            album: input.album,
            durationMs: input.durationMs,
            thumbnailUrl: input.thumbnailUrl,
            source: input.source,
            sourceId: input.sourceId,
            sourceAccountId: input.sourceAccountId,
            sourceUrl: input.sourceUrl,
            addedByUserId: input.addedByUserId,
            permissionConfirmedAt: input.permissionConfirmedAt,
            audioAssets: {
              create: {
                role: 'ORIGINAL',
                status: 'READY',
                acquisitionMethod: input.acquisitionMethod,
                permittedUse: true,
                storageKey: input.storageKey,
                checksum: input.checksum,
                mimeType: input.mimeType,
                sizeBytes: BigInt(input.sizeBytes),
              },
            },
          },
          include: { audioAssets: true },
        });
        await tx.processingJob.create({
          data: { songId: song.id, inputAssetId: song.audioAssets[0].id },
        });
        return song.id;
      });
      return this.findSong(songId);
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async listSongs(limit: number): Promise<SongRecord[]> {
    const songs = await this.prisma.song.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      include: songInclude,
    });
    return songs.map(mapSong);
  }

  async findSongsByYouTubeVideoIds(videoIds: string[]) {
    if (videoIds.length === 0) return [];
    const songs = await this.prisma.song.findMany({
      where: { source: 'youtube', sourceId: { in: videoIds } },
      include: songInclude,
    });
    return songs.map(mapSong);
  }

  async findYouTubeAcquisitionByVideoId(videoId: string) {
    const song = await this.prisma.song.findUnique({
      where: { source_sourceId: { source: 'youtube', sourceId: videoId } },
      include: songInclude,
    });
    if (!song) return null;
    return {
      song: mapSong(song),
      job: song.acquisitions[0] ? mapAcquisition(song.acquisitions[0]) : null,
    };
  }

  async createYouTubeAcquisition(input: {
    songId: string;
    acquisitionJobId: string;
    video: SongSearchResult;
    storageKey: string;
    addedByUserId: string | null;
    permissionConfirmedAt: Date;
  }): Promise<AcquisitionContext | null> {
    try {
      await this.prisma.song.create({
        data: {
          id: input.songId,
          title: input.video.title,
          artist: input.video.artist,
          durationMs: input.video.durationMs,
          thumbnailUrl: input.video.thumbnailUrl,
          source: 'youtube',
          sourceId: input.video.providerId,
          sourceAccountId: input.video.providerAccountId,
          sourceUrl: input.video.sourceUrl,
          addedByUserId: input.addedByUserId,
          permissionConfirmedAt: input.permissionConfirmedAt,
          acquisitions: {
            create: {
              id: input.acquisitionJobId,
              permissionConfirmed: true,
              storageKey: input.storageKey,
            },
          },
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
    return this.findYouTubeAcquisition(input.acquisitionJobId);
  }

  async findYouTubeAcquisition(id: string): Promise<AcquisitionContext | null> {
    const result = await this.prisma.youTubeAcquisitionJob.findUnique({
      where: { id },
      include: { song: { include: songInclude } },
    });
    if (!result) return null;
    const { song, ...job } = result;
    return { song: mapSong(song), job: mapAcquisition(job) };
  }

  async updateYouTubeAcquisition(input: {
    id: string;
    attempt: number;
    status: 'RUNNING' | 'FAILED';
    progress: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<YouTubeAcquisitionJobRecord | null> {
    const now = new Date();
    const where = { id: input.id, attempt: input.attempt };
    const update = await this.prisma.youTubeAcquisitionJob.updateMany({
      where: { ...where, status: { in: [...ACTIVE] } },
      data: {
        status: input.status,
        progress: input.progress,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        ...(input.status === 'FAILED' ? { finishedAt: now } : {}),
      },
    });
    if (update.count === 0) return null;
    if (input.status === 'RUNNING')
      await this.prisma.youTubeAcquisitionJob.updateMany({
        where: { ...where, startedAt: null },
        data: { startedAt: now },
      });
    const job = await this.prisma.youTubeAcquisitionJob.findUnique({
      where: { id: input.id },
    });
    return job ? mapAcquisition(job) : null;
  }

  async completeYouTubeAcquisition(input: {
    id: string;
    attempt: number;
    output: YouTubeAcquisitionOutput;
  }) {
    const processingJobId = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.youTubeAcquisitionJob.updateMany({
        where: {
          id: input.id,
          attempt: input.attempt,
          status: { in: [...ACTIVE] },
        },
        data: {
          status: 'SUCCEEDED',
          progress: 100,
          errorCode: null,
          errorMessage: null,
          finishedAt: new Date(),
        },
      });
      if (updated.count === 0) return null;
      const job = await tx.youTubeAcquisitionJob.findUniqueOrThrow({
        where: { id: input.id },
      });
      const asset = await tx.audioAsset.create({
        data: {
          songId: job.songId,
          role: 'ORIGINAL',
          status: 'READY',
          acquisitionMethod: 'YOUTUBE_YT_DLP_FFMPEG',
          permittedUse: true,
          storageKey: input.output.storageKey,
          checksum: input.output.checksum,
          mimeType: input.output.mimeType,
          sizeBytes: BigInt(input.output.sizeBytes),
        },
      });
      const processing = await tx.processingJob.create({
        data: { songId: job.songId, inputAssetId: asset.id },
      });
      return processing.id;
    });
    if (!processingJobId) return null;
    const [acquisition, processing] = await Promise.all([
      this.findYouTubeAcquisition(input.id),
      this.findProcessingJob(processingJobId),
    ]);
    if (!acquisition || !processing) return null;
    return { acquisition, processing };
  }

  async resetYouTubeAcquisitionForRetry(input: {
    id: string;
    fromAttempt: number;
    maxAttempts: number;
    storageKey: string;
  }): Promise<AcquisitionContext | null> {
    const updated = await this.prisma.youTubeAcquisitionJob.updateMany({
      where: { id: input.id, status: 'FAILED', attempt: input.fromAttempt },
      data: {
        status: 'QUEUED',
        attempt: input.fromAttempt + 1,
        maxAttempts: input.maxAttempts,
        progress: 0,
        storageKey: input.storageKey,
        errorCode: null,
        errorMessage: null,
        enqueuedAt: null,
        startedAt: null,
        finishedAt: null,
      },
    });
    return updated.count === 0 ? null : this.findYouTubeAcquisition(input.id);
  }

  async markYouTubeAcquisitionEnqueued(
    id: string,
    attempt: number,
  ): Promise<void> {
    await this.prisma.youTubeAcquisitionJob.updateMany({
      where: { id, attempt, enqueuedAt: null },
      data: { enqueuedAt: new Date() },
    });
  }

  async findWaitingYouTubeAcquisitions(
    before: Date,
  ): Promise<AcquisitionContext[]> {
    const jobs = await this.prisma.youTubeAcquisitionJob.findMany({
      where: { status: 'QUEUED', updatedAt: { lt: before } },
      include: { song: { include: songInclude } },
      orderBy: { updatedAt: 'asc' },
      take: 100,
    });
    return jobs.map(({ song, ...job }) => ({
      song: mapSong(song),
      job: mapAcquisition(job),
    }));
  }

  async findStalledYouTubeAcquisitions(
    before: Date,
  ): Promise<YouTubeAcquisitionJobRecord[]> {
    const jobs = await this.prisma.youTubeAcquisitionJob.findMany({
      where: { status: 'RUNNING', updatedAt: { lt: before } },
      take: 50,
    });
    return jobs.map(mapAcquisition);
  }

  async findLyrics(songId: string): Promise<LyricsRecord | null> {
    const lyrics = await this.prisma.lyrics.findUnique({
      where: { songId },
      include: { lines: true },
    });
    return lyrics ? mapLyrics(lyrics) : null;
  }

  async setLyricsOffset(
    songId: string,
    offsetMs: number,
  ): Promise<LyricsRecord | null> {
    const count = await this.prisma.$transaction(async (tx) => {
      const lyrics = await tx.lyrics.findUnique({
        where: { songId },
        select: { versionId: true },
      });
      if (!lyrics) return 0;
      await tx.lyrics.update({ where: { songId }, data: { offsetMs } });
      // Remembered with the version, so restoring it brings the shift back.
      if (lyrics.versionId)
        await tx.lyricsVersion.update({
          where: { id: lyrics.versionId },
          data: { offsetMs },
        });
      return 1;
    });
    return count === 0 ? null : this.findLyrics(songId);
  }

  async saveLyrics(
    input: Parameters<SongRepository['saveLyrics']>[0],
  ): Promise<LyricsRecord> {
    const saved = await this.prisma.$transaction(async (tx) => {
      // Serializes version numbering per song.
      await tx.$queryRaw`SELECT id FROM "Song" WHERE id = ${input.songId}::uuid FOR UPDATE`;
      let version: { id: string; offsetMs: number } | null = null;
      if (input.status !== 'NOT_FOUND') {
        if (!input.checksum) throw new Error('A lyrics checksum is required');
        version = await tx.lyricsVersion.findFirst({
          where: { songId: input.songId, checksum: input.checksum },
          select: { id: true, offsetMs: true },
        });
        if (!version) {
          const last = await tx.lyricsVersion.aggregate({
            where: { songId: input.songId },
            _max: { number: true },
          });
          version = await tx.lyricsVersion.create({
            data: {
              songId: input.songId,
              number: (last._max.number ?? 0) + 1,
              provider: input.provider ?? 'LRCLIB',
              providerId: input.providerId,
              status: input.status,
              language: input.language,
              rawSyncedLyrics: input.rawSyncedLyrics,
              plainLyrics: input.plainLyrics,
              providerResponse: jsonOrNull(input.providerResponse),
              lines: input.lines.map(({ timestampMs, text }) => ({
                timestampMs,
                text,
              })),
              checksum: input.checksum,
              note: input.note ?? null,
              basedOnVersionId: input.basedOnVersionId ?? null,
              createdByUserId: input.createdByUserId ?? null,
            },
            select: { id: true, offsetMs: true },
          });
        }
      }
      const fields = {
        provider: input.provider ?? 'LRCLIB',
        status: input.status,
        language: input.language,
        rawSyncedLyrics: input.rawSyncedLyrics,
        plainLyrics: input.plainLyrics,
        providerId: input.providerId,
        providerResponse: jsonOrNull(input.providerResponse),
        // A version brings back its own shift; new lyrics start without one.
        offsetMs: version?.offsetMs ?? 0,
        versionId: version?.id ?? null,
      };
      return tx.lyrics.upsert({
        where: { songId: input.songId },
        create: {
          songId: input.songId,
          ...fields,
          lines: { create: input.lines },
        },
        update: {
          ...fields,
          fetchedAt: new Date(),
          lines: { deleteMany: {}, create: input.lines },
        },
        include: { lines: true },
      });
    });
    return mapLyrics(saved);
  }

  async listLyricsVersions(songId: string): Promise<LyricsVersionRecord[]> {
    const versions = await this.prisma.lyricsVersion.findMany({
      where: { songId },
      orderBy: { number: 'desc' },
      include: versionInclude,
    });
    return versions.map(mapVersion);
  }

  async findLyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsVersionRecord | null> {
    const version = await this.prisma.lyricsVersion.findFirst({
      where: { id: versionId, songId },
      include: versionInclude,
    });
    return version ? mapVersion(version) : null;
  }

  async activateLyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsRecord | null> {
    const version = await this.prisma.lyricsVersion.findFirst({
      where: { id: versionId, songId },
    });
    if (!version) return null;
    const lines = (
      Array.isArray(version.lines)
        ? (version.lines as unknown as LyricsVersionLine[])
        : []
    ).map((line, position) => ({ position, ...line }));
    const fields = {
      provider: version.provider,
      status: version.status,
      language: version.language,
      rawSyncedLyrics: version.rawSyncedLyrics,
      plainLyrics: version.plainLyrics,
      providerId: version.providerId,
      providerResponse: jsonOrNull(version.providerResponse),
      offsetMs: version.offsetMs,
      versionId: version.id,
    };
    const saved = await this.prisma.lyrics.upsert({
      where: { songId },
      create: { songId, ...fields, lines: { create: lines } },
      update: {
        ...fields,
        fetchedAt: new Date(),
        lines: { deleteMany: {}, create: lines },
      },
      include: { lines: true },
    });
    return mapLyrics(saved);
  }

  async findProcessingJob(id: string): Promise<ProcessingJobContext | null> {
    const result = await this.prisma.processingJob.findUnique({
      where: { id },
      include: { song: { include: songInclude }, inputAsset: true },
    });
    if (!result) return null;
    const { song, inputAsset, ...job } = result;
    return {
      job: mapJob(job),
      song: mapSong(song),
      inputAsset: mapAsset(inputAsset),
    };
  }

  async createTranscriptionJob(input: {
    songId: string;
    inputAssetId: string;
    maxAttempts: number;
  }): Promise<ProcessingJobContext | null> {
    const jobId = await this.prisma.$transaction(async (tx) => {
      // Serializes concurrent requests for the same song.
      await tx.$queryRaw`SELECT id FROM "Song" WHERE id = ${input.songId}::uuid FOR UPDATE`;
      const active = await tx.processingJob.findFirst({
        where: {
          songId: input.songId,
          kind: 'TRANSCRIPTION',
          status: { in: [...ACTIVE] },
        },
        select: { id: true },
      });
      if (active) return null;
      const job = await tx.processingJob.create({
        data: {
          songId: input.songId,
          inputAssetId: input.inputAssetId,
          kind: 'TRANSCRIPTION',
          maxAttempts: input.maxAttempts,
        },
      });
      return job.id;
    });
    return jobId ? this.findProcessingJob(jobId) : null;
  }

  async findLatestTranscriptionJob(
    songId: string,
  ): Promise<ProcessingJobRecord | null> {
    const job = await this.prisma.processingJob.findFirst({
      where: { songId, kind: 'TRANSCRIPTION' },
      orderBy: { createdAt: 'desc' },
    });
    return job ? mapJob(job) : null;
  }

  async completeTranscriptionJob(input: {
    id: string;
    attempt: number;
    transcript: TranscriptDocument;
  }): Promise<ProcessingJobRecord | null> {
    const completed = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.processingJob.updateMany({
        where: {
          id: input.id,
          attempt: input.attempt,
          kind: 'TRANSCRIPTION',
          status: { in: [...ACTIVE] },
        },
        data: {
          status: 'SUCCEEDED',
          progress: 100,
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });
      if (updated.count === 0) return false;
      const job = await tx.processingJob.findUniqueOrThrow({
        where: { id: input.id },
      });
      const fields = {
        jobId: job.id,
        language: input.transcript.language,
        model: input.transcript.model,
        lines: input.transcript.lines as unknown as Prisma.InputJsonValue,
      };
      await tx.vocalTranscript.upsert({
        where: { songId: job.songId },
        create: { songId: job.songId, ...fields },
        update: { ...fields, createdAt: new Date() },
      });
      return true;
    });
    if (!completed) return null;
    const job = await this.prisma.processingJob.findUnique({
      where: { id: input.id },
    });
    return job ? mapJob(job) : null;
  }

  async findTranscript(songId: string): Promise<TranscriptRecord | null> {
    const transcript = await this.prisma.vocalTranscript.findUnique({
      where: { songId },
    });
    if (!transcript) return null;
    return {
      songId: transcript.songId,
      jobId: transcript.jobId,
      language: transcript.language,
      model: transcript.model,
      lines: transcript.lines as unknown as TranscriptLine[],
      createdAt: transcript.createdAt,
    };
  }

  async updateProcessingJob(input: {
    id: string;
    attempt: number;
    status: 'RUNNING' | 'FAILED';
    progress: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<ProcessingJobRecord | null> {
    const now = new Date();
    const where = { id: input.id, attempt: input.attempt };
    const update = await this.prisma.processingJob.updateMany({
      where: { ...where, status: { in: [...ACTIVE] } },
      data: {
        status: input.status,
        progress: input.progress,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        ...(input.status === 'FAILED' ? { finishedAt: now } : {}),
      },
    });
    if (update.count === 0) return null;
    if (input.status === 'RUNNING')
      await this.prisma.processingJob.updateMany({
        where: { ...where, startedAt: null },
        data: { startedAt: now },
      });
    const job = await this.prisma.processingJob.findUnique({
      where: { id: input.id },
    });
    return job ? mapJob(job) : null;
  }

  async completeProcessingJob(input: {
    id: string;
    attempt: number;
    outputs: SeparatedOutput[];
  }): Promise<ProcessingJobRecord | null> {
    const completed = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.processingJob.updateMany({
        where: {
          id: input.id,
          attempt: input.attempt,
          status: { in: [...ACTIVE] },
        },
        data: {
          status: 'SUCCEEDED',
          progress: 100,
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null,
        },
      });
      if (updated.count === 0) return false;
      const job = await tx.processingJob.findUniqueOrThrow({
        where: { id: input.id },
      });
      // No skipDuplicates: a missing output must fail the whole transaction.
      await tx.audioAsset.createMany({
        data: input.outputs.map((output) => ({
          songId: job.songId,
          role: output.role,
          status: 'READY' as const,
          acquisitionMethod: 'AUDIO_WORKER',
          permittedUse: true,
          storageKey: output.storageKey,
          checksum: output.checksum,
          mimeType: output.mimeType,
          sizeBytes: BigInt(output.sizeBytes),
        })),
      });
      return true;
    });
    if (!completed) return null;
    const job = await this.prisma.processingJob.findUnique({
      where: { id: input.id },
    });
    return job ? mapJob(job) : null;
  }

  async resetProcessingJobForRetry(input: {
    id: string;
    fromAttempt: number;
    maxAttempts: number;
  }): Promise<ProcessingJobContext | null> {
    const updated = await this.prisma.processingJob.updateMany({
      where: { id: input.id, status: 'FAILED', attempt: input.fromAttempt },
      data: {
        status: 'QUEUED',
        attempt: input.fromAttempt + 1,
        maxAttempts: input.maxAttempts,
        progress: 0,
        errorCode: null,
        errorMessage: null,
        enqueuedAt: null,
        startedAt: null,
        finishedAt: null,
      },
    });
    return updated.count === 0 ? null : this.findProcessingJob(input.id);
  }

  async markProcessingJobEnqueued(id: string, attempt: number): Promise<void> {
    await this.prisma.processingJob.updateMany({
      where: { id, attempt, enqueuedAt: null },
      data: { enqueuedAt: new Date() },
    });
  }

  async findWaitingProcessingJobs(
    before: Date,
  ): Promise<ProcessingJobContext[]> {
    const jobs = await this.prisma.processingJob.findMany({
      where: { status: 'QUEUED', updatedAt: { lt: before } },
      include: { song: { include: songInclude }, inputAsset: true },
      orderBy: { updatedAt: 'asc' },
      take: 100,
    });
    return jobs.map(({ song, inputAsset, ...job }) => ({
      job: mapJob(job),
      song: mapSong(song),
      inputAsset: mapAsset(inputAsset),
    }));
  }

  async findStalledProcessingJobs(
    before: Date,
  ): Promise<ProcessingJobRecord[]> {
    const jobs = await this.prisma.processingJob.findMany({
      where: { status: 'RUNNING', updatedAt: { lt: before } },
      take: 50,
    });
    return jobs.map(mapJob);
  }
}
