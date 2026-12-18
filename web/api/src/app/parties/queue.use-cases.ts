import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../shared/application.errors.js';
import type {
  PartyEventPublisher,
  PartyRepository,
  PartyStore,
} from './party.ports.js';
import {
  assertHost,
  assertPartyOpen,
  MAX_SINGERS_PER_ITEM,
  reloadContext,
} from './party.rules.js';
import type {
  ParticipantContext,
  QueueItemRecord,
  QueueSongSummary,
} from './party.types.js';

/** The most songs offered to guests, like the host's own library list. */
const MAX_SONGS = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The visible queue: the current item (if any) followed by upcoming items. */
export function listVisibleQueue(
  store: PartyStore,
  partyId: string,
): Promise<QueueItemRecord[]> {
  return store.listQueueItems(partyId, ['PLAYING', 'QUEUED']);
}

function parseIdList(value: unknown, field: string, max: number): string[] {
  if (!Array.isArray(value) || value.length > max)
    throw new ValidationError(
      `${field} must be an array of at most ${max} IDs`,
    );
  for (const id of value)
    if (typeof id !== 'string' || !UUID.test(id))
      throw new ValidationError(`${field} must contain UUIDs`);
  const ids = value as string[];
  if (new Set(ids).size !== ids.length)
    throw new ValidationError(`${field} must not contain duplicates`);
  return ids;
}

export class QueueUseCases {
  constructor(
    private readonly parties: PartyRepository,
    private readonly events: PartyEventPublisher,
  ) {}

  /**
   * The songs a guest can pick while the party is open: titles and artists
   * only. Audio and lyrics stay closed until a song is in the queue.
   */
  async listSongs(context: ParticipantContext): Promise<QueueSongSummary[]> {
    assertPartyOpen(context.party);
    return this.parties.listSingableSongs(MAX_SONGS);
  }

  async listQueue(context: ParticipantContext): Promise<QueueItemRecord[]> {
    return listVisibleQueue(this.parties, context.party.id);
  }

  /**
   * Adds a song for the requester. Singers default to the requester and must
   * be present participants of the same party.
   */
  async addSong(
    context: ParticipantContext,
    input: { songId: unknown; singerIds?: unknown },
  ): Promise<QueueItemRecord> {
    if (typeof input.songId !== 'string' || !UUID.test(input.songId))
      throw new ValidationError('songId must be a UUID');
    const songId = input.songId;
    const singerIds =
      input.singerIds === undefined
        ? [context.participant.id]
        : parseIdList(input.singerIds, 'singerIds', MAX_SINGERS_PER_ITEM);
    if (singerIds.length === 0)
      throw new ValidationError('At least one singer is required');

    const result = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const { party, participant } = await reloadContext(store, context);
        assertPartyOpen(party);

        const song = await store.findSong(songId);
        if (!song) throw new NotFoundError('Song not found', 'SONG_NOT_FOUND');
        if (!song.playable && !song.processing)
          throw new ConflictError(
            'The song has no instrumental and is not being processed',
            'SONG_UNAVAILABLE',
          );

        const participants = await store.listParticipants(party.id);
        for (const singerId of singerIds) {
          const singer = participants.find((p) => p.id === singerId);
          if (!singer || singer.status === 'LEFT')
            throw new ValidationError(
              'Every singer must be a participant of this party',
              'INVALID_SINGER',
            );
        }

        const queue = await listVisibleQueue(store, party.id);
        if (
          !party.settings.allowDuplicateRequests &&
          queue.some((item) => item.song.id === songId)
        )
          throw new ConflictError(
            'This song is already in the queue',
            'DUPLICATE_REQUEST',
          );
        const limit = party.settings.maxQueuedPerParticipant;
        if (
          limit !== null &&
          participant.role !== 'HOST' &&
          queue.filter(
            (item) =>
              item.status === 'QUEUED' && item.requestedById === participant.id,
          ).length >= limit
        )
          throw new ConflictError(
            `You can have at most ${limit} songs waiting in the queue`,
            'QUEUE_LIMIT_REACHED',
          );

        const position =
          queue.reduce((max, item) => Math.max(max, item.position), -1) + 1;
        const item = await store.createQueueItem({
          partyId: party.id,
          songId,
          requestedById: participant.id,
          singerIds,
          position,
        });
        return { item, queue: await listVisibleQueue(store, party.id) };
      },
    );
    this.events.publish(context.party.id, {
      type: 'queue:song-added',
      item: result.item,
      queue: result.queue,
    });
    return result.item;
  }

  /**
   * Requesters may remove their own waiting items; the host may remove any
   * waiting item. The current item is ended through playback skip instead.
   */
  async removeItem(
    context: ParticipantContext,
    itemId: string,
  ): Promise<QueueItemRecord[]> {
    const result = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const { party, participant } = await reloadContext(store, context);
        assertPartyOpen(party);
        const item = await store.findQueueItem(itemId);
        if (!item || item.partyId !== party.id || item.status === 'REMOVED')
          throw new NotFoundError(
            'Queue item not found',
            'QUEUE_ITEM_NOT_FOUND',
          );
        if (
          participant.role !== 'HOST' &&
          item.requestedById !== participant.id
        )
          throw new ForbiddenError(
            'You can only remove your own requests',
            'NOT_REQUESTER',
          );
        if (item.status !== 'QUEUED')
          throw new ConflictError(
            'Only waiting songs can be removed; skip the current song instead',
            'QUEUE_ITEM_NOT_WAITING',
          );
        const removed = await store.updateQueueItem(item.id, {
          status: 'REMOVED',
        });
        return { removed, queue: await listVisibleQueue(store, party.id) };
      },
    );
    this.events.publish(context.party.id, {
      type: 'queue:song-removed',
      item: result.removed,
      queue: result.queue,
    });
    return result.queue;
  }

  /**
   * Host reorders the waiting items. `itemIds` must list exactly the current
   * waiting items, so a stale client view is rejected instead of misapplied.
   */
  async reorder(
    context: ParticipantContext,
    rawItemIds: unknown,
  ): Promise<QueueItemRecord[]> {
    assertHost(context);
    const itemIds = parseIdList(rawItemIds, 'itemIds', 1000);
    const queue = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const { party } = await reloadContext(store, context);
        assertPartyOpen(party);
        const waiting = await store.listQueueItems(party.id, ['QUEUED']);
        const waitingIds = new Set(waiting.map((item) => item.id));
        if (
          itemIds.length !== waiting.length ||
          itemIds.some((id) => !waitingIds.has(id))
        )
          throw new ConflictError(
            'The queue changed; reload it and try again',
            'STALE_QUEUE',
          );
        await store.setQueuePositions(party.id, itemIds);
        return listVisibleQueue(store, party.id);
      },
    );
    this.events.publish(context.party.id, { type: 'queue:updated', queue });
    return queue;
  }
}
