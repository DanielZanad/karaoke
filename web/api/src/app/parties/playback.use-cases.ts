import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../shared/application.errors.js';
import type {
  Clock,
  PartyEvent,
  PartyEventPublisher,
  PartyRepository,
  PartyStore,
} from './party.ports.js';
import {
  assertHost,
  assertPartyOpen,
  parsePositionMs,
  reloadContext,
} from './party.rules.js';
import { listVisibleQueue } from './queue.use-cases.js';
import type {
  ParticipantContext,
  PartyRecord,
  PlaybackState,
  QueueItemRecord,
} from './party.types.js';

type PlaybackEventType = Extract<
  PartyEvent,
  { playback: PlaybackState }
>['type'];

export interface PlaybackResult {
  playback: PlaybackState;
  queue: QueueItemRecord[];
}

/** Live position at `now`, accounting for elapsed time while playing. */
export function currentPositionMs(playback: PlaybackState, now: Date): number {
  if (playback.status !== 'PLAYING') return playback.positionMs;
  return (
    playback.positionMs +
    Math.max(0, now.getTime() - playback.updatedAt.getTime())
  );
}

/**
 * The host browser is the authoritative player: it issues these commands and
 * the API records and broadcasts the resulting state. Only the host may change
 * playback; every participant may read it.
 */
export class PlaybackUseCases {
  constructor(
    private readonly parties: PartyRepository,
    private readonly events: PartyEventPublisher,
    private readonly clock: Clock,
  ) {}

  async getPlayback(context: ParticipantContext): Promise<PlaybackResult> {
    const party = await this.parties.findParty(context.party.id);
    if (!party) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
    return {
      playback: party.playback,
      queue: await listVisibleQueue(this.parties, party.id),
    };
  }

  /**
   * Without `queueItemId`: resumes the paused current song, or starts the next
   * playable waiting song. With it: starts that song, skipping the current one.
   */
  async play(
    context: ParticipantContext,
    input: { queueItemId?: unknown } = {},
  ): Promise<PlaybackResult> {
    if (
      input.queueItemId !== undefined &&
      typeof input.queueItemId !== 'string'
    )
      throw new ValidationError('queueItemId must be a string');
    const requestedId = input.queueItemId as string | undefined;
    return this.mutate(
      context,
      'playback:started',
      async (store, party, now) => {
        const current = party.playback.queueItemId;
        if (!requestedId || requestedId === current) {
          if (current) {
            if (party.playback.status === 'PLAYING') return null;
            return { ...party.playback, status: 'PLAYING', updatedAt: now };
          }
          const next = await this.nextPlayable(store, party.id);
          if (!next)
            throw new ConflictError(
              'No playable song is waiting in the queue',
              'QUEUE_EMPTY',
            );
          return this.start(store, party, next, now, null);
        }
        const item = await store.findQueueItem(requestedId);
        if (!item || item.partyId !== party.id || item.status !== 'QUEUED')
          throw new NotFoundError(
            'Queue item is not waiting in this party',
            'QUEUE_ITEM_NOT_FOUND',
          );
        if (!item.song.playable)
          throw new ConflictError(
            'The instrumental for this song is not ready yet',
            'SONG_NOT_READY',
          );
        return this.start(store, party, item, now, current ? 'SKIPPED' : null);
      },
    );
  }

  async pause(
    context: ParticipantContext,
    input: { positionMs: unknown },
  ): Promise<PlaybackResult> {
    const positionMs = parsePositionMs(input.positionMs);
    return this.mutate(context, 'playback:paused', (_store, party, now) => {
      if (!party.playback.queueItemId)
        throw new ConflictError('Nothing is playing', 'NOTHING_PLAYING');
      return Promise.resolve({
        ...party.playback,
        status: 'PAUSED',
        positionMs,
        updatedAt: now,
      });
    });
  }

  async seek(
    context: ParticipantContext,
    input: { positionMs: unknown },
  ): Promise<PlaybackResult> {
    const positionMs = parsePositionMs(input.positionMs);
    return this.mutate(
      context,
      'playback:seeked',
      async (store, party, now) => {
        const currentId = party.playback.queueItemId;
        if (!currentId)
          throw new ConflictError('Nothing is playing', 'NOTHING_PLAYING');
        const item = await store.findQueueItem(currentId);
        const duration = item?.song.durationMs;
        if (
          duration !== null &&
          duration !== undefined &&
          positionMs > duration
        )
          throw new ValidationError('positionMs is beyond the end of the song');
        return { ...party.playback, positionMs, updatedAt: now };
      },
    );
  }

  /** Ends the current song as skipped and cues the next playable song. */
  async skip(context: ParticipantContext): Promise<PlaybackResult> {
    return this.mutate(
      context,
      'playback:skipped',
      async (store, party, now) => {
        if (!party.playback.queueItemId)
          throw new ConflictError('Nothing is playing', 'NOTHING_PLAYING');
        return this.advance(store, party, now, 'SKIPPED');
      },
    );
  }

  /**
   * Host reports the end of a song. Idempotent: a duplicate or late report for
   * an item that is no longer current changes nothing.
   */
  async complete(
    context: ParticipantContext,
    input: { queueItemId: unknown },
  ): Promise<PlaybackResult> {
    if (typeof input.queueItemId !== 'string')
      throw new ValidationError('queueItemId is required');
    const queueItemId = input.queueItemId;
    return this.mutate(context, 'playback:completed', (store, party, now) => {
      if (party.playback.queueItemId !== queueItemId)
        return Promise.resolve(null);
      return this.advance(store, party, now, 'PLAYED');
    });
  }

  private async mutate(
    context: ParticipantContext,
    type: PlaybackEventType,
    change: (
      store: PartyStore,
      party: PartyRecord,
      now: Date,
    ) => Promise<PlaybackState | null>,
  ): Promise<PlaybackResult> {
    assertHost(context);
    const result = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const { party } = await reloadContext(store, context);
        assertPartyOpen(party);
        const now = this.clock.now();
        const next = await change(store, party, now);
        if (!next)
          return {
            changed: false,
            playback: party.playback,
            queue: await listVisibleQueue(store, party.id),
          };
        const playback = { ...next, version: party.playback.version + 1 };
        await store.updateParty(party.id, { playback });
        return {
          changed: true,
          playback,
          queue: await listVisibleQueue(store, party.id),
        };
      },
    );
    if (result.changed)
      this.events.publish(context.party.id, {
        type,
        playback: result.playback,
        queue: result.queue,
      });
    return { playback: result.playback, queue: result.queue };
  }

  /** Ends the current item and cues the next playable item (paused at 0). */
  private async advance(
    store: PartyStore,
    party: PartyRecord,
    now: Date,
    outcome: 'PLAYED' | 'SKIPPED',
  ): Promise<PlaybackState> {
    await this.endCurrent(store, party, now, outcome);
    const next = await this.nextPlayable(store, party.id);
    if (!next)
      return {
        ...party.playback,
        status: 'IDLE',
        queueItemId: null,
        positionMs: 0,
        updatedAt: now,
      };
    await store.updateQueueItem(next.id, { status: 'PLAYING', startedAt: now });
    return {
      ...party.playback,
      status: 'PAUSED',
      queueItemId: next.id,
      positionMs: 0,
      updatedAt: now,
    };
  }

  private async start(
    store: PartyStore,
    party: PartyRecord,
    item: QueueItemRecord,
    now: Date,
    endCurrentAs: 'SKIPPED' | null,
  ): Promise<PlaybackState> {
    if (endCurrentAs) await this.endCurrent(store, party, now, endCurrentAs);
    await store.updateQueueItem(item.id, { status: 'PLAYING', startedAt: now });
    return {
      ...party.playback,
      status: 'PLAYING',
      queueItemId: item.id,
      positionMs: 0,
      updatedAt: now,
    };
  }

  private async endCurrent(
    store: PartyStore,
    party: PartyRecord,
    now: Date,
    outcome: 'PLAYED' | 'SKIPPED',
  ): Promise<void> {
    if (party.playback.queueItemId)
      await store.updateQueueItem(party.playback.queueItemId, {
        status: outcome,
        endedAt: now,
      });
  }

  /** First waiting item whose instrumental is ready; others keep waiting. */
  private async nextPlayable(
    store: PartyStore,
    partyId: string,
  ): Promise<QueueItemRecord | null> {
    const waiting = await store.listQueueItems(partyId, ['QUEUED']);
    return waiting.find((item) => item.song.playable) ?? null;
  }
}
