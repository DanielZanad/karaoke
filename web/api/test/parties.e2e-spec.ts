import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/infra/database/prisma/prisma.service.js';

/**
 * Host + guest party flow against the real Postgres database: REST mutations,
 * authorization, and Socket.IO delivery/snapshots. Requires DATABASE_URL.
 */
describe('Parties (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let baseUrl: string;
  const suffix = randomUUID().slice(0, 8);
  const songIds: string[] = [];
  const sockets: Socket[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${((app.getHttpServer() as unknown as Server).address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    for (const [title, ready] of [
      ['E2E Ready A', true],
      ['E2E Ready B', true],
      ['E2E No audio', false],
    ] as const) {
      const song = await prisma.song.create({
        data: {
          title: `${title} ${suffix}`,
          source: 'e2e',
          audioAssets: {
            create: {
              role: 'INSTRUMENTAL',
              status: ready ? 'READY' : 'PROCESSING',
              storageKey: `e2e/${suffix}/${title}.wav`,
              mimeType: 'audio/wav',
              sizeBytes: 1,
            },
          },
        },
      });
      songIds.push(song.id);
    }
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    const users = await prisma.user.findMany({
      where: { email: { endsWith: `${suffix}@e2e.test` } },
      select: { id: true },
    });
    const userIds = users.map((u) => u.id);
    await prisma.party.deleteMany({ where: { hostUserId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.song.deleteMany({ where: { id: { in: songIds } } });
    await app.close();
  });

  function connect(token: string): Socket {
    const socket = io(`${baseUrl}/parties`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    sockets.push(socket);
    return socket;
  }

  function next<T = Record<string, unknown>>(
    socket: Socket,
    event: string,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout: ${event}`)),
        3000,
      );
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  it('runs the host/guest party, queue and playback flow', async () => {
    const http = request(app.getHttpServer());
    const email = `host-${suffix}@e2e.test`;

    await http
      .post('/auth/register')
      .send({ email, displayName: 'Host', password: 'password123' })
      .expect(201);
    const login = await http
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);
    const userToken = login.body.accessToken as string;

    await http.post('/parties').send({ name: 'No auth' }).expect(401);
    const created = await http
      .post('/parties')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ name: 'E2E Party', maxQueuedPerParticipant: 1 })
      .expect(201);
    const { party, participantToken: hostToken } = created.body;
    // Built from PUBLIC_CLIENT_URL when set; otherwise null (the client builds it).
    expect([
      null,
      expect.stringMatching(`/join/${party.roomCode}$`),
    ]).toContainEqual(party.joinUrl);

    const hostSocket = connect(hostToken);
    const hostSnapshot = await next<{ self: { role: string } }>(
      hostSocket,
      'party:snapshot',
    );
    expect(hostSnapshot.self.role).toBe('HOST');

    const preview = await http
      .get(`/parties/by-code/${party.roomCode}`)
      .expect(200);
    expect(preview.body).toMatchObject({
      participantCount: 1,
      guestCount: 0,
      party: { id: party.id },
    });

    const joinedEvent = next(hostSocket, 'party:participant-joined');
    const joined = await http
      .post(`/parties/by-code/${party.roomCode.toLowerCase()}/join`)
      .send({ displayName: 'Guest' })
      .expect(201);
    const guestToken = joined.body.participantToken as string;
    expect(await joinedEvent).toMatchObject({
      participant: { displayName: 'Guest' },
    });

    const guestSocket = connect(guestToken);
    const guestSnapshot = await next<{ participants: unknown[] }>(
      guestSocket,
      'party:snapshot',
    );
    expect(guestSnapshot.participants).toHaveLength(2);

    // A participant token only works for its own party.
    await http
      .get(`/parties/${randomUUID()}`)
      .set('Authorization', `Bearer ${guestToken}`)
      .expect(404);

    // Guests pick from the library's ready songs; songs without audio aren't offered.
    await http.get(`/parties/${party.id}/songs`).expect(401);
    const offered = await http
      .get(`/parties/${party.id}/songs`)
      .set('Authorization', `Bearer ${guestToken}`)
      .expect(200);
    const offeredIds = (offered.body.songs as Array<{ id: string }>).map(
      (song) => song.id,
    );
    expect(offeredIds).toEqual(expect.arrayContaining(songIds.slice(0, 2)));
    expect(offeredIds).not.toContain(songIds[2]);
    expect(
      (offered.body.songs as Array<{ id: string }>).find(
        (song) => song.id === songIds[0],
      ),
    ).toEqual({
      id: songIds[0],
      title: `E2E Ready A ${suffix}`,
      artist: null,
      durationMs: null,
      thumbnailUrl: null,
      playable: true,
      processing: false,
    });

    const added = next<{ queue: unknown[] }>(hostSocket, 'queue:song-added');
    const item = await http
      .post(`/parties/${party.id}/queue`)
      .set('Authorization', `Bearer ${guestToken}`)
      .send({ songId: songIds[0] })
      .expect(201);
    expect((await added).queue).toHaveLength(1);
    const limited = await http
      .post(`/parties/${party.id}/queue`)
      .set('Authorization', `Bearer ${guestToken}`)
      .send({ songId: songIds[1] })
      .expect(409);
    expect(limited.body.errorCode).toBe('QUEUE_LIMIT_REACHED');
    await http
      .post(`/parties/${party.id}/queue`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ songId: songIds[1] })
      .expect(201);

    // Guests cannot control playback; the host can, and guests get the event.
    await http
      .post(`/parties/${party.id}/playback/play`)
      .set('Authorization', `Bearer ${guestToken}`)
      .expect(403);
    const started = next<{ playback: { status: string; queueItemId: string } }>(
      guestSocket,
      'playback:started',
    );
    await http
      .post(`/parties/${party.id}/playback/play`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);
    expect((await started).playback).toMatchObject({
      status: 'PLAYING',
      queueItemId: item.body.item.id,
    });

    const paused = await http
      .post(`/parties/${party.id}/playback/pause`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ positionMs: 4200 })
      .expect(200);
    expect(paused.body.playback).toMatchObject({
      status: 'PAUSED',
      positionMs: 4200,
    });

    const skipped = await http
      .post(`/parties/${party.id}/playback/skip`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);
    expect(skipped.body.queue).toHaveLength(1);
    expect(skipped.body.playback.status).toBe('PAUSED');

    // Reconnecting restores state through a fresh snapshot.
    guestSocket.disconnect();
    const resumed = connect(guestToken);
    const restored = await next<{
      playback: { queueItemId: string };
      queue: unknown[];
    }>(resumed, 'party:snapshot');
    expect(restored.playback.queueItemId).toBe(
      skipped.body.playback.queueItemId,
    );
    expect(restored.queue).toHaveLength(1);

    // Songs sung to the end count for their singer; skipped ones don't.
    await http
      .post(`/parties/${party.id}/playback/complete`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ queueItemId: restored.playback.queueItemId })
      .expect(200);
    const after = await http
      .get(`/parties/${party.id}`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);
    expect(after.body.songsSung).toEqual({ [after.body.self.id]: 1 });

    // Closing ends every live connection and blocks further joins.
    const closedEvent = next(resumed, 'party:closed');
    await http
      .post(`/parties/${party.id}/close`)
      .set('Authorization', `Bearer ${hostToken}`)
      .expect(200);
    await closedEvent;
    await http
      .post(`/parties/by-code/${party.roomCode}/join`)
      .send({ displayName: 'Late' })
      .expect(409);
  });

  it("lists the signed-in host's parties with their counts", async () => {
    const http = request(app.getHttpServer());
    const signIn = async (name: string) => {
      const email = `${name}-${suffix}@e2e.test`;
      await http
        .post('/auth/register')
        .send({ email, displayName: name, password: 'password123' })
        .expect(201);
      const login = await http
        .post('/auth/login')
        .send({ email, password: 'password123' })
        .expect(200);
      return `Bearer ${login.body.accessToken as string}`;
    };
    const owner = await signIn('lister');
    const stranger = await signIn('stranger');

    await http.get('/parties').expect(401);
    const create = async (name: string) =>
      (
        await http
          .post('/parties')
          .set('Authorization', owner)
          .send({ name })
          .expect(201)
      ).body as {
        party: { id: string; roomCode: string };
        participantToken: string;
      };
    const closed = await create('E2E Closed');
    const open = await create('E2E Open');

    const guest = await http
      .post(`/parties/by-code/${open.party.roomCode}/join`)
      .send({ displayName: 'Guest' })
      .expect(201);
    await http
      .post(`/parties/${open.party.id}/queue`)
      .set('Authorization', `Bearer ${guest.body.participantToken as string}`)
      .send({ songId: songIds[0] })
      .expect(201);
    await http
      .post(`/parties/${closed.party.id}/close`)
      .set('Authorization', `Bearer ${closed.participantToken}`)
      .expect(200);

    const listed = await http
      .get('/parties')
      .set('Authorization', owner)
      .expect(200);
    expect(listed.body.parties).toEqual([
      expect.objectContaining({
        id: open.party.id,
        name: 'E2E Open',
        status: 'OPEN',
        guestCount: 1,
        activeGuestCount: 1,
        queuedCount: 1,
        playedCount: 0,
      }),
      expect.objectContaining({
        id: closed.party.id,
        status: 'CLOSED',
        guestCount: 0,
        queuedCount: 0,
        closedAt: expect.any(String),
      }),
    ]);
    // Never another host's parties, and no internal identifiers.
    expect(JSON.stringify(listed.body)).not.toMatch(/hostUserId|tokenHash/);
    const others = await http
      .get('/parties')
      .set('Authorization', stranger)
      .expect(200);
    expect(others.body.parties).toEqual([]);
  });
});
