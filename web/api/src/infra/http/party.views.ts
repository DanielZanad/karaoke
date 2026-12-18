import type { PartyEvent } from '../../app/parties/party.ports.js';
import type {
  ParticipantRecord,
  PartyRecord,
  PartySnapshot,
  PartySummary,
  PlaybackState,
  QueueItemRecord,
} from '../../app/parties/party.types.js';

/**
 * Client-facing shapes shared by REST responses and Socket.IO payloads.
 * Internal identifiers such as user IDs and token hashes never leave the API.
 */
export function partyView(party: PartyRecord, joinUrl?: string | null) {
  return {
    id: party.id,
    roomCode: party.roomCode,
    name: party.name,
    status: party.status,
    settings: party.settings,
    createdAt: party.createdAt,
    closedAt: party.closedAt,
    ...(joinUrl === undefined ? {} : { joinUrl }),
  };
}

export function partySummaryView(
  summary: PartySummary,
  joinUrl: string | null,
) {
  return {
    ...partyView(summary.party, joinUrl),
    guestCount: summary.guestCount,
    activeGuestCount: summary.activeGuestCount,
    queuedCount: summary.queuedCount,
    playedCount: summary.playedCount,
  };
}

export function participantView(participant: ParticipantRecord) {
  return {
    id: participant.id,
    displayName: participant.displayName,
    role: participant.role,
    status: participant.status,
    joinedAt: participant.joinedAt,
    lastSeenAt: participant.lastSeenAt,
  };
}

export function queueItemView(item: QueueItemRecord) {
  return {
    id: item.id,
    status: item.status,
    position: item.position,
    requestedById: item.requestedById,
    singerIds: item.singerIds,
    song: item.song,
    createdAt: item.createdAt,
    startedAt: item.startedAt,
    endedAt: item.endedAt,
  };
}

export function playbackView(playback: PlaybackState, serverTime = new Date()) {
  return {
    status: playback.status,
    queueItemId: playback.queueItemId,
    positionMs: playback.positionMs,
    updatedAt: playback.updatedAt,
    version: playback.version,
    serverTime,
  };
}

export function snapshotView(snapshot: PartySnapshot, joinUrl: string | null) {
  return {
    party: partyView(snapshot.party, joinUrl),
    self: participantView(snapshot.self),
    participants: snapshot.participants.map(participantView),
    queue: snapshot.queue.map(queueItemView),
    songsSung: snapshot.songsSung,
    playback: playbackView(snapshot.party.playback, snapshot.serverTime),
    serverTime: snapshot.serverTime,
  };
}

/** Socket.IO payload for a domain event. */
export function eventView(event: PartyEvent): Record<string, unknown> {
  switch (event.type) {
    case 'party:participant-joined':
    case 'party:participant-updated':
      return { participant: participantView(event.participant) };
    case 'party:participant-left':
      return {
        participant: participantView(event.participant),
        reason: event.reason,
      };
    case 'party:updated':
    case 'party:closed':
      return { party: partyView(event.party) };
    case 'queue:song-added':
    case 'queue:song-removed':
      return {
        item: queueItemView(event.item),
        queue: event.queue.map(queueItemView),
      };
    case 'queue:updated':
      return { queue: event.queue.map(queueItemView) };
    default:
      return {
        playback: playbackView(event.playback),
        queue: event.queue.map(queueItemView),
      };
  }
}
