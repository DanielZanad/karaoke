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
 * Wireless-microphone signaling over real Socket.IO clients: mixer claim,
 * guest offer -> mixer, answer + ICE -> guest, authorization of targets,
 * moderation, and cleanup on disconnect. No media is involved: the API only
 * relays signaling.
 */
describe('Microphone signaling (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let baseUrl: string;
  const suffix = randomUUID().slice(0, 8);
  const sockets: Socket[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${((app.getHttpServer() as unknown as Server).address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    const user = await prisma.user.findUnique({
      where: { email: `mic-${suffix}@e2e.test` },
    });
    if (user) {
      await prisma.party.deleteMany({ where: { hostUserId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    await app.close();
  });

  async function connect(
    token: string,
  ): Promise<{ socket: Socket; snapshot: Record<string, any> }> {
    const socket = io(`${baseUrl}/parties`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    sockets.push(socket);
    const snapshot = await next<Record<string, any>>(socket, 'mic:snapshot');
    return { socket, snapshot };
  }

  function next<T = Record<string, any>>(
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

  const ask = (socket: Socket, event: string, body?: unknown) =>
    socket.timeout(3000).emitWithAck(event, body) as Promise<
      Record<string, any>
    >;

  it('relays offers, answers and ICE candidates between a guest and the host mixer', async () => {
    const http = request(app.getHttpServer());
    const { body: session } = await http
      .post('/auth/register')
      .send({
        email: `mic-${suffix}@e2e.test`,
        displayName: 'Host',
        password: 'password123',
      })
      .expect(201);
    const { body: created } = await http
      .post('/parties')
      .set('authorization', `Bearer ${session.accessToken}`)
      .send({ name: 'Mic party' })
      .expect(201);
    const join = async (displayName: string) =>
      (
        await http
          .post(`/parties/by-code/${created.party.roomCode}/join`)
          .send({ displayName })
          .expect(201)
      ).body;
    const alice = await join('Alice');
    const bob = await join('Bob');

    const rtc = await http
      .get(`/parties/${created.party.id}/rtc-config`)
      .set('authorization', `Bearer ${alice.participantToken}`)
      .expect(200);
    expect(rtc.body).toHaveProperty('iceServers');
    await http.get(`/parties/${created.party.id}/rtc-config`).expect(401);

    const host = await connect(created.participantToken);
    const a = await connect(alice.participantToken);
    const b = await connect(bob.participantToken);
    expect(a.snapshot).toMatchObject({ mixerAvailable: false, mics: [] });

    const hostId = created.participant.id as string;
    const aliceId = alice.participant.id as string;
    const offer = {
      targetParticipantId: hostId,
      sessionId: 'alice-session-1',
      description: { type: 'offer', sdp: 'v=0 offer' },
    };

    expect(await ask(a.socket, 'rtc:signal', offer)).toMatchObject({
      error: 'MIXER_UNAVAILABLE',
    });
    expect(await ask(a.socket, 'mic:claim-mixer')).toMatchObject({
      error: 'HOST_ONLY',
    });

    const announced = next(a.socket, 'mic:mixer');
    expect(await ask(host.socket, 'mic:claim-mixer')).toEqual({ ok: true });
    expect(await announced).toEqual({
      mixerAvailable: true,
      mixerParticipantId: hostId,
    });

    const stateSeen = next(host.socket, 'mic:state');
    expect(
      await ask(a.socket, 'mic:state', {
        enabled: true,
        muted: false,
        connection: 'CONNECTING',
      }),
    ).toEqual({ ok: true });
    expect(await stateSeen).toMatchObject({
      mic: { participantId: aliceId, enabled: true, connection: 'CONNECTING' },
    });

    const offerSeen = next(host.socket, 'rtc:signal');
    expect(await ask(a.socket, 'rtc:signal', offer)).toEqual({ ok: true });
    expect(await offerSeen).toEqual({
      fromParticipantId: aliceId,
      sessionId: 'alice-session-1',
      description: offer.description,
    });

    // Guests cannot signal each other.
    expect(
      await ask(a.socket, 'rtc:signal', {
        ...offer,
        targetParticipantId: bob.participant.id,
      }),
    ).toMatchObject({
      error: 'INVALID_TARGET',
    });

    const answerSeen = next(a.socket, 'rtc:signal');
    let bobGotSignal = false;
    b.socket.on('rtc:signal', () => (bobGotSignal = true));
    expect(
      await ask(host.socket, 'rtc:signal', {
        targetParticipantId: aliceId,
        sessionId: 'alice-session-1',
        description: { type: 'answer', sdp: 'v=0 answer' },
      }),
    ).toEqual({ ok: true });
    expect(await answerSeen).toMatchObject({
      fromParticipantId: hostId,
      description: { type: 'answer' },
    });

    const candidateSeen = next(host.socket, 'rtc:signal');
    await ask(a.socket, 'rtc:signal', {
      targetParticipantId: hostId,
      sessionId: 'alice-session-1',
      candidate: {
        candidate: 'candidate:1 1 udp 1 10.0.0.2 5000 typ host',
        sdpMid: '0',
        sdpMLineIndex: 0,
      },
    });
    expect(await candidateSeen).toMatchObject({ candidate: { sdpMid: '0' } });
    expect(bobGotSignal).toBe(false);

    const moderated = next(a.socket, 'mic:state');
    expect(
      await ask(host.socket, 'mic:moderate', {
        participantId: aliceId,
        hostMuted: true,
      }),
    ).toEqual({ ok: true });
    expect(await moderated).toMatchObject({ mic: { hostMuted: true } });

    // A reloaded host tab replaces the mixer; the old tab is told.
    const replaced = next(host.socket, 'mic:mixer-replaced');
    const host2 = await connect(created.participantToken);
    expect(host2.snapshot.mics).toHaveLength(1);
    await ask(host2.socket, 'mic:claim-mixer');
    await replaced;

    // The guest leaving removes their microphone for everyone.
    const removed = next(host2.socket, 'mic:removed');
    a.socket.disconnect();
    expect(await removed).toEqual({ participantId: aliceId });

    // The mixer tab closing tells guests the mixer is gone.
    const gone = next(b.socket, 'mic:mixer');
    host2.socket.disconnect();
    expect(await gone).toEqual({
      mixerAvailable: false,
      mixerParticipantId: null,
    });
  });
});
