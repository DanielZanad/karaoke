import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  PartyRepository,
  PartyStore,
} from '../../../app/parties/party.ports.js';
import type {
  ParticipantRecord,
  PartyRecord,
  PartySummary,
  QueueItemRecord,
  QueueItemStatus,
  QueueSongSummary,
} from '../../../app/parties/party.types.js';
import { PrismaService } from './prisma.service.js';

type Db = Prisma.TransactionClient;

const participantSelect = {
  id: true,
  partyId: true,
  userId: true,
  role: true,
  status: true,
  displayName: true,
  joinedAt: true,
  lastSeenAt: true,
  leftAt: true,
} as const satisfies Prisma.ParticipantSelect;

const songSelect = {
  id: true,
  title: true,
  artist: true,
  durationMs: true,
  thumbnailUrl: true,
  audioAssets: { select: { role: true, status: true } },
  jobs: { select: { status: true } },
  acquisitions: { select: { status: true } },
} as const satisfies Prisma.SongSelect;

const queueItemInclude = {
  song: { select: songSelect },
  singers: { select: { participantId: true }, orderBy: { order: 'asc' } },
} as const satisfies Prisma.QueueItemInclude;

type PartyRow = Prisma.PartyGetPayload<object>;
type SongRow = Prisma.SongGetPayload<{ select: typeof songSelect }>;
type QueueItemRow = Prisma.QueueItemGetPayload<{
  include: typeof queueItemInclude;
}>;

function toParty(row: PartyRow): PartyRecord {
  return {
    id: row.id,
    roomCode: row.roomCode,
    name: row.name,
    status: row.status,
    hostUserId: row.hostUserId,
    settings: {
      allowDuplicateRequests: row.allowDuplicateRequests,
      maxQueuedPerParticipant: row.maxQueuedPerParticipant,
    },
    playback: {
      status: row.playbackStatus,
      queueItemId: row.currentQueueItemId,
      positionMs: row.playbackPositionMs,
      updatedAt: row.playbackUpdatedAt,
      version: row.playbackVersion,
    },
    createdAt: row.createdAt,
    closedAt: row.closedAt,
  };
}

function toSong(row: SongRow): QueueSongSummary {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    durationMs: row.durationMs,
    thumbnailUrl: row.thumbnailUrl,
    playable: row.audioAssets.some(
      (asset) => asset.role === 'INSTRUMENTAL' && asset.status === 'READY',
    ),
    processing:
      row.jobs.some(
        (job) => job.status === 'QUEUED' || job.status === 'RUNNING',
      ) ||
      row.acquisitions.some(
        (job) => job.status === 'QUEUED' || job.status === 'RUNNING',
      ),
  };
}

function toQueueItem(row: QueueItemRow): QueueItemRecord {
  return {
    id: row.id,
    partyId: row.partyId,
    song: toSong(row.song),
    requestedById: row.requestedById,
    singerIds: row.singers.map((singer) => singer.participantId),
    status: row.status,
    position: row.position,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/** Store operations bound to a Prisma client or interactive transaction. */
class PrismaPartyStore implements PartyStore {
  constructor(protected readonly db: Db) {}

  async findParty(id: string): Promise<PartyRecord | null> {
    const row = await this.db.party.findUnique({ where: { id } });
    return row ? toParty(row) : null;
  }

  async findPartyByRoomCode(roomCode: string): Promise<PartyRecord | null> {
    const row = await this.db.party.findUnique({ where: { roomCode } });
    return row ? toParty(row) : null;
  }

  async createParty(
    input: Parameters<PartyStore['createParty']>[0],
  ): Promise<{ party: PartyRecord; host: ParticipantRecord } | null> {
    try {
      const row = await this.db.party.create({
        data: {
          roomCode: input.roomCode,
          name: input.name,
          hostUserId: input.host.userId,
          allowDuplicateRequests: input.settings.allowDuplicateRequests,
          maxQueuedPerParticipant: input.settings.maxQueuedPerParticipant,
          participants: {
            create: {
              userId: input.host.userId,
              role: 'HOST',
              displayName: input.host.displayName,
              reconnectTokenHash: input.host.tokenHash,
            },
          },
        },
        include: { participants: { select: participantSelect } },
      });
      const { participants, ...party } = row;
      return { party: toParty(party), host: participants[0] };
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async updateParty(
    id: string,
    patch: Parameters<PartyStore['updateParty']>[1],
  ): Promise<PartyRecord> {
    const row = await this.db.party.update({
      where: { id },
      data: {
        name: patch.name,
        status: patch.status,
        closedAt: patch.closedAt,
        ...(patch.settings && {
          allowDuplicateRequests: patch.settings.allowDuplicateRequests,
          maxQueuedPerParticipant: patch.settings.maxQueuedPerParticipant,
        }),
        ...(patch.playback && {
          playbackStatus: patch.playback.status,
          currentQueueItemId: patch.playback.queueItemId,
          playbackPositionMs: patch.playback.positionMs,
          playbackUpdatedAt: patch.playback.updatedAt,
          playbackVersion: patch.playback.version,
        }),
      },
    });
    return toParty(row);
  }

  findParticipant(id: string): Promise<ParticipantRecord | null> {
    return this.db.participant.findUnique({
      where: { id },
      select: participantSelect,
    });
  }

  findParticipantByTokenHash(hash: string): Promise<ParticipantRecord | null> {
    return this.db.participant.findUnique({
      where: { reconnectTokenHash: hash },
      select: participantSelect,
    });
  }

  findParticipantByUser(
    partyId: string,
    userId: string,
  ): Promise<ParticipantRecord | null> {
    return this.db.participant.findUnique({
      where: { partyId_userId: { partyId, userId } },
      select: participantSelect,
    });
  }

  listParticipants(partyId: string): Promise<ParticipantRecord[]> {
    return this.db.participant.findMany({
      where: { partyId },
      select: participantSelect,
      orderBy: { joinedAt: 'asc' },
    });
  }

  createParticipant(
    input: Parameters<PartyStore['createParticipant']>[0],
  ): Promise<ParticipantRecord> {
    return this.db.participant.create({
      data: {
        partyId: input.partyId,
        userId: input.userId,
        role: input.role,
        displayName: input.displayName,
        reconnectTokenHash: input.tokenHash,
      },
      select: participantSelect,
    });
  }

  updateParticipant(
    id: string,
    patch: Parameters<PartyStore['updateParticipant']>[1],
  ): Promise<ParticipantRecord> {
    return this.db.participant.update({
      where: { id },
      data: {
        status: patch.status,
        lastSeenAt: patch.lastSeenAt,
        leftAt: patch.leftAt,
        reconnectTokenHash: patch.tokenHash,
      },
      select: participantSelect,
    });
  }

  async findSong(songId: string): Promise<QueueSongSummary | null> {
    const row = await this.db.song.findUnique({
      where: { id: songId },
      select: songSelect,
    });
    return row ? toSong(row) : null;
  }

  async listQueueItems(
    partyId: string,
    statuses: QueueItemStatus[],
  ): Promise<QueueItemRecord[]> {
    const rows = await this.db.queueItem.findMany({
      where: { partyId, status: { in: statuses } },
      include: queueItemInclude,
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    // The current item always leads, regardless of its former position.
    return rows
      .map(toQueueItem)
      .sort(
        (a, b) =>
          Number(b.status === 'PLAYING') - Number(a.status === 'PLAYING'),
      );
  }

  async countSongsSung(partyId: string): Promise<Record<string, number>> {
    const groups = await this.db.queueItemSinger.groupBy({
      by: ['participantId'],
      where: { queueItem: { partyId, status: 'PLAYED' } },
      _count: { _all: true },
    });
    return Object.fromEntries(
      groups.map((group) => [group.participantId, group._count._all]),
    );
  }

  async findQueueItem(id: string): Promise<QueueItemRecord | null> {
    const row = await this.db.queueItem.findUnique({
      where: { id },
      include: queueItemInclude,
    });
    return row ? toQueueItem(row) : null;
  }

  async createQueueItem(
    input: Parameters<PartyStore['createQueueItem']>[0],
  ): Promise<QueueItemRecord> {
    const row = await this.db.queueItem.create({
      data: {
        partyId: input.partyId,
        songId: input.songId,
        requestedById: input.requestedById,
        position: input.position,
        singers: {
          create: input.singerIds.map((participantId, order) => ({
            participantId,
            order,
          })),
        },
      },
      include: queueItemInclude,
    });
    return toQueueItem(row);
  }

  async updateQueueItem(
    id: string,
    patch: Parameters<PartyStore['updateQueueItem']>[1],
  ): Promise<QueueItemRecord> {
    const row = await this.db.queueItem.update({
      where: { id },
      data: patch,
      include: queueItemInclude,
    });
    return toQueueItem(row);
  }

  async setQueuePositions(
    partyId: string,
    orderedIds: string[],
  ): Promise<void> {
    for (const [position, id] of orderedIds.entries())
      await this.db.queueItem.update({
        where: { id, partyId },
        data: { position },
      });
  }
}

@Injectable()
export class PrismaPartyRepository
  extends PrismaPartyStore
  implements PartyRepository
{
  constructor(private readonly prisma: PrismaService) {
    super(prisma);
  }

  async listSingableSongs(limit: number): Promise<QueueSongSummary[]> {
    const active = {
      status: { in: ['QUEUED' as const, 'RUNNING' as const] },
    };
    const rows = await this.prisma.song.findMany({
      where: {
        OR: [
          { audioAssets: { some: { role: 'INSTRUMENTAL', status: 'READY' } } },
          { jobs: { some: active } },
          { acquisitions: { some: active } },
        ],
      },
      select: songSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(toSong);
  }

  async listHostParties(
    hostUserId: string,
    limit: number,
  ): Promise<PartySummary[]> {
    const rows = await this.prisma.party.findMany({
      where: { hostUserId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    const ids = rows.map((row) => row.id);
    if (ids.length === 0) return [];
    const [guests, items] = await Promise.all([
      this.prisma.participant.groupBy({
        by: ['partyId', 'status'],
        where: { partyId: { in: ids }, role: 'GUEST' },
        _count: { _all: true },
      }),
      this.prisma.queueItem.groupBy({
        by: ['partyId', 'status'],
        where: { partyId: { in: ids }, status: { in: ['QUEUED', 'PLAYED'] } },
        _count: { _all: true },
      }),
    ]);
    const count = <T extends { partyId: string; _count: { _all: number } }>(
      groups: T[],
      partyId: string,
      keep: (group: T) => boolean = () => true,
    ) =>
      groups
        .filter((group) => group.partyId === partyId && keep(group))
        .reduce((sum, group) => sum + group._count._all, 0);
    return rows.map((row) => ({
      party: toParty(row),
      guestCount: count(guests, row.id),
      activeGuestCount: count(guests, row.id, (g) => g.status !== 'LEFT'),
      queuedCount: count(items, row.id, (g) => g.status === 'QUEUED'),
      playedCount: count(items, row.id, (g) => g.status === 'PLAYED'),
    }));
  }

  exclusive<T>(
    partyId: string,
    work: (store: PartyStore) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        // Row lock serializes queue/playback mutations of a single party.
        await tx.$queryRaw`SELECT id FROM "Party" WHERE id = ${partyId}::uuid FOR UPDATE`;
        return work(new PrismaPartyStore(tx));
      },
      { maxWait: 5_000, timeout: 10_000 },
    );
  }
}
