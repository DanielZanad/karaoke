import type {
  ParticipantRecord,
  ParticipantRole,
  ParticipantStatus,
  PartyRecord,
  PartySettings,
  PartySummary,
  PlaybackState,
  QueueItemRecord,
  QueueItemStatus,
  QueueSongSummary,
} from './party.types.js';

export const PARTY_REPOSITORY = Symbol('PARTY_REPOSITORY');
export const PARTY_EVENT_PUBLISHER = Symbol('PARTY_EVENT_PUBLISHER');
export const PARTY_USE_CASES = Symbol('PARTY_USE_CASES');
export const QUEUE_USE_CASES = Symbol('QUEUE_USE_CASES');
export const PLAYBACK_USE_CASES = Symbol('PLAYBACK_USE_CASES');
export const MICROPHONE_USE_CASES = Symbol('MICROPHONE_USE_CASES');

/** Persistence operations, scoped to one transaction when used in `exclusive`. */
export interface PartyStore {
  findParty(id: string): Promise<PartyRecord | null>;
  findPartyByRoomCode(roomCode: string): Promise<PartyRecord | null>;
  /**
   * Atomically creates the party and its HOST participant. Returns null when
   * the room code is already taken.
   */
  createParty(input: {
    roomCode: string;
    name: string;
    settings: PartySettings;
    host: { userId: string; displayName: string; tokenHash: string };
  }): Promise<{ party: PartyRecord; host: ParticipantRecord } | null>;
  updateParty(
    id: string,
    patch: Partial<{
      name: string;
      status: PartyRecord['status'];
      closedAt: Date | null;
      settings: PartySettings;
      playback: PlaybackState;
    }>,
  ): Promise<PartyRecord>;

  findParticipant(id: string): Promise<ParticipantRecord | null>;
  findParticipantByTokenHash(hash: string): Promise<ParticipantRecord | null>;
  findParticipantByUser(
    partyId: string,
    userId: string,
  ): Promise<ParticipantRecord | null>;
  listParticipants(partyId: string): Promise<ParticipantRecord[]>;
  createParticipant(input: {
    partyId: string;
    userId: string | null;
    role: ParticipantRole;
    displayName: string;
    tokenHash: string;
  }): Promise<ParticipantRecord>;
  updateParticipant(
    id: string,
    patch: Partial<{
      status: ParticipantStatus;
      lastSeenAt: Date;
      leftAt: Date | null;
      tokenHash: string | null;
    }>,
  ): Promise<ParticipantRecord>;

  findSong(songId: string): Promise<QueueSongSummary | null>;
  /** Items of the party with the given statuses, ordered by position. */
  listQueueItems(
    partyId: string,
    statuses: QueueItemStatus[],
  ): Promise<QueueItemRecord[]>;
  /** Songs played to the end, counted for each of their singers. */
  countSongsSung(partyId: string): Promise<Record<string, number>>;
  findQueueItem(id: string): Promise<QueueItemRecord | null>;
  createQueueItem(input: {
    partyId: string;
    songId: string;
    requestedById: string;
    singerIds: string[];
    position: number;
  }): Promise<QueueItemRecord>;
  updateQueueItem(
    id: string,
    patch: Partial<{
      status: QueueItemStatus;
      startedAt: Date | null;
      endedAt: Date | null;
    }>,
  ): Promise<QueueItemRecord>;
  /** Assigns positions 0..n-1 following the given order. */
  setQueuePositions(partyId: string, orderedIds: string[]): Promise<void>;
}

export interface PartyRepository extends PartyStore {
  /** Songs that can be sung now or are being prepared, newest first. */
  listSingableSongs(limit: number): Promise<QueueSongSummary[]>;
  /** The host's most recent parties, newest first. */
  listHostParties(hostUserId: string, limit: number): Promise<PartySummary[]>;
  /**
   * Runs `work` in a transaction holding an exclusive lock on the party, so
   * queue and playback mutations of one party are serialized.
   */
  exclusive<T>(
    partyId: string,
    work: (store: PartyStore) => Promise<T>,
  ): Promise<T>;
}

export type PartyEvent =
  | { type: 'party:participant-joined'; participant: ParticipantRecord }
  | { type: 'party:participant-updated'; participant: ParticipantRecord }
  | {
      type: 'party:participant-left';
      participant: ParticipantRecord;
      reason: 'left' | 'removed';
    }
  | { type: 'party:updated'; party: PartyRecord }
  | { type: 'party:closed'; party: PartyRecord }
  | {
      type: 'queue:song-added';
      item: QueueItemRecord;
      queue: QueueItemRecord[];
    }
  | {
      type: 'queue:song-removed';
      item: QueueItemRecord;
      queue: QueueItemRecord[];
    }
  | { type: 'queue:updated'; queue: QueueItemRecord[] }
  | {
      type:
        | 'playback:started'
        | 'playback:paused'
        | 'playback:seeked'
        | 'playback:skipped'
        | 'playback:completed';
      playback: PlaybackState;
      queue: QueueItemRecord[];
    };

export interface PartyEventPublisher {
  publish(partyId: string, event: PartyEvent): void;
  /** Ends live connections of a participant whose access was revoked. */
  disconnectParticipant(partyId: string, participantId: string): void;
  /** Ends every live connection of a closed party. */
  disconnectParty(partyId: string): void;
}

export interface Clock {
  now(): Date;
}
