export type PartyStatus = 'OPEN' | 'CLOSED';
export type ParticipantRole = 'HOST' | 'GUEST';
export type ParticipantStatus = 'ACTIVE' | 'DISCONNECTED' | 'LEFT';
export type QueueItemStatus =
  'QUEUED' | 'PLAYING' | 'PLAYED' | 'SKIPPED' | 'REMOVED';
export type PlaybackStatus = 'IDLE' | 'PLAYING' | 'PAUSED';

export interface PartySettings {
  allowDuplicateRequests: boolean;
  /** Max QUEUED requests per participant; null means unlimited. */
  maxQueuedPerParticipant: number | null;
}

/**
 * Host-authoritative playback state. When PLAYING, clients reconstruct the
 * live position as `positionMs + (now - updatedAt)`.
 */
export interface PlaybackState {
  status: PlaybackStatus;
  queueItemId: string | null;
  positionMs: number;
  updatedAt: Date;
  version: number;
}

export interface PartyRecord {
  id: string;
  roomCode: string;
  name: string;
  status: PartyStatus;
  hostUserId: string;
  settings: PartySettings;
  playback: PlaybackState;
  createdAt: Date;
  closedAt: Date | null;
}

export interface ParticipantRecord {
  id: string;
  partyId: string;
  userId: string | null;
  role: ParticipantRole;
  status: ParticipantStatus;
  displayName: string;
  joinedAt: Date;
  lastSeenAt: Date;
  leftAt: Date | null;
}

export interface QueueSongSummary {
  id: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
  thumbnailUrl: string | null;
  /** An instrumental asset is READY and the song can be played now. */
  playable: boolean;
  /** Acquisition or processing is still in progress. */
  processing: boolean;
}

export interface QueueItemRecord {
  id: string;
  partyId: string;
  song: QueueSongSummary;
  requestedById: string;
  singerIds: string[];
  status: QueueItemStatus;
  position: number;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
}

/** An authenticated participant acting inside its party. */
export interface ParticipantContext {
  party: PartyRecord;
  participant: ParticipantRecord;
}

/** One of a host's parties, with the counts the party list shows. */
export interface PartySummary {
  party: PartyRecord;
  /** Guests who ever joined, and those who have not left. */
  guestCount: number;
  activeGuestCount: number;
  /** Songs waiting in the queue, and songs sung to the end. */
  queuedCount: number;
  playedCount: number;
}

export interface PartySnapshot {
  party: PartyRecord;
  self: ParticipantRecord;
  participants: ParticipantRecord[];
  queue: QueueItemRecord[];
  /** Songs sung to the end, by the participant who sang them. */
  songsSung: Record<string, number>;
  serverTime: Date;
}
