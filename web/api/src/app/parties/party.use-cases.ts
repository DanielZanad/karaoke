import { normalizeDisplayName } from '../auth/auth.use-cases.js';
import {
  ConflictError,
  NotFoundError,
  UnauthenticatedError,
  ValidationError,
} from '../shared/application.errors.js';
import type {
  Clock,
  PartyEventPublisher,
  PartyRepository,
} from './party.ports.js';
import {
  assertHost,
  assertPartyOpen,
  DEFAULT_SETTINGS,
  generateParticipantToken,
  generateRoomCode,
  hashParticipantToken,
  normalizePartyName,
  normalizeRoomCode,
  normalizeSettings,
  reloadContext,
} from './party.rules.js';
import type {
  ParticipantContext,
  ParticipantRecord,
  PartyRecord,
  PartySnapshot,
  PartySummary,
  QueueItemStatus,
} from './party.types.js';

/** How many of the host's parties the party list shows. */
const HOST_PARTY_LIST_LIMIT = 50;

export interface PartyUseCaseOptions {
  /**
   * Fixed client URL for join links, e.g. https://karaoke.example. Null (the
   * default) lets each host's client build the link from the address it was
   * opened with, so the app works on any network without configuration.
   */
  publicClientUrl: string | null;
  maxParticipants: number;
}

export interface ParticipantSession {
  party: PartyRecord;
  participant: ParticipantRecord;
  /** Party-scoped bearer token; returned only once, when issued. */
  participantToken: string;
  /** Null unless a fixed client URL is configured (see `publicClientUrl`). */
  joinUrl: string | null;
}

const ROOM_CODE_ATTEMPTS = 8;
const ACTIVE_QUEUE = ['PLAYING', 'QUEUED'] as const;
const ALL_QUEUE: QueueItemStatus[] = [
  'QUEUED',
  'PLAYING',
  'PLAYED',
  'SKIPPED',
  'REMOVED',
];

export class PartyUseCases {
  constructor(
    private readonly parties: PartyRepository,
    private readonly events: PartyEventPublisher,
    private readonly clock: Clock,
    private readonly options: PartyUseCaseOptions,
  ) {}

  joinUrl(roomCode: string): string | null {
    const base = this.options.publicClientUrl?.trim();
    return base ? `${base.replace(/\/+$/, '')}/join/${roomCode}` : null;
  }

  async createParty(
    host: { id: string; displayName: string },
    input: {
      name: unknown;
      allowDuplicateRequests?: unknown;
      maxQueuedPerParticipant?: unknown;
    },
  ): Promise<ParticipantSession> {
    const name = normalizePartyName(input.name);
    const settings = normalizeSettings(input, DEFAULT_SETTINGS);
    const { token, hash } = generateParticipantToken();
    for (let attempt = 0; attempt < ROOM_CODE_ATTEMPTS; attempt += 1) {
      const created = await this.parties.createParty({
        roomCode: generateRoomCode(),
        name,
        settings,
        host: {
          userId: host.id,
          displayName: host.displayName,
          tokenHash: hash,
        },
      });
      if (!created) continue;
      const { party } = created;
      return {
        party,
        participant: created.host,
        participantToken: token,
        joinUrl: this.joinUrl(party.roomCode),
      };
    }
    throw new ConflictError(
      'Could not allocate a unique room code, try again',
      'ROOM_CODE_EXHAUSTED',
    );
  }

  /** The host's own parties, open ones first, then the newest. */
  async listHostParties(hostUserId: string): Promise<PartySummary[]> {
    const parties = await this.parties.listHostParties(
      hostUserId,
      HOST_PARTY_LIST_LIMIT,
    );
    return parties.sort(
      (a, b) =>
        Number(b.party.status === 'OPEN') - Number(a.party.status === 'OPEN'),
    );
  }

  /** What anyone with the code sees before joining: the host's name and how many guests are in. */
  async previewParty(rawRoomCode: string): Promise<{
    party: PartyRecord;
    hostName: string;
    participantCount: number;
    guestCount: number;
    joinUrl: string | null;
  }> {
    const party = await this.findByRoomCode(rawRoomCode);
    const participants = await this.parties.listParticipants(party.id);
    const present = participants.filter((p) => p.status !== 'LEFT');
    return {
      party,
      hostName: participants.find((p) => p.role === 'HOST')?.displayName ?? '',
      participantCount: present.length,
      guestCount: present.filter((p) => p.role === 'GUEST').length,
      joinUrl: this.joinUrl(party.roomCode),
    };
  }

  /** Guests join with a display name only; no account is required. */
  async joinParty(
    rawRoomCode: string,
    input: { displayName: unknown },
  ): Promise<ParticipantSession> {
    const displayName = normalizeDisplayName(input.displayName);
    const found = await this.findByRoomCode(rawRoomCode);
    const result = await this.parties.exclusive(found.id, async (store) => {
      const party = await store.findParty(found.id);
      if (!party) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
      assertPartyOpen(party);
      const present = (await store.listParticipants(party.id)).filter(
        (p) => p.status !== 'LEFT',
      );
      if (present.length >= this.options.maxParticipants)
        throw new ConflictError('The party is full', 'PARTY_FULL');
      const { token, hash } = generateParticipantToken();
      const participant = await store.createParticipant({
        partyId: party.id,
        userId: null,
        role: 'GUEST',
        displayName,
        tokenHash: hash,
      });
      return { party, participant, token };
    });
    this.events.publish(result.party.id, {
      type: 'party:participant-joined',
      participant: result.participant,
    });
    return {
      party: result.party,
      participant: result.participant,
      participantToken: result.token,
      joinUrl: this.joinUrl(result.party.roomCode),
    };
  }

  /**
   * Lets the registered host obtain a fresh participant token for a party they
   * own, e.g. on a new device. The previous host token is revoked.
   */
  async resumeHostSession(
    userId: string,
    partyId: string,
  ): Promise<ParticipantSession> {
    const result = await this.parties.exclusive(partyId, async (store) => {
      const party = await store.findParty(partyId);
      if (!party || party.hostUserId !== userId)
        throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
      const host = await store.findParticipantByUser(partyId, userId);
      if (!host) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
      const { token, hash } = generateParticipantToken();
      const participant = await store.updateParticipant(host.id, {
        tokenHash: hash,
      });
      return { party, participant, token };
    });
    this.events.disconnectParticipant(partyId, result.participant.id);
    return {
      party: result.party,
      participant: result.participant,
      participantToken: result.token,
      joinUrl: this.joinUrl(result.party.roomCode),
    };
  }

  /** Resolves a participant token. Closed parties remain readable. */
  async authenticateParticipant(
    token: string | undefined,
  ): Promise<ParticipantContext> {
    if (!token) throw new UnauthenticatedError();
    const participant = await this.parties.findParticipantByTokenHash(
      hashParticipantToken(token),
    );
    if (!participant || participant.status === 'LEFT')
      throw new UnauthenticatedError('Participant session is not valid');
    const party = await this.parties.findParty(participant.partyId);
    if (!party)
      throw new UnauthenticatedError('Participant session is not valid');
    return { party, participant };
  }

  /**
   * A participant token opens only the songs of its own open party's queue
   * (any status, so a just-played song still loads). Anything else looks
   * missing, so tokens cannot be used to probe the song library.
   */
  async assertCanReadSong(
    context: ParticipantContext,
    songId: string,
  ): Promise<void> {
    const party = await this.parties.findParty(context.party.id);
    const items =
      party?.status === 'OPEN'
        ? await this.parties.listQueueItems(party.id, [...ALL_QUEUE])
        : [];
    if (!items.some((item) => item.song.id === songId))
      throw new NotFoundError('Song not found', 'SONG_NOT_FOUND');
  }

  /** Full state for initial render and reconnection. */
  async getSnapshot(context: ParticipantContext): Promise<PartySnapshot> {
    const [party, participants, queue, songsSung] = await Promise.all([
      this.parties.findParty(context.party.id),
      this.parties.listParticipants(context.party.id),
      this.parties.listQueueItems(context.party.id, [...ACTIVE_QUEUE]),
      this.parties.countSongsSung(context.party.id),
    ]);
    if (!party) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
    const self =
      participants.find((p) => p.id === context.participant.id) ??
      context.participant;
    return {
      party,
      self,
      participants: participants.filter((p) => p.status !== 'LEFT'),
      queue,
      songsSung,
      serverTime: this.clock.now(),
    };
  }

  async updateParty(
    context: ParticipantContext,
    input: {
      name?: unknown;
      allowDuplicateRequests?: unknown;
      maxQueuedPerParticipant?: unknown;
    },
  ): Promise<PartyRecord> {
    assertHost(context);
    const party = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const current = await reloadContext(store, context);
        assertPartyOpen(current.party);
        const settings = normalizeSettings(input, current.party.settings);
        return store.updateParty(current.party.id, {
          settings,
          ...(input.name === undefined
            ? {}
            : { name: normalizePartyName(input.name) }),
        });
      },
    );
    this.events.publish(party.id, { type: 'party:updated', party });
    return party;
  }

  async closeParty(context: ParticipantContext): Promise<PartyRecord> {
    assertHost(context);
    const party = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const current = await reloadContext(store, context);
        if (current.party.status === 'CLOSED') return current.party;
        const now = this.clock.now();
        for (const item of await store.listQueueItems(current.party.id, [
          'PLAYING',
        ]))
          await store.updateQueueItem(item.id, {
            status: 'PLAYED',
            endedAt: now,
          });
        return store.updateParty(current.party.id, {
          status: 'CLOSED',
          closedAt: now,
          playback: {
            status: 'IDLE',
            queueItemId: null,
            positionMs: 0,
            updatedAt: now,
            version: current.party.playback.version + 1,
          },
        });
      },
    );
    this.events.publish(party.id, { type: 'party:closed', party });
    this.events.disconnectParty(party.id);
    return party;
  }

  /** A guest leaves voluntarily; their token is revoked. */
  async leaveParty(context: ParticipantContext): Promise<void> {
    if (context.participant.role === 'HOST')
      throw new ConflictError(
        'The host cannot leave; close the party instead',
        'HOST_CANNOT_LEAVE',
      );
    const participant = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const current = await reloadContext(store, context);
        return store.updateParticipant(current.participant.id, {
          status: 'LEFT',
          leftAt: this.clock.now(),
          tokenHash: null,
        });
      },
    );
    this.events.publish(context.party.id, {
      type: 'party:participant-left',
      participant,
      reason: 'left',
    });
    this.events.disconnectParticipant(context.party.id, participant.id);
  }

  /** The host removes a guest; the guest's token is revoked. */
  async removeParticipant(
    context: ParticipantContext,
    participantId: string,
  ): Promise<void> {
    assertHost(context);
    const participant = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        await reloadContext(store, context);
        const target = await store.findParticipant(participantId);
        if (
          !target ||
          target.partyId !== context.party.id ||
          target.status === 'LEFT'
        )
          throw new NotFoundError(
            'Participant not found',
            'PARTICIPANT_NOT_FOUND',
          );
        if (target.role === 'HOST')
          throw new ValidationError('The host cannot be removed');
        return store.updateParticipant(target.id, {
          status: 'LEFT',
          leftAt: this.clock.now(),
          tokenHash: null,
        });
      },
    );
    this.events.publish(context.party.id, {
      type: 'party:participant-left',
      participant,
      reason: 'removed',
    });
    this.events.disconnectParticipant(context.party.id, participant.id);
  }

  /** Called by the realtime transport when the first live connection opens. */
  async markConnected(context: ParticipantContext): Promise<ParticipantRecord> {
    return this.setPresence(context, 'ACTIVE');
  }

  /** Called by the realtime transport when the last live connection closes. */
  async markDisconnected(
    context: ParticipantContext,
  ): Promise<ParticipantRecord> {
    return this.setPresence(context, 'DISCONNECTED');
  }

  private async setPresence(
    context: ParticipantContext,
    status: 'ACTIVE' | 'DISCONNECTED',
  ): Promise<ParticipantRecord> {
    const result = await this.parties.exclusive(
      context.party.id,
      async (store) => {
        const current = await store.findParticipant(context.participant.id);
        if (!current || current.status === 'LEFT') return null;
        const changed = current.status !== status;
        const participant = await store.updateParticipant(current.id, {
          status,
          lastSeenAt: this.clock.now(),
        });
        return { participant, changed };
      },
    );
    if (!result) return { ...context.participant, status: 'LEFT' };
    if (result.changed)
      this.events.publish(context.party.id, {
        type: 'party:participant-updated',
        participant: result.participant,
      });
    return result.participant;
  }

  private async findByRoomCode(rawRoomCode: string): Promise<PartyRecord> {
    const roomCode = normalizeRoomCode(rawRoomCode);
    const party = roomCode
      ? await this.parties.findPartyByRoomCode(roomCode)
      : null;
    if (!party) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
    return party;
  }
}
