import type { Readable } from 'node:stream';
import type {
  AudioAssetRecord,
  LyricsLineRecord,
  LyricsRecord,
  LyricsStatus,
  LyricsVersionRecord,
  ProcessingJobRecord,
  SeparatedOutput,
  SongRecord,
  SongSearchResult,
  TranscriptDocument,
  TranscriptRecord,
  YouTubeAcquisitionJobRecord,
  YouTubeAcquisitionJobV1,
  YouTubeAcquisitionOutput,
} from './song.types.js';

export const SONG_REPOSITORY = Symbol('SONG_REPOSITORY');
export const SONG_SEARCH_PROVIDER = Symbol('SONG_SEARCH_PROVIDER');
export const FILE_STORAGE = Symbol('FILE_STORAGE');
export const AUDIO_JOB_QUEUE = Symbol('AUDIO_JOB_QUEUE');
export const LYRICS_PROVIDER = Symbol('LYRICS_PROVIDER');
export const YOUTUBE_VIDEO_PROVIDER = Symbol('YOUTUBE_VIDEO_PROVIDER');
export const YOUTUBE_ACQUISITION_QUEUE = Symbol('YOUTUBE_ACQUISITION_QUEUE');

export interface ProcessingJobContext {
  job: ProcessingJobRecord;
  song: SongRecord;
  inputAsset: AudioAssetRecord;
}

export interface AcquisitionContext {
  song: SongRecord;
  job: YouTubeAcquisitionJobRecord;
}

/**
 * Persistence for songs, assets, jobs and lyrics. State-changing methods are
 * conditional (compare-and-set on id + attempt + status) and return null when
 * the precondition no longer holds, so concurrent callbacks cannot corrupt
 * state; the business rules themselves live in the use cases.
 */
export interface SongRepository {
  findSong(id: string): Promise<SongRecord | null>;
  /**
   * Deletes a song with its assets, jobs, lyrics and past queue entries.
   * Refused (`in-use`) while it is queued or playing in an open party.
   * Returns the asset keys so the caller can remove the files.
   */
  deleteSong(id: string): Promise<DeleteSongResult>;
  /** The library, newest first. */
  listSongs(limit: number): Promise<SongRecord[]>;
  storageReferences(): Promise<StorageReferences>;
  /** The song owning an ORIGINAL asset with this content hash, if any. */
  findSongByOriginalChecksum(checksum: string): Promise<SongRecord | null>;
  /**
   * Creates the song, its ORIGINAL asset and a QUEUED processing job in one
   * transaction. Returns null if the content-addressed storage key already
   * belongs to another asset (a concurrent identical upload).
   */
  createUploadedSong(input: {
    title: string;
    artist: string | null;
    album: string | null;
    durationMs: number | null;
    thumbnailUrl: string | null;
    source: string;
    sourceId: string | null;
    sourceAccountId: string | null;
    sourceUrl: string | null;
    addedByUserId: string | null;
    permissionConfirmedAt: Date;
    acquisitionMethod: string;
    storageKey: string;
    checksum: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<SongRecord | null>;

  /** Songs that came from any of these YouTube videos (one query). */
  findSongsByYouTubeVideoIds(videoIds: string[]): Promise<SongRecord[]>;
  findYouTubeAcquisitionByVideoId(videoId: string): Promise<{
    song: SongRecord;
    job: YouTubeAcquisitionJobRecord | null;
  } | null>;
  /** Returns null when a song for this video already exists (race). */
  createYouTubeAcquisition(input: {
    songId: string;
    acquisitionJobId: string;
    video: SongSearchResult;
    storageKey: string;
    addedByUserId: string | null;
    permissionConfirmedAt: Date;
  }): Promise<AcquisitionContext | null>;
  findYouTubeAcquisition(id: string): Promise<AcquisitionContext | null>;
  /** RUNNING/FAILED for the given attempt while QUEUED or RUNNING. */
  updateYouTubeAcquisition(input: {
    id: string;
    attempt: number;
    status: 'RUNNING' | 'FAILED';
    progress: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<YouTubeAcquisitionJobRecord | null>;
  /**
   * Marks the attempt SUCCEEDED and, in the same transaction, creates the
   * ORIGINAL asset and a QUEUED processing job for it.
   */
  completeYouTubeAcquisition(input: {
    id: string;
    attempt: number;
    output: YouTubeAcquisitionOutput;
  }): Promise<{
    acquisition: AcquisitionContext;
    processing: ProcessingJobContext;
  } | null>;
  /** FAILED → QUEUED with the next attempt number and its storage key. */
  resetYouTubeAcquisitionForRetry(input: {
    id: string;
    fromAttempt: number;
    /** Raised when a person retries past the automatic limit. */
    maxAttempts: number;
    storageKey: string;
  }): Promise<AcquisitionContext | null>;
  markYouTubeAcquisitionEnqueued(id: string, attempt: number): Promise<void>;
  /**
   * QUEUED attempts last changed before `before`, oldest first: never put on
   * the queue (`enqueuedAt` null), or put there and still waiting.
   */
  findWaitingYouTubeAcquisitions(before: Date): Promise<AcquisitionContext[]>;
  /** RUNNING attempts without a status update since `before`. */
  findStalledYouTubeAcquisitions(
    before: Date,
  ): Promise<YouTubeAcquisitionJobRecord[]>;

  findLyrics(songId: string): Promise<LyricsRecord | null>;
  /** Null when the song has no lyrics record. */
  setLyricsOffset(
    songId: string,
    offsetMs: number,
  ): Promise<LyricsRecord | null>;
  /**
   * Makes these the song's lyrics. Unless NOT_FOUND, they are also kept as a
   * version: a new one numbered after the song's last, or, when a version
   * with the same `checksum` exists, that one (made active again, with its
   * timing shift). New versions start without a shift.
   */
  saveLyrics(input: {
    songId: string;
    /** Defaults to LRCLIB. */
    provider?: string;
    status: LyricsStatus;
    language: string | null;
    rawSyncedLyrics: string | null;
    plainLyrics: string | null;
    providerId: string | null;
    providerResponse: unknown;
    lines: LyricsLineRecord[];
    /** Content identity (`lyricsChecksum`); required unless NOT_FOUND. */
    checksum?: string;
    note?: string | null;
    basedOnVersionId?: string | null;
    createdByUserId?: string | null;
  }): Promise<LyricsRecord>;
  /** The song's versions, newest first. */
  listLyricsVersions(songId: string): Promise<LyricsVersionRecord[]>;
  findLyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsVersionRecord | null>;
  /** Makes a saved version the song's lyrics again, with its timing shift. */
  activateLyricsVersion(
    songId: string,
    versionId: string,
  ): Promise<LyricsRecord | null>;

  findProcessingJob(id: string): Promise<ProcessingJobContext | null>;
  /**
   * Creates a QUEUED TRANSCRIPTION job for the song's vocals. Returns null
   * when the song already has one QUEUED or RUNNING.
   */
  createTranscriptionJob(input: {
    songId: string;
    inputAssetId: string;
    maxAttempts: number;
  }): Promise<ProcessingJobContext | null>;
  findLatestTranscriptionJob(
    songId: string,
  ): Promise<ProcessingJobRecord | null>;
  /** Marks the attempt SUCCEEDED and replaces the song's transcript atomically. */
  completeTranscriptionJob(input: {
    id: string;
    attempt: number;
    transcript: TranscriptDocument;
  }): Promise<ProcessingJobRecord | null>;
  findTranscript(songId: string): Promise<TranscriptRecord | null>;
  /** RUNNING/FAILED for the given attempt while QUEUED or RUNNING. */
  updateProcessingJob(input: {
    id: string;
    attempt: number;
    status: 'RUNNING' | 'FAILED';
    progress: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<ProcessingJobRecord | null>;
  /** Marks the attempt SUCCEEDED and registers the output assets atomically. */
  completeProcessingJob(input: {
    id: string;
    attempt: number;
    outputs: SeparatedOutput[];
  }): Promise<ProcessingJobRecord | null>;
  /** FAILED → QUEUED with attempt + 1. */
  resetProcessingJobForRetry(input: {
    id: string;
    fromAttempt: number;
    /** Raised when a person retries past the automatic limit. */
    maxAttempts: number;
  }): Promise<ProcessingJobContext | null>;
  markProcessingJobEnqueued(id: string, attempt: number): Promise<void>;
  /** Like `findWaitingYouTubeAcquisitions`, for processing jobs. */
  findWaitingProcessingJobs(before: Date): Promise<ProcessingJobContext[]>;
  findStalledProcessingJobs(before: Date): Promise<ProcessingJobRecord[]>;
}

export interface SongSearchPage {
  results: SongSearchResult[];
  /** Opaque provider cursor for the next page, or null on the last page. */
  nextPageToken: string | null;
}

export interface SongSearchProvider {
  search(
    query: string,
    limit: number,
    pageToken?: string,
  ): Promise<SongSearchPage>;
}

export interface YouTubeVideoMetadataProvider {
  getVideo(videoId: string): Promise<SongSearchResult | null>;
}

export interface YouTubeAcquisitionQueue {
  enqueue(job: YouTubeAcquisitionJobV1): Promise<void>;
  /** See `AudioJobQueue.isQueued`. */
  isQueued(jobId: string, attempt: number): Promise<boolean>;
}

export interface FileStorage {
  /**
   * Writes a new object. Returns false (without overwriting) when the key
   * already exists; content-addressed keys make that an identical object.
   */
  write(key: string, contents: Uint8Array): Promise<boolean>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Streams an object, optionally a byte range (inclusive). */
  read(key: string, range?: { start: number; end: number }): Promise<Readable>;
  /** Every object under a prefix (recursively), e.g. `processed/`. */
  list(prefix: string): Promise<StoredObject[]>;
  /** Removes empty folders under a prefix last changed before `before`. */
  removeEmptyFolders(prefix: string, before: Date): Promise<void>;
}

export interface StoredObject {
  key: string;
  sizeBytes: number;
  modifiedAt: Date;
}

/**
 * What the database says about storage, read as one consistent snapshot:
 * keys that assets point to, and the folders that queued or running job
 * attempts may still write into.
 */
export interface StorageReferences {
  keys: Set<string>;
  inFlightPrefixes: string[];
}

export type DeleteSongResult =
  | { status: 'deleted'; storageKeys: string[] }
  | { status: 'not-found' }
  | { status: 'in-use' };

export interface AudioJobQueue {
  enqueue(job: AudioProcessingJobV1): Promise<void>;
  /**
   * Whether the queue still holds this attempt (false after the queue lost
   * its data, e.g. Redis was emptied). Throws when the queue is unreachable.
   */
  isQueued(jobId: string, attempt: number): Promise<boolean>;
}

export interface LyricsLookup {
  title: string;
  artist: string;
  album: string | null;
  durationSeconds: number | null;
}

/** Throw ProviderUnavailableError when the provider cannot be reached. */
export interface LyricsProvider {
  /** Best single match, used when a song's lyrics are first requested. */
  find(input: LyricsLookup): Promise<ProviderLyrics | null>;
  /** Ranked options; `query` replaces the text derived from the song. */
  search(
    input: LyricsLookup & { query?: string },
    limit: number,
  ): Promise<ProviderLyrics[]>;
  getById(id: string): Promise<ProviderLyrics | null>;
}

export interface AudioProcessingJobV1 {
  contractVersion: 1;
  jobId: string;
  songId: string;
  mode: 'remove-vocals' | 'transcribe-vocals';
  attempt: number;
  maxAttempts: number;
  input: {
    storageKey: string;
    sha256: string;
    mimeType: string;
  };
  outputs: Array<{
    role: 'instrumental' | 'vocals' | 'transcript';
    storageKey: string;
    format: 'wav' | 'json';
  }>;
  createdAt: string;
}

export interface ProviderLyrics {
  id: string | null;
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSeconds: number | null;
  language: string | null;
  syncedLyrics: string | null;
  plainLyrics: string | null;
  instrumental: boolean;
  providerResponse: unknown;
}
