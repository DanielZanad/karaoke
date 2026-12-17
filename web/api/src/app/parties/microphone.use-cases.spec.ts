import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { IceServersService } from '../../infra/realtime/ice-servers.js';
import { MicrophoneUseCases, type Delivery } from './microphone.use-cases.js';
import { makeParties } from './party.test-support.js';

const SESSION = 'session-0001';
const offer = { type: 'offer', sdp: 'v=0 offer' };
const answer = { type: 'answer', sdp: 'v=0 answer' };
const candidate = {
  candidate: 'candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host',
  sdpMid: '0',
  sdpMLineIndex: 0,
};

async function setup() {
  const env = makeParties();
  const { session, hostContext } = await env.party();
  const alice = await env.guest(session.party.roomCode, 'Alice');
  const bob = await env.guest(session.party.roomCode, 'Bob');
  const mics = new MicrophoneUseCases({
    now: () => new Date('2026-12-17T20:00:00Z'),
  });
  return { mics, host: hostContext, alice: alice.context, bob: bob.context };
}

const events = (deliveries: Delivery[]) =>
  deliveries.map((delivery) => delivery.event);

describe('MicrophoneUseCases', () => {
  it('lets only the host claim the mixer and announces it to the party', async () => {
    const { mics, host, alice } = await setup();
    expect(() => mics.claimMixer(alice, 'alice-socket')).toThrow(
      expect.objectContaining({ code: 'HOST_ONLY' }),
    );
    expect(mics.claimMixer(host, 'host-tab-1')).toEqual([
      {
        to: 'party',
        partyId: host.party.id,
        event: 'mic:mixer',
        payload: {
          mixerAvailable: true,
          mixerParticipantId: host.participant.id,
        },
      },
    ]);
    expect(mics.snapshot(alice)).toMatchObject({ mixerAvailable: true });
  });

  it('tells a replaced mixer tab to stand down', async () => {
    const { mics, host } = await setup();
    mics.claimMixer(host, 'host-tab-1');
    const deliveries = mics.claimMixer(host, 'host-tab-2');
    expect(deliveries[0]).toEqual({
      to: 'socket',
      socketId: 'host-tab-1',
      event: 'mic:mixer-replaced',
      payload: {},
    });
  });

  it('relays a guest offer to the mixer and the answer back to the offering tab only', async () => {
    const { mics, host, alice } = await setup();
    mics.claimMixer(host, 'host-tab');
    const [toMixer] = mics.relay(alice, 'alice-phone', {
      targetParticipantId: host.participant.id,
      sessionId: SESSION,
      description: offer,
    });
    expect(toMixer).toEqual({
      to: 'socket',
      socketId: 'host-tab',
      event: 'rtc:signal',
      payload: {
        fromParticipantId: alice.participant.id,
        sessionId: SESSION,
        description: offer,
      },
    });
    const [toGuest] = mics.relay(host, 'host-tab', {
      targetParticipantId: alice.participant.id,
      sessionId: SESSION,
      description: answer,
    });
    expect(toGuest).toMatchObject({
      to: 'socket',
      socketId: 'alice-phone',
      payload: { description: answer },
    });
    const [ice] = mics.relay(host, 'host-tab', {
      targetParticipantId: alice.participant.id,
      sessionId: SESSION,
      candidate,
    });
    expect(ice).toMatchObject({
      socketId: 'alice-phone',
      payload: { candidate: { ...candidate, usernameFragment: null } },
    });
  });

  it('refuses signals that break the guest -> mixer topology', async () => {
    const { mics, host, alice, bob } = await setup();
    const signal = (target: string, extra: object) => ({
      targetParticipantId: target,
      sessionId: SESSION,
      ...extra,
    });
    expect(() =>
      mics.relay(
        alice,
        'a',
        signal(host.participant.id, { description: offer }),
      ),
    ).toThrow(expect.objectContaining({ code: 'MIXER_UNAVAILABLE' }));
    mics.claimMixer(host, 'host-tab');
    expect(() =>
      mics.relay(
        alice,
        'a',
        signal(bob.participant.id, { description: offer }),
      ),
    ).toThrow(expect.objectContaining({ code: 'INVALID_TARGET' }));
    expect(() =>
      mics.relay(
        alice,
        'a',
        signal(host.participant.id, { description: answer }),
      ),
    ).toThrow(expect.objectContaining({ code: 'INVALID_SIGNAL' }));
    expect(() =>
      mics.relay(alice, 'a', signal(host.participant.id, { candidate })),
    ).toThrow(expect.objectContaining({ code: 'UNKNOWN_SESSION' }));
    mics.relay(alice, 'a', signal(host.participant.id, { description: offer }));
    expect(() =>
      mics.relay(
        host,
        'other-host-tab',
        signal(alice.participant.id, { description: answer }),
      ),
    ).toThrow(expect.objectContaining({ code: 'NOT_MIXER' }));
    expect(() =>
      mics.relay(host, 'host-tab', {
        ...signal(alice.participant.id, { description: answer }),
        sessionId: 'session-old1',
      }),
    ).toThrow(expect.objectContaining({ code: 'UNKNOWN_SESSION' }));
    expect(() =>
      mics.relay(
        host,
        'host-tab',
        signal(bob.participant.id, { description: answer }),
      ),
    ).toThrow(expect.objectContaining({ code: 'UNKNOWN_SESSION' }));
  });

  it('validates signal payloads', async () => {
    const { mics, host, alice } = await setup();
    mics.claimMixer(host, 'host-tab');
    const base = {
      targetParticipantId: host.participant.id,
      sessionId: SESSION,
    };
    for (const bad of [
      null,
      { ...base },
      { ...base, description: offer, candidate },
      { ...base, sessionId: 'x', description: offer },
      { ...base, description: { type: 'offer', sdp: 'x'.repeat(40_000) } },
      { ...base, description: { type: 'pranswer', sdp: 'v=0' } },
    ])
      expect(() => mics.relay(alice, 'a', bad)).toThrow(
        expect.objectContaining({ kind: 'validation' }),
      );
  });

  it('tracks guest microphone state and host moderation', async () => {
    const { mics, host, alice } = await setup();
    expect(() =>
      mics.updateState(host, {
        enabled: true,
        muted: false,
        connection: 'IDLE',
      }),
    ).toThrow(expect.objectContaining({ code: 'NOT_A_GUEST' }));
    expect(() => mics.updateState(alice, { enabled: 'yes' })).toThrow(
      expect.objectContaining({ code: 'INVALID_MIC_STATE' }),
    );
    mics.updateState(alice, {
      enabled: true,
      muted: false,
      connection: 'CONNECTED',
    });
    expect(() =>
      mics.moderate(alice, {
        participantId: alice.participant.id,
        hostMuted: true,
      }),
    ).toThrow(expect.objectContaining({ code: 'HOST_ONLY' }));
    const [moderated] = mics.moderate(host, {
      participantId: alice.participant.id,
      hostMuted: true,
    });
    expect(moderated).toMatchObject({
      event: 'mic:state',
      payload: { mic: { hostMuted: true, connection: 'CONNECTED' } },
    });
    // Guest updates keep the host's decision.
    mics.updateState(alice, {
      enabled: true,
      muted: true,
      connection: 'CONNECTED',
    });
    expect(mics.snapshot(host).mics[0]).toMatchObject({
      muted: true,
      hostMuted: true,
    });
    // Disabling resets the connection.
    mics.updateState(alice, {
      enabled: false,
      muted: false,
      connection: 'CONNECTED',
    });
    expect(mics.snapshot(host).mics[0].connection).toBe('IDLE');
  });

  it('cleans up when the mixer or a guest disconnects', async () => {
    const { mics, host, alice } = await setup();
    mics.claimMixer(host, 'host-tab');
    mics.updateState(alice, {
      enabled: true,
      muted: false,
      connection: 'CONNECTED',
    });
    mics.relay(alice, 'alice-phone', {
      targetParticipantId: host.participant.id,
      sessionId: SESSION,
      description: offer,
    });

    expect(mics.release(host, 'some-other-host-tab', false)).toEqual([]);
    expect(events(mics.release(host, 'host-tab', true))).toEqual(['mic:mixer']);
    expect(mics.snapshot(alice).mixerAvailable).toBe(false);

    mics.claimMixer(host, 'host-tab-2');
    // A second tab of the guest closing keeps the microphone.
    expect(events(mics.release(alice, 'alice-laptop', false))).toEqual([]);
    expect(events(mics.release(alice, 'alice-phone', true))).toEqual([
      'mic:removed',
    ]);
    expect(mics.snapshot(host).mics).toEqual([]);
  });
});

describe('IceServersService', () => {
  const service = (values: Record<string, string>) =>
    new IceServersService({
      get: (key: string, fallback?: unknown) => values[key] ?? fallback,
    } as ConfigService);

  it('returns no servers by default (same-LAN host candidates)', () => {
    expect(service({}).forParticipant('p1')).toEqual({ iceServers: [] });
  });

  it('issues coturn REST credentials that expire', () => {
    const secret = 'f'.repeat(64);
    const now = new Date('2026-12-17T20:00:00Z');
    const { iceServers } = service({
      RTC_STUN_URLS: 'stun:stun.example.test:3478',
      TURN_URLS:
        'turn:turn.example.test:3478?transport=udp, turns:turn.example.test:5349',
      TURN_SHARED_SECRET: secret,
      TURN_CREDENTIAL_TTL_SECONDS: '600',
    }).forParticipant('p1', now);
    expect(iceServers[0]).toEqual({ urls: ['stun:stun.example.test:3478'] });
    const expiry = now.getTime() / 1000 + 600;
    expect(iceServers[1]).toEqual({
      urls: [
        'turn:turn.example.test:3478?transport=udp',
        'turns:turn.example.test:5349',
      ],
      username: `${expiry}:p1`,
      credential: createHmac('sha1', secret)
        .update(`${expiry}:p1`)
        .digest('base64'),
    });
  });
});
