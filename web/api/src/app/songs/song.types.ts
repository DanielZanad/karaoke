export type AudioAssetRole =
  'ORIGINAL' | 'NORMALIZED' | 'INSTRUMENTAL' | 'VOCALS';
export type AudioAssetStatus = 'STORED' | 'PROCESSING' | 'READY' | 'FAILED';
export type ProcessingStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
/** SEPARATION: original → instrumental + vocals. TRANSCRIPTION: vocals → transcript. */
export type ProcessingKind = 'SEPARATION' | 'TRANSCRIPTION';
export type LyricsStatus = 'SYNCED' | 'UNSYNCED' | 'NOT_FOUND';
export type AcquisitionStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface AudioAssetRecord {
  id: string;
  role: AudioAssetRole;
  status: AudioAssetStatus;
  acquisitionMethod: string;
  permittedUse: boolean;
  storageKey: string;
  checksum: string | null;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
}

export interface ProcessingJobRecord {
  id: string;
  songId: string;
  inputAssetId: string;
  kind: ProcessingKind;
  status: ProcessingStatus;
  progress: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  enqueuedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface SongRecord {
  id: string;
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
  permissionConfirmedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  audioAssets: AudioAssetRecord[];
  /** Vocal separation jobs, newest first (transcriptions are not listed). */
  jobs: ProcessingJobRecord[];
  /** The YouTube acquisition that produced the original, if any. */
  acquisition: YouTubeAcquisitionJobRecord | null;
}

export interface SongSearchResult {
  provider: string;
  providerId: string;
  providerAccountId: string | null;
  title: string;
  artist: string;
  durationMs: number | null;
  thumbnailUrl: string | null;
  sourceUrl: string;
}

/** A search result with what the library knows about it. */
export interface SongSearchCandidate extends SongSearchResult {
  /** From an allowlisted channel, so it may be acquired. */
  acquirable: boolean;
  /** Set when this video is already in the library. */
  songId: string | null;
  /** Download state of the existing song, if any. */
  acquisitionStatus: AcquisitionStatus | null;
}

export interface YouTubeAcquisitionJobRecord {
  id: string;
  songId: string;
  status: AcquisitionStatus;
  progress: number;
  attempt: number;
  maxAttempts: number;
  permissionConfirmed: boolean;
  storageKey: string;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  enqueuedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface YouTubeAcquisitionJobV1 {
  contractVersion: 1;
  acquisitionJobId: string;
  songId: string;
  videoId: string;
  attempt: number;
  maxAttempts: number;
  storageKey: string;
}

export interface YouTubeAcquisitionOutput {
  storageKey: string;
  mimeType: 'audio/flac';
  sizeBytes: number;
  checksum: string;
}

export interface LyricsLineRecord {
  position: number;
  timestampMs: number;
  text: string;
}

export interface LyricsRecord {
  id: string;
  songId: string;
  provider: string;
  status: LyricsStatus;
  language: string | null;
  rawSyncedLyrics: string | null;
  plainLyrics: string | null;
  /** Provider's id for these lyrics, e.g. the LRCLIB track id. */
  providerId: string | null;
  /** Display shift for this song's audio: positive shows lines later. */
  offsetMs: number;
  fetchedAt: Date;
  /** The saved version these lyrics are a copy of; null for NOT_FOUND. */
  versionId: string | null;
  lines: LyricsLineRecord[];
}

/** A line of a saved lyrics version. */
export interface LyricsVersionLine {
  timestampMs: number;
  text: string;
}

/**
 * A saved, unchangeable lyrics version: a provider pick (with the
 * provider's original data), a transcript, or a hand-timed edit.
 */
export interface LyricsVersionRecord {
  id: string;
  songId: string;
  /** 1, 2, 3... per song. */
  number: number;
  /** LRCLIB, TRANSCRIPT or EDIT. */
  provider: string;
  providerId: string | null;
  status: LyricsStatus;
  language: string | null;
  rawSyncedLyrics: string | null;
  plainLyrics: string | null;
  lines: LyricsVersionLine[];
  /** The timing shift last used with this version. */
  offsetMs: number;
  note: string | null;
  basedOnVersionId: string | null;
  createdBy: { id: string; displayName: string } | null;
  createdAt: Date;
}

/** One lyrics option offered for a song. */
export interface LyricsCandidate {
  id: string;
  trackName: string;
  artistName: string;
  albumName: string | null;
  durationSeconds: number | null;
  synced: boolean;
  instrumental: boolean;
  /** When the first sung line starts in this version's timing. */
  firstLineMs: number | null;
  /** First few lines, to recognise the right version. */
  preview: string[];
  /** These are the song's current lyrics. */
  selected: boolean;
}

export interface ProcessingOutput {
  role: 'INSTRUMENTAL' | 'VOCALS' | 'TRANSCRIPT';
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
}

/** A separation output, stored as an audio asset. */
export type SeparatedOutput = ProcessingOutput & {
  role: 'INSTRUMENTAL' | 'VOCALS';
};

/** One line heard in the vocals, timed to the song's own audio. */
export interface TranscriptLine {
  startMs: number;
  text: string;
}

/** Contents of a transcript.v1 file. */
export interface TranscriptDocument {
  language: string | null;
  model: string;
  lines: TranscriptLine[];
}

export interface TranscriptRecord extends TranscriptDocument {
  songId: string;
  jobId: string;
  createdAt: Date;
}

/**
 * Whether lyrics can be, are being, or were transcribed from the song's
 * vocals. UNAVAILABLE until vocal separation has produced a vocals track.
 */
export interface TranscriptionState {
  status: 'UNAVAILABLE' | 'NONE' | ProcessingStatus;
  jobId: string | null;
  progress: number;
  errorMessage: string | null;
  language: string | null;
  /** The finished transcript as a lyrics option (id `transcript`). */
  candidate: LyricsCandidate | null;
}
