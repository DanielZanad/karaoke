import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Express, Response } from 'express';
import type { PublicUser } from '../../app/auth/auth.use-cases.js';
import { ForbiddenError } from '../../app/shared/application.errors.js';
import {
  SONG_USE_CASES,
  ASSET_URL_SIGNER,
  ACQUISITION_USE_CASES,
} from '../../app/songs/songs.module-tokens.js';
import type { AcquisitionUseCases } from '../../app/songs/acquisition.use-cases.js';
import type {
  LyricsVersionRecord,
  SongRecord,
} from '../../app/songs/song.types.js';
import { SongUseCases } from '../../app/songs/song.use-cases.js';
import type { AssetUrlSigner } from '../auth/asset-url.signer.js';
import { CurrentUser, MemberAuthGuard, UserAuthGuard } from './auth.guards.js';

const ASSET_ROLES = new Set(['original', 'instrumental', 'vocals']);

function playbackState(song: SongRecord, instrumentalReady: boolean) {
  if (instrumentalReady) return 'READY';
  const latestJob = song.jobs[0];
  if (latestJob) return latestJob.status;
  switch (song.acquisition?.status) {
    case 'QUEUED':
    case 'RUNNING':
      return 'DOWNLOADING';
    case 'FAILED':
      return 'FAILED';
    case 'SUCCEEDED':
      // Processing is created with the successful callback; this is brief.
      return 'QUEUED';
    default:
      return 'NO_AUDIO';
  }
}

export function songDto(song: SongRecord) {
  const instrumentalReady = song.audioAssets.some(
    (asset) => asset.role === 'INSTRUMENTAL' && asset.status === 'READY',
  );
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
    createdAt: song.createdAt,
    /**
     * READY when an instrumental can be played; otherwise the processing job
     * state, or DOWNLOADING / FAILED while a YouTube acquisition is pending.
     */
    playback: playbackState(song, instrumentalReady),
    acquisition: song.acquisition
      ? {
          id: song.acquisition.id,
          status: song.acquisition.status,
          progress: song.acquisition.progress,
          attempt: song.acquisition.attempt,
          maxAttempts: song.acquisition.maxAttempts,
          errorCode: song.acquisition.errorCode,
          errorMessage: song.acquisition.errorMessage,
        }
      : null,
    audioAssets: song.audioAssets.map((asset) => ({
      id: asset.id,
      role: asset.role,
      status: asset.status,
      acquisitionMethod: asset.acquisitionMethod,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      createdAt: asset.createdAt,
    })),
    processingJobs: song.jobs.map((job) => ({
      id: job.id,
      status: job.status,
      progress: job.progress,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    })),
  };
}

/** Parses a single `bytes=a-b` range; null when absent, throws when unsatisfiable. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start: number;
  let end: number;
  if (match[1] === '') {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) throw new RangeError('Unsatisfiable range');
  return { start, end };
}

function versionSummaryDto(version: LyricsVersionRecord) {
  return {
    id: version.id,
    number: version.number,
    provider: version.provider,
    providerId: version.providerId,
    status: version.status,
    language: version.language,
    offsetMs: version.offsetMs,
    note: version.note,
    basedOnVersionId: version.basedOnVersionId,
    createdBy: version.createdBy?.displayName ?? null,
    createdAt: version.createdAt,
    lineCount: version.lines.length,
    firstLineMs: version.lines.find((line) => line.text)?.timestampMs ?? null,
    preview: version.lines
      .filter((line) => line.text)
      .slice(0, 2)
      .map((line) => line.text),
  };
}

@Controller('songs')
export class SongsController {
  constructor(
    @Inject(SONG_USE_CASES) private readonly songs: SongUseCases,
    @Inject(ASSET_URL_SIGNER) private readonly signer: AssetUrlSigner,
    @Inject(ACQUISITION_USE_CASES)
    private readonly acquisitions: AcquisitionUseCases,
  ) {}

  /** The library for the host's song list, newest first. */
  @Get()
  @UseGuards(UserAuthGuard)
  async list() {
    return { songs: (await this.songs.listSongs()).map(songDto) };
  }

  @Get('search')
  @UseGuards(UserAuthGuard)
  async search(
    @Query('q') query = '',
    @Query('limit') limit = '10',
    @Query('pageToken') pageToken?: string,
  ) {
    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 20)
      throw new BadRequestException(
        'limit must be an integer between 1 and 20',
      );
    const page = await this.songs.searchSongs(
      query,
      parsedLimit,
      pageToken || undefined,
    );
    return {
      results: await this.acquisitions.annotate(page.results),
      nextPageToken: page.nextPageToken,
    };
  }

  @Post('uploads')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(UserAuthGuard)
  @UseInterceptors(FileInterceptor('audio'))
  async upload(
    @CurrentUser() user: PublicUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, string | undefined> = {},
  ) {
    if (!file)
      throw new BadRequestException(
        'An audio file is required in the "audio" field',
      );
    const result = await this.songs.uploadSong(user, {
      title: body.title ?? '',
      artist: body.artist,
      album: body.album,
      metadataProvider: body.provider,
      sourceId: body.providerId,
      sourceUrl: body.sourceUrl,
      thumbnailUrl: body.thumbnailUrl,
      durationMs:
        body.durationMs === undefined || body.durationMs === ''
          ? undefined
          : Number(body.durationMs),
      permissionConfirmed: body.permissionConfirmed === 'true',
      buffer: file.buffer,
    });
    return { duplicate: result.duplicate, song: songDto(result.song) };
  }

  @Get(':songId')
  @UseGuards(MemberAuthGuard)
  async getSong(@Param('songId', new ParseUUIDPipe()) songId: string) {
    return songDto(await this.songs.getSong(songId));
  }

  /** Removes the song and its audio files (409 SONG_IN_USE while queued). */
  @Delete(':songId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(UserAuthGuard)
  async deleteSong(@Param('songId', new ParseUUIDPipe()) songId: string) {
    await this.songs.deleteSong(songId);
  }

  @Get(':songId/lyrics')
  @UseGuards(MemberAuthGuard)
  lyrics(@Param('songId', new ParseUUIDPipe()) songId: string) {
    return this.songs.getLyrics(songId);
  }

  @Post(':songId/lyrics/refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  refreshLyrics(
    @CurrentUser() user: PublicUser,
    @Param('songId', new ParseUUIDPipe()) songId: string,
  ) {
    return this.songs.refreshLyrics(songId, user);
  }

  /** Up to six lyrics versions to choose from; `q` overrides the search text. */
  @Get(':songId/lyrics/candidates')
  @UseGuards(UserAuthGuard)
  lyricsCandidates(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Query('q') query?: string,
  ) {
    return this.songs.lyricsCandidates(songId, query);
  }

  /** Uses the chosen version (fetched again from the provider by id). */
  @Post(':songId/lyrics/select')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  selectLyrics(
    @CurrentUser() user: PublicUser,
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Body() body: { candidateId?: unknown } | undefined,
  ) {
    return this.songs.selectLyrics(songId, body?.candidateId, user);
  }

  /** Every lyrics version of the song, newest first (without their lines). */
  @Get(':songId/lyrics/versions')
  @UseGuards(UserAuthGuard)
  async lyricsVersions(@Param('songId', new ParseUUIDPipe()) songId: string) {
    const { activeVersionId, versions } =
      await this.songs.lyricsVersions(songId);
    return { activeVersionId, versions: versions.map(versionSummaryDto) };
  }

  /** One version with its lines (and plain text, to time unsynced lyrics). */
  @Get(':songId/lyrics/versions/:versionId')
  @UseGuards(UserAuthGuard)
  async lyricsVersion(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
  ) {
    const version = await this.songs.lyricsVersion(songId, versionId);
    return {
      ...versionSummaryDto(version),
      lines: version.lines,
      plainLyrics: version.plainLyrics,
    };
  }

  /**
   * Saves lyrics timed in the editor as a new active version:
   * `{ lines: [{ timestampMs, text }], basedOnVersionId?, note? }`.
   */
  @Post(':songId/lyrics/versions')
  @UseGuards(UserAuthGuard)
  saveLyricsVersion(
    @CurrentUser() user: PublicUser,
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Body()
    body:
      | { lines?: unknown; basedOnVersionId?: unknown; note?: unknown }
      | undefined,
  ) {
    return this.songs.saveEditedLyrics(user, songId, body ?? {});
  }

  /** Makes an earlier version the song's lyrics again. */
  @Post(':songId/lyrics/versions/:versionId/restore')
  @HttpCode(HttpStatus.OK)
  @UseGuards(UserAuthGuard)
  restoreLyricsVersion(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
  ) {
    return this.songs.restoreLyricsVersion(songId, versionId);
  }

  /** Whether lyrics transcribed from the song's vocals exist or are coming. */
  @Get(':songId/lyrics/transcription')
  @UseGuards(UserAuthGuard)
  transcription(@Param('songId', new ParseUUIDPipe()) songId: string) {
    return this.songs.transcription(songId);
  }

  /** Transcribes the separated vocals; the result becomes a lyrics option. */
  @Post(':songId/lyrics/transcription')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(UserAuthGuard)
  transcribe(@Param('songId', new ParseUUIDPipe()) songId: string) {
    return this.songs.transcribe(songId);
  }

  /** Shifts the lyrics timing for this song's audio (positive = later). */
  @Put(':songId/lyrics/offset')
  @UseGuards(UserAuthGuard)
  setLyricsOffset(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Body() body: { offsetMs?: unknown } | undefined,
  ) {
    return this.songs.setLyricsOffset(songId, body?.offsetMs);
  }

  /** Returns a short-lived URL that an `<audio>` element can stream and seek. */
  @Get(':songId/assets/:role/url')
  @UseGuards(MemberAuthGuard)
  async assetUrl(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Param('role') role: string,
  ) {
    if (!ASSET_ROLES.has(role.toLowerCase()))
      throw new BadRequestException('Unknown asset role');
    const asset = await this.songs.findAsset(songId, role);
    const { expires, signature } = this.signer.sign(songId, role);
    return {
      url: `/songs/${songId}/assets/${role.toLowerCase()}?expires=${expires}&signature=${signature}`,
      expiresAt: new Date(expires * 1000),
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    };
  }

  @Get(':songId/assets/:role')
  async asset(
    @Param('songId', new ParseUUIDPipe()) songId: string,
    @Param('role') role: string,
    @Query('expires') expires: string | undefined,
    @Query('signature') signature: string | undefined,
    @Headers('range') rangeHeader: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    if (
      !ASSET_ROLES.has(role.toLowerCase()) ||
      !this.signer.verify(songId, role, expires, signature)
    )
      throw new ForbiddenError(
        'Asset URL is invalid or expired',
        'INVALID_ASSET_URL',
      );
    const asset = await this.songs.findAsset(songId, role);
    let range: { start: number; end: number } | null;
    try {
      range = parseRange(rangeHeader, asset.sizeBytes);
    } catch {
      response.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
      response.setHeader('Content-Range', `bytes */${asset.sizeBytes}`);
      return new StreamableFile(Buffer.alloc(0));
    }
    const opened = await this.songs.openAsset(songId, role, range ?? undefined);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Cache-Control', 'private, max-age=3600');
    if (range) {
      response.status(HttpStatus.PARTIAL_CONTENT);
      response.setHeader(
        'Content-Range',
        `bytes ${range.start}-${range.end}/${asset.sizeBytes}`,
      );
    }
    return new StreamableFile(opened.stream, {
      type: asset.mimeType,
      length: range ? range.end - range.start + 1 : asset.sizeBytes,
      disposition: `inline; filename="${role.toLowerCase()}.${opened.extension}"`,
    });
  }
}
