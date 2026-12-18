import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Clock } from '../shared/clock.js';
import {
  EDIT_PROVIDER,
  linesToLrc,
  lyricsChecksum,
  parseEditedLines,
  parseVersionNote,
} from './lyrics-versions.js';
import { parseLrc } from './parse-lrc.js';
import type { ProcessingUseCases } from './processing.use-cases.js';
import {
  InvalidAudioUploadError,
  InvalidLyricsRequestError,
  InvalidSearchQueryError,
  LyricsNotFoundError,
  ProcessingJobConflictError,
  SongInUseError,
  SongNotFoundError,
} from './song.errors.js';
import type {
  FileStorage,
  LyricsLookup,
  LyricsProvider,
  ProviderLyrics,
  SongRepository,
  SongSearchPage,
  SongSearchProvider,
} from './song.ports.js';
import type {
  AudioAssetRecord,
  AudioAssetRole,
  LyricsCandidate,
  LyricsRecord,
  LyricsVersionRecord,
  SongRecord,
  TranscriptionState,
  TranscriptRecord,
} from './song.types.js';
import {
  TRANSCRIPT_CANDIDATE_ID,
  TRANSCRIPT_PROVIDER,
  transcriptToLrc,
} from './transcript.js';

/** Lyrics options offered per song. */
export const LYRICS_CANDIDATE_LIMIT = 6;
/** Largest timing shift accepted, in either direction. */
export const MAX_LYRICS_OFFSET_MS = 120_000;

const SUPPORTED_AUDIO = [
  { mimeType: 'audio/wav', extension: 'wav' },
  { mimeType: 'audio/flac', extension: 'flac' },
  { mimeType: 'audio/ogg', extension: 'ogg' },
  { mimeType: 'audio/mpeg', extension: 'mp3' },
  { mimeType: 'audio/mp4', extension: 'm4a' },
] as const;

export function extensionForMimeType(mimeType: string): string {
  return (
    SUPPORTED_AUDIO.find((type) => type.mimeType === mimeType)?.extension ??
    'bin'
  );
}

function detectAudio(
  buffer: Uint8Array,
): (typeof SUPPORTED_AUDIO)[number] | null {
  if (buffer.length < 12) return null;
  const bytes = Buffer.from(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  if (
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WAVE'
  )
    return SUPPORTED_AUDIO[0];
  if (bytes.toString('ascii', 0, 4) === 'fLaC') return SUPPORTED_AUDIO[1];
  if (bytes.toString('ascii', 0, 4) === 'OggS') return SUPPORTED_AUDIO[2];
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return SUPPORTED_AUDIO[4];
  if (
    bytes.toString('ascii', 0, 3) === 'ID3' ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  )
    return SUPPORTED_AUDIO[3];
  return null;
}

export interface UploadInput {
  title: string;
  artist?: string;
  album?: string;
  metadataProvider?: string;
  sourceId?: string;
  sourceUrl?: string;
  thumbnailUrl?: string;
  durationMs?: number;
  permissionConfirmed: boolean;
  buffer: Uint8Array;
}

export interface UploadResult {
  song: SongRecord;
  /** True when identical audio (same SHA-256) was already in the library. */
  duplicate: boolean;
}

const MAX_LIBRARY = 500;

/** The signed-in host behind a change, recorded with lyrics versions. */
type Actor = { id: string };

/** Song library: discovery, uploads, playable assets and lyrics. */
export class SongUseCases {
  constructor(
    private readonly songs: SongRepository,
    private readonly storage: FileStorage,
    private readonly searchProvider: SongSearchProvider,
    private readonly lyricsProvider: LyricsProvider,
    private readonly processing: ProcessingUseCases,
    private readonly clock: Clock,
    private readonly maxUploadBytes: number,
  ) {}

  async searchSongs(
    query: string,
    limit = 10,
    pageToken?: string,
  ): Promise<SongSearchPage> {
    const normalized = query.trim();
    if (normalized.length < 2 || normalized.length > 200)
      throw new InvalidSearchQueryError(
        'Search query must contain between 2 and 200 characters',
      );
    if (pageToken !== undefined && !/^[A-Za-z0-9_-]{1,200}$/.test(pageToken))
      throw new InvalidSearchQueryError('pageToken is invalid');
    return this.searchProvider.search(
      normalized,
      Math.max(1, Math.min(20, limit)),
      pageToken,
    );
  }

  /**
   * Stores a permitted upload content-addressed by SHA-256 and starts
   * processing. Identical audio is never stored or processed twice: the
   * existing song is returned (and a failed processing job is retried).
   */
  async uploadSong(
    user: { id: string } | null,
    input: UploadInput,
  ): Promise<UploadResult> {
    const metadata = this.validateUpload(input);
    const detected = detectAudio(input.buffer);
    if (!detected)
      throw new InvalidAudioUploadError('Unsupported or invalid audio file');

    const checksum = createHash('sha256').update(input.buffer).digest('hex');
    const existing = await this.songs.findSongByOriginalChecksum(checksum);
    if (existing) return { song: await this.reuse(existing), duplicate: true };

    const storageKey = `original/${checksum.slice(0, 2)}/${checksum}.${detected.extension}`;
    // `false` means an identical object is already stored (e.g. left over by
    // an earlier failed request); content addressing makes reusing it safe.
    const wroteFile = await this.storage.write(storageKey, input.buffer);
    let song: SongRecord | null;
    try {
      song = await this.songs.createUploadedSong({
        ...metadata,
        addedByUserId: user?.id ?? null,
        permissionConfirmedAt: this.clock.now(),
        acquisitionMethod: 'USER_UPLOAD',
        storageKey,
        checksum,
        mimeType: detected.mimeType,
        sizeBytes: input.buffer.byteLength,
      });
    } catch (error) {
      if (wroteFile)
        await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    if (!song) {
      // A concurrent identical upload won the race.
      const winner = await this.songs.findSongByOriginalChecksum(checksum);
      if (!winner)
        throw new InvalidAudioUploadError('Upload conflicted; try again');
      return { song: await this.reuse(winner), duplicate: true };
    }

    const job = song.jobs[0];
    const context = job ? await this.songs.findProcessingJob(job.id) : null;
    if (context) await this.processing.dispatch(context);
    return { song: await this.getSong(song.id), duplicate: false };
  }

  /** The song library for hosts, newest first (at most `MAX_LIBRARY`). */
  listSongs(): Promise<SongRecord[]> {
    return this.songs.listSongs(MAX_LIBRARY);
  }

  async getSong(id: string): Promise<SongRecord> {
    const song = await this.songs.findSong(id);
    if (!song) throw new SongNotFoundError(`Song ${id} was not found`);
    return song;
  }

  /**
   * Removes a song from the library with its audio files. Refused while it is
   * queued or playing in an open party. Files a still-running worker writes
   * afterwards are removed by the storage sweep.
   */
  async deleteSong(id: string): Promise<void> {
    const result = await this.songs.deleteSong(id);
    if (result.status === 'not-found')
      throw new SongNotFoundError(`Song ${id} was not found`);
    if (result.status === 'in-use')
      throw new SongInUseError(
        'The song is queued or playing in an open party; remove it from the queue first',
      );
    const prefix = `processed/${id}/`;
    const keys = new Set([
      ...result.storageKeys,
      ...(await this.storage.list(prefix)).map((file) => file.key),
    ]);
    // Best effort: whatever cannot be removed now is left to the sweep.
    await Promise.all(
      [...keys].map((key) => this.storage.delete(key).catch(() => undefined)),
    );
    await this.storage
      .removeEmptyFolders(prefix, this.clock.now())
      .catch(() => undefined);
  }

  /** Opens a READY asset of the song for streaming. */
  async findAsset(songId: string, role: string): Promise<AudioAssetRecord> {
    const song = await this.getSong(songId);
    const wanted = role.toUpperCase() as AudioAssetRole;
    const asset = [...song.audioAssets]
      .reverse()
      .find(
        (candidate) =>
          candidate.role === wanted && candidate.status === 'READY',
      );
    if (!asset) throw new SongNotFoundError('Audio asset is not available');
    return asset;
  }

  async openAsset(
    songId: string,
    role: string,
    range?: { start: number; end: number },
  ): Promise<{ asset: AudioAssetRecord; stream: Readable; extension: string }> {
    const asset = await this.findAsset(songId, role);
    try {
      return {
        asset,
        stream: await this.storage.read(asset.storageKey, range),
        extension: extensionForMimeType(asset.mimeType),
      };
    } catch {
      throw new SongNotFoundError('Audio asset is not available in storage');
    }
  }

  /** Cached lyrics; fetched from the provider on first request. */
  async getLyrics(songId: string): Promise<LyricsRecord> {
    await this.getSong(songId);
    return (await this.songs.findLyrics(songId)) ?? this.refreshLyrics(songId);
  }

  async refreshLyrics(
    songId: string,
    user: Actor | null = null,
  ): Promise<LyricsRecord> {
    const song = await this.getSong(songId);
    return this.saveProviderLyrics(
      songId,
      await this.lyricsProvider.find(lyricsLookup(song)),
      user,
    );
  }

  /**
   * Up to six lyrics versions for the song, best match first. `query`
   * replaces the search text derived from the title (e.g. "artist song").
   */
  async lyricsCandidates(
    songId: string,
    query?: string,
  ): Promise<{ songDurationMs: number | null; candidates: LyricsCandidate[] }> {
    const song = await this.getSong(songId);
    const text = query?.trim();
    if (
      text !== undefined &&
      text !== '' &&
      (text.length < 2 || text.length > 200)
    )
      throw new InvalidLyricsRequestError(
        'Search text must contain between 2 and 200 characters',
      );
    const [found, current] = await Promise.all([
      this.lyricsProvider.search(
        { ...lyricsLookup(song), ...(text ? { query: text } : {}) },
        LYRICS_CANDIDATE_LIMIT,
      ),
      this.songs.findLyrics(songId),
    ]);
    return {
      songDurationMs: song.durationMs,
      candidates: found
        .filter((entry) => entry.id !== null)
        .slice(0, LYRICS_CANDIDATE_LIMIT)
        .map((entry) => toCandidate(entry, current?.providerId ?? null)),
    };
  }

  /** Replaces the song's lyrics with a provider entry; resets the timing shift. */
  async selectLyrics(
    songId: string,
    candidateId: unknown,
    user: Actor | null = null,
  ): Promise<LyricsRecord> {
    await this.getSong(songId);
    if (
      typeof candidateId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,50}$/.test(candidateId)
    )
      throw new InvalidLyricsRequestError('candidateId is invalid');
    if (candidateId === TRANSCRIPT_CANDIDATE_ID) {
      const transcript = await this.songs.findTranscript(songId);
      if (!transcript || transcript.lines.length === 0)
        throw new LyricsNotFoundError(
          'This song has no transcribed lyrics yet',
          'LYRICS_CANDIDATE_NOT_FOUND',
        );
      return this.saveTranscriptLyrics(transcript, user);
    }
    const found = await this.lyricsProvider.getById(candidateId);
    if (!found)
      throw new LyricsNotFoundError(
        'These lyrics are no longer available',
        'LYRICS_CANDIDATE_NOT_FOUND',
      );
    return this.saveProviderLyrics(songId, found, user);
  }

  /**
   * Where transcribing the song's vocals stands, with the finished
   * transcript offered as a lyrics option.
   */
  async transcription(songId: string): Promise<TranscriptionState> {
    const song = await this.getSong(songId);
    const [job, transcript, lyrics] = await Promise.all([
      this.songs.findLatestTranscriptionJob(songId),
      this.songs.findTranscript(songId),
      this.songs.findLyrics(songId),
    ]);
    const vocalsReady = song.audioAssets.some(
      (asset) => asset.role === 'VOCALS' && asset.status === 'READY',
    );
    const lines = transcript?.lines ?? [];
    return {
      status: !vocalsReady
        ? 'UNAVAILABLE'
        : job
          ? job.status
          : transcript
            ? 'SUCCEEDED'
            : 'NONE',
      jobId: job?.id ?? null,
      progress: job?.progress ?? 0,
      errorMessage: job?.status === 'FAILED' ? job.errorMessage : null,
      language: transcript?.language ?? null,
      candidate: transcript
        ? {
            id: TRANSCRIPT_CANDIDATE_ID,
            trackName: song.title,
            artistName: song.artist ?? '',
            albumName: null,
            durationSeconds:
              song.durationMs === null
                ? null
                : Math.round(song.durationMs / 1000),
            synced: lines.length > 0,
            instrumental: lines.length === 0,
            firstLineMs: lines[0]?.startMs ?? null,
            preview: lines.slice(0, 3).map((line) => line.text),
            selected:
              lyrics?.provider === TRANSCRIPT_PROVIDER &&
              lyrics.providerId === TRANSCRIPT_CANDIDATE_ID,
          }
        : null,
    };
  }

  /** Starts transcribing the vocals (or reports the run in progress). */
  async transcribe(songId: string): Promise<TranscriptionState> {
    await this.getSong(songId);
    await this.processing.requestTranscription(songId);
    return this.transcription(songId);
  }

  /** Every lyrics version the song has had, newest first. */
  async lyricsVersions(songId: string): Promise<{
    activeVersionId: string | null;
    versions: LyricsVersionRecord[];
  }> {
    await this.getSong(songId);
    const [lyrics, versions] = await Promise.all([
      this.songs.findLyrics(songId),
      this.songs.listLyricsVersions(songId),
    ]);
    return { activeVersionId: lyrics?.versionId ?? null, versions };
  }

  async lyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsVersionRecord> {
    await this.getSong(songId);
    const version = await this.songs.findLyricsVersion(songId, versionId);
    if (!version)
      throw new LyricsNotFoundError(
        'This lyrics version does not exist',
        'LYRICS_VERSION_NOT_FOUND',
      );
    return version;
  }

  /**
   * Saves lyrics timed in the editor as a new version and makes it active.
   * Times already include any shift, so the new version starts without one.
   * Earlier versions, including the provider's original, stay available.
   */
  async saveEditedLyrics(
    user: Actor,
    songId: string,
    input: { lines?: unknown; basedOnVersionId?: unknown; note?: unknown },
  ): Promise<LyricsRecord> {
    await this.getSong(songId);
    const timed = parseEditedLines(input.lines);
    const note = parseVersionNote(input.note);
    let basedOnVersionId: string | null = null;
    if (
      input.basedOnVersionId !== undefined &&
      input.basedOnVersionId !== null
    ) {
      if (typeof input.basedOnVersionId !== 'string')
        throw new InvalidLyricsRequestError('basedOnVersionId is invalid');
      basedOnVersionId = (
        await this.lyricsVersion(songId, input.basedOnVersionId)
      ).id;
    }
    const lines = timed.map((line, position) => ({ position, ...line }));
    const plainLyrics = timed.map((line) => line.text).join('\n');
    return this.songs.saveLyrics({
      songId,
      provider: EDIT_PROVIDER,
      status: 'SYNCED',
      language: basedOnVersionId
        ? (await this.lyricsVersion(songId, basedOnVersionId)).language
        : null,
      rawSyncedLyrics: linesToLrc(timed),
      plainLyrics,
      providerId: null,
      providerResponse: null,
      lines,
      checksum: lyricsChecksum({
        provider: EDIT_PROVIDER,
        providerId: null,
        status: 'SYNCED',
        plainLyrics,
        lines: timed,
      }),
      note,
      basedOnVersionId,
      createdByUserId: user.id,
    });
  }

  /** Makes an earlier version the song's lyrics again (nothing is deleted). */
  async restoreLyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsRecord> {
    await this.lyricsVersion(songId, versionId);
    const restored = await this.songs.activateLyricsVersion(songId, versionId);
    if (!restored)
      throw new LyricsNotFoundError(
        'This lyrics version does not exist',
        'LYRICS_VERSION_NOT_FOUND',
      );
    return restored;
  }

  /** Shifts when lines are shown for this song (positive = later). */
  async setLyricsOffset(
    songId: string,
    offsetMs: unknown,
  ): Promise<LyricsRecord> {
    await this.getSong(songId);
    if (
      typeof offsetMs !== 'number' ||
      !Number.isInteger(offsetMs) ||
      Math.abs(offsetMs) > MAX_LYRICS_OFFSET_MS
    )
      throw new InvalidLyricsRequestError(
        `offsetMs must be an integer between -${MAX_LYRICS_OFFSET_MS} and ${MAX_LYRICS_OFFSET_MS}`,
      );
    const saved = await this.songs.setLyricsOffset(songId, offsetMs);
    if (!saved)
      throw new LyricsNotFoundError('This song has no lyrics to adjust yet');
    return saved;
  }

  private saveProviderLyrics(
    songId: string,
    found: ProviderLyrics | null,
    user: Actor | null = null,
  ): Promise<LyricsRecord> {
    if (!found || found.instrumental)
      return this.songs.saveLyrics({
        songId,
        status: 'NOT_FOUND',
        language: null,
        rawSyncedLyrics: null,
        plainLyrics: null,
        providerId: found?.id ?? null,
        providerResponse: found?.providerResponse ?? null,
        lines: [],
      });
    const lines = found.syncedLyrics ? parseLrc(found.syncedLyrics) : [];
    const status = lines.length > 0 ? 'SYNCED' : 'UNSYNCED';
    return this.songs.saveLyrics({
      songId,
      status,
      language: found.language,
      rawSyncedLyrics: found.syncedLyrics,
      plainLyrics: found.plainLyrics,
      providerId: found.id,
      providerResponse: found.providerResponse,
      lines,
      checksum: lyricsChecksum({
        provider: 'LRCLIB',
        providerId: found.id,
        status,
        plainLyrics: found.plainLyrics,
        lines,
      }),
      createdByUserId: user?.id ?? null,
    });
  }

  /** Lyrics from the vocal transcript: timed to this audio, so no shift. */
  private saveTranscriptLyrics(
    transcript: TranscriptRecord,
    user: Actor | null = null,
  ): Promise<LyricsRecord> {
    const lines = transcript.lines.map((line, position) => ({
      position,
      timestampMs: line.startMs,
      text: line.text,
    }));
    const plainLyrics = transcript.lines.map((line) => line.text).join('\n');
    return this.songs.saveLyrics({
      songId: transcript.songId,
      provider: TRANSCRIPT_PROVIDER,
      status: 'SYNCED',
      language: transcript.language,
      rawSyncedLyrics: transcriptToLrc(transcript.lines),
      plainLyrics,
      providerId: TRANSCRIPT_CANDIDATE_ID,
      providerResponse: {
        source: 'vocal-transcript',
        jobId: transcript.jobId,
        model: transcript.model,
      },
      lines,
      checksum: lyricsChecksum({
        provider: TRANSCRIPT_PROVIDER,
        providerId: TRANSCRIPT_CANDIDATE_ID,
        status: 'SYNCED',
        plainLyrics,
        lines,
      }),
      createdByUserId: user?.id ?? null,
    });
  }

  /** Returns an existing song, retrying its processing if it had failed. */
  private async reuse(song: SongRecord): Promise<SongRecord> {
    const latest = song.jobs[0];
    if (latest?.status === 'FAILED' && latest.attempt < latest.maxAttempts) {
      try {
        await this.processing.retry(latest.id);
      } catch (error) {
        if (!(error instanceof ProcessingJobConflictError)) throw error;
      }
      return this.getSong(song.id);
    }
    return song;
  }

  private validateUpload(input: UploadInput) {
    if (
      typeof input.title !== 'string' ||
      typeof input.permissionConfirmed !== 'boolean' ||
      [
        input.artist,
        input.album,
        input.metadataProvider,
        input.sourceId,
        input.sourceUrl,
        input.thumbnailUrl,
      ].some((value) => value !== undefined && typeof value !== 'string')
    )
      throw new InvalidAudioUploadError('Upload metadata is invalid');
    const title = input.title.trim();
    const artist = input.artist?.trim() || null;
    const album = input.album?.trim() || null;
    const source =
      input.metadataProvider?.trim().toLowerCase() || 'user-upload';
    const sourceId = input.sourceId?.trim() || null;
    const sourceUrl = input.sourceUrl?.trim() || null;
    const thumbnailUrl = input.thumbnailUrl?.trim() || null;
    if (
      !title ||
      title.length > 500 ||
      (artist && artist.length > 500) ||
      (album && album.length > 500)
    )
      throw new InvalidAudioUploadError(
        'Song title is required and metadata must be 500 characters or fewer',
      );
    if (!input.permissionConfirmed)
      throw new InvalidAudioUploadError(
        'Confirm that you have permission to upload and process this audio',
      );
    if (
      source.length > 50 ||
      !!sourceId !== !!sourceUrl ||
      (sourceId && sourceId.length > 255) ||
      (source !== 'user-upload' && (!sourceId || !sourceUrl)) ||
      // YouTube songs are created only through the allowlisted acquisition flow.
      source === 'youtube'
    )
      throw new InvalidAudioUploadError(
        'Metadata provider information is invalid',
      );
    for (const [label, value] of [
      ['sourceUrl', sourceUrl],
      ['thumbnailUrl', thumbnailUrl],
    ] as const) {
      if (!value) continue;
      let valid = value.length <= 2048;
      try {
        valid &&= ['https:', 'http:'].includes(new URL(value).protocol);
      } catch {
        valid = false;
      }
      if (!valid)
        throw new InvalidAudioUploadError(
          `${label} must be a valid HTTP(S) URL`,
        );
    }
    if (
      input.durationMs !== undefined &&
      (!Number.isSafeInteger(input.durationMs) ||
        input.durationMs < 1 ||
        input.durationMs > 86_400_000)
    )
      throw new InvalidAudioUploadError(
        'durationMs must be a positive duration no longer than 24 hours',
      );
    if (
      input.buffer.byteLength === 0 ||
      input.buffer.byteLength > this.maxUploadBytes
    )
      throw new InvalidAudioUploadError(
        `Audio upload must be between 1 byte and ${this.maxUploadBytes} bytes`,
      );
    return {
      title,
      artist,
      album,
      durationMs: input.durationMs ?? null,
      thumbnailUrl,
      source,
      sourceId,
      sourceAccountId: null,
      sourceUrl,
    };
  }
}

function lyricsLookup(song: SongRecord): LyricsLookup {
  return {
    title: song.title,
    artist: song.artist ?? '',
    album: song.album,
    durationSeconds:
      song.durationMs === null ? null : Math.round(song.durationMs / 1000),
  };
}

function toCandidate(
  entry: ProviderLyrics,
  selectedId: string | null,
): LyricsCandidate {
  const lines = entry.syncedLyrics
    ? parseLrc(entry.syncedLyrics).filter((line) => line.text !== '')
    : [];
  const plain = (entry.plainLyrics ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    id: entry.id!,
    trackName: entry.trackName,
    artistName: entry.artistName,
    albumName: entry.albumName,
    durationSeconds: entry.durationSeconds,
    synced: lines.length > 0,
    instrumental: entry.instrumental,
    firstLineMs: lines[0]?.timestampMs ?? null,
    preview: (lines.length > 0 ? lines.map((line) => line.text) : plain).slice(
      0,
      3,
    ),
    selected: entry.id !== null && entry.id === selectedId,
  };
}
