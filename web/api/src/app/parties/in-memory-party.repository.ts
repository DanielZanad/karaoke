import { randomUUID } from 'node:crypto';
import type { PartyRepository, PartyStore } from './party.ports.js';
import type {
  ParticipantRecord,
  PartyRecord,
  PartySummary,
  QueueItemRecord,
  QueueItemStatus,
  QueueSongSummary,
} from './party.types.js';

interface StoredParticipant extends ParticipantRecord {
  tokenHash: string | null;
}

interface StoredQueueItem extends Omit<QueueItemRecord, 'song'> {
  songId: string;
}

/**
 * Test double for the party persistence port. Single-threaded, so `exclusive`
 * just runs the work; it mirrors the Prisma adapter's observable behaviour.
 */
export class InMemoryPartyRepository implements PartyRepository {
  readonly parties = new Map<string, PartyRecord>();
  readonly participants = new Map<string, StoredParticipant>();
  readonly items = new Map<string, StoredQueueItem>();
  readonly songs = new Map<string, QueueSongSummary>();
  private sequence = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  exclusive<T>(
    _partyId: string,
    work: (store: PartyStore) => Promise<T>,
  ): Promise<T> {
    return work(this);
  }

  addSong(
    song: Partial<QueueSongSummary> & { id?: string } = {},
  ): QueueSongSummary {
    const record: QueueSongSummary = {
      id: song.id ?? randomUUID(),
      title: song.title ?? 'Song',
      artist: song.artist ?? null,
      durationMs: song.durationMs ?? 180_000,
      thumbnailUrl: null,
      playable: song.playable ?? true,
      processing: song.processing ?? false,
    };
    this.songs.set(record.id, record);
    return record;
  }

  async listSingableSongs(limit: number): Promise<QueueSongSummary[]> {
    return [...this.songs.values()]
      .filter((song) => song.playable || song.processing)
      .reverse()
      .slice(0, limit);
  }

  async listHostParties(
    hostUserId: string,
    limit: number,
  ): Promise<PartySummary[]> {
    return [...this.parties.values()]
      .filter((party) => party.hostUserId === hostUserId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((party) => {
        const guests = [...this.participants.values()].filter(
          (p) => p.partyId === party.id && p.role === 'GUEST',
        );
        const items = [...this.items.values()].filter(
          (item) => item.partyId === party.id,
        );
        return {
          party,
          guestCount: guests.length,
          activeGuestCount: guests.filter((p) => p.status !== 'LEFT').length,
          queuedCount: items.filter((item) => item.status === 'QUEUED').length,
          playedCount: items.filter((item) => item.status === 'PLAYED').length,
        };
      });
  }

  async findParty(id: string) {
    return this.parties.get(id) ?? null;
  }

  async findPartyByRoomCode(roomCode: string) {
    return (
      [...this.parties.values()].find((p) => p.roomCode === roomCode) ?? null
    );
  }

  async createParty(input: Parameters<PartyStore['createParty']>[0]) {
    if (await this.findPartyByRoomCode(input.roomCode)) return null;
    const now = this.now();
    const party: PartyRecord = {
      id: randomUUID(),
      roomCode: input.roomCode,
      name: input.name,
      status: 'OPEN',
      hostUserId: input.host.userId,
      settings: { ...input.settings },
      playback: {
        status: 'IDLE',
        queueItemId: null,
        positionMs: 0,
        updatedAt: now,
        version: 0,
      },
      createdAt: now,
      closedAt: null,
    };
    this.parties.set(party.id, party);
    const host = await this.createParticipant({
      partyId: party.id,
      userId: input.host.userId,
      role: 'HOST',
      displayName: input.host.displayName,
      tokenHash: input.host.tokenHash,
    });
    return { party, host };
  }

  async updateParty(
    id: string,
    patch: Parameters<PartyStore['updateParty']>[1],
  ) {
    const party = { ...this.parties.get(id)! };
    if (patch.name !== undefined) party.name = patch.name;
    if (patch.status !== undefined) party.status = patch.status;
    if (patch.closedAt !== undefined) party.closedAt = patch.closedAt;
    if (patch.settings) party.settings = { ...patch.settings };
    if (patch.playback) party.playback = { ...patch.playback };
    this.parties.set(id, party);
    return party;
  }

  private publicParticipant(stored: StoredParticipant): ParticipantRecord {
    const { tokenHash: _tokenHash, ...participant } = stored;
    return participant;
  }

  async findParticipant(id: string) {
    const stored = this.participants.get(id);
    return stored ? this.publicParticipant(stored) : null;
  }

  async findParticipantByTokenHash(hash: string) {
    const stored = [...this.participants.values()].find(
      (p) => p.tokenHash === hash,
    );
    return stored ? this.publicParticipant(stored) : null;
  }

  async findParticipantByUser(partyId: string, userId: string) {
    const stored = [...this.participants.values()].find(
      (p) => p.partyId === partyId && p.userId === userId,
    );
    return stored ? this.publicParticipant(stored) : null;
  }

  async listParticipants(partyId: string) {
    return [...this.participants.values()]
      .filter((p) => p.partyId === partyId)
      .map((p) => this.publicParticipant(p));
  }

  async createParticipant(
    input: Parameters<PartyStore['createParticipant']>[0],
  ) {
    const now = this.now();
    const stored: StoredParticipant = {
      id: randomUUID(),
      partyId: input.partyId,
      userId: input.userId,
      role: input.role,
      status: 'ACTIVE',
      displayName: input.displayName,
      joinedAt: now,
      lastSeenAt: now,
      leftAt: null,
      tokenHash: input.tokenHash,
    };
    this.participants.set(stored.id, stored);
    return this.publicParticipant(stored);
  }

  async updateParticipant(
    id: string,
    patch: Parameters<PartyStore['updateParticipant']>[1],
  ) {
    const stored = { ...this.participants.get(id)! };
    Object.assign(
      stored,
      Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== undefined),
      ),
    );
    if (patch.tokenHash === null) stored.tokenHash = null;
    if (patch.leftAt === null) stored.leftAt = null;
    this.participants.set(id, stored);
    return this.publicParticipant(stored);
  }

  async findSong(songId: string) {
    return this.songs.get(songId) ?? null;
  }

  private toRecord(item: StoredQueueItem): QueueItemRecord {
    const { songId, ...rest } = item;
    return {
      ...rest,
      singerIds: [...item.singerIds],
      song: this.songs.get(songId)!,
    };
  }

  async listQueueItems(partyId: string, statuses: QueueItemStatus[]) {
    return [...this.items.values()]
      .filter(
        (item) => item.partyId === partyId && statuses.includes(item.status),
      )
      .sort(
        (a, b) =>
          a.position - b.position ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      )
      .sort(
        (a, b) =>
          Number(b.status === 'PLAYING') - Number(a.status === 'PLAYING'),
      )
      .map((item) => this.toRecord(item));
  }

  async countSongsSung(partyId: string) {
    const counts: Record<string, number> = {};
    for (const item of this.items.values())
      if (item.partyId === partyId && item.status === 'PLAYED')
        for (const id of item.singerIds) counts[id] = (counts[id] ?? 0) + 1;
    return counts;
  }

  async findQueueItem(id: string) {
    const item = this.items.get(id);
    return item ? this.toRecord(item) : null;
  }

  async createQueueItem(input: Parameters<PartyStore['createQueueItem']>[0]) {
    const item: StoredQueueItem = {
      id: randomUUID(),
      partyId: input.partyId,
      songId: input.songId,
      requestedById: input.requestedById,
      singerIds: [...input.singerIds],
      status: 'QUEUED',
      position: input.position,
      // Strictly increasing so ties on position keep insertion order.
      createdAt: new Date(this.now().getTime() + this.sequence++),
      startedAt: null,
      endedAt: null,
    };
    this.items.set(item.id, item);
    return this.toRecord(item);
  }

  async updateQueueItem(
    id: string,
    patch: Parameters<PartyStore['updateQueueItem']>[1],
  ) {
    const item = { ...this.items.get(id)!, ...patch };
    this.items.set(id, item);
    return this.toRecord(item);
  }

  async setQueuePositions(_partyId: string, orderedIds: string[]) {
    orderedIds.forEach((id, position) => {
      this.items.set(id, { ...this.items.get(id)!, position });
    });
  }
}
