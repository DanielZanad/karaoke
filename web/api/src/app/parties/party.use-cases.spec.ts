import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
  ValidationError,
} from '../shared/application.errors.js';
import { normalizeRoomCode } from './party.rules.js';
import { host, makeParties } from './party.test-support.js';

describe('PartyUseCases', () => {
  it('creates an open party with a host participant, room code and join URL', async () => {
    const t = makeParties();
    const { session } = await t.party({ maxQueuedPerParticipant: 2 });
    expect(session.party.status).toBe('OPEN');
    expect(normalizeRoomCode(session.party.roomCode)).toBe(
      session.party.roomCode,
    );
    expect(session.joinUrl).toBe(
      `https://karaoke.test/join/${session.party.roomCode}`,
    );
    expect(session.participant).toMatchObject({
      role: 'HOST',
      userId: host.id,
    });
    expect(session.party.settings).toEqual({
      allowDuplicateRequests: false,
      maxQueuedPerParticipant: 2,
    });
    // Only the hash of the token is persisted.
    const stored = [...t.repository.participants.values()][0];
    expect(stored.tokenHash).not.toBe(session.participantToken);
  });

  it("lists only the host's own parties, open ones first, with their counts", async () => {
    const t = makeParties();
    const first = await t.party({ name: 'First' });
    t.advance(60_000);
    const second = await t.party({ name: 'Second' });
    t.advance(60_000);
    const third = await t.party({ name: 'Third' });
    await t.parties.closeParty(third.hostContext);
    await t.parties.createParty(
      { id: '00000000-0000-4000-8000-000000000002', displayName: 'Other' },
      { name: 'Not mine' },
    );

    const bia = await t.guest(second.session.party.roomCode, 'Bia');
    const jonas = await t.guest(second.session.party.roomCode, 'Jonas');
    await t.parties.leaveParty(jonas.context);
    const song = t.repository.addSong();
    const other = t.repository.addSong();
    await t.queue.addSong(bia.context, { songId: song.id });
    await t.queue.addSong(second.hostContext, { songId: other.id });

    const listed = await t.parties.listHostParties(host.id);
    expect(listed.map((summary) => summary.party.name)).toEqual([
      'Second',
      'First',
      'Third',
    ]);
    expect(listed[0]).toMatchObject({
      guestCount: 2,
      activeGuestCount: 1,
      queuedCount: 2,
      playedCount: 0,
    });
    expect(listed[1]).toMatchObject({ guestCount: 0, queuedCount: 0 });
    expect(listed[2].party.status).toBe('CLOSED');
    expect(first.session.party.id).toBe(listed[1].party.id);
  });

  it('leaves the join URL to the client when no client URL is configured', async () => {
    for (const publicClientUrl of [null, '', '  ']) {
      const t = makeParties({ publicClientUrl });
      const { session } = await t.party();
      expect(session.joinUrl).toBeNull();
      expect(t.parties.joinUrl(session.party.roomCode)).toBeNull();
    }
  });

  it('rejects invalid party settings', async () => {
    const t = makeParties();
    await expect(
      t.party({ maxQueuedPerParticipant: 0 }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      t.parties.createParty(host, { name: '  ' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('lets guests join by case-insensitive room code without an account', async () => {
    const t = makeParties();
    const { session } = await t.party();
    const { session: guest, context } = await t.guest(
      session.party.roomCode.toLowerCase(),
      '  Ana   Maria ',
    );
    expect(guest.participant).toMatchObject({
      role: 'GUEST',
      userId: null,
      displayName: 'Ana Maria',
    });
    expect(context.participant.id).toBe(guest.participant.id);
    expect(t.events.publish).toHaveBeenCalledWith(session.party.id, {
      type: 'party:participant-joined',
      participant: guest.participant,
    });
  });

  it('shows who hosts and how many guests are in before joining', async () => {
    const t = makeParties();
    const { session } = await t.party();
    const { roomCode } = session.party;
    await t.guest(roomCode, 'Bia');
    const left = await t.guest(roomCode, 'Leo');
    await t.parties.leaveParty(left.context);
    expect(await t.parties.previewParty(roomCode)).toMatchObject({
      hostName: 'Host',
      guestCount: 1,
      participantCount: 2,
    });
  });

  it('rejects unknown codes, closed parties and full parties', async () => {
    const t = makeParties({ maxParticipants: 2 });
    const { session, hostContext } = await t.party();
    await expect(t.guest('ZZZZZZ')).rejects.toBeInstanceOf(NotFoundError);
    await t.guest(session.party.roomCode);
    await expect(t.guest(session.party.roomCode)).rejects.toMatchObject({
      code: 'PARTY_FULL',
    });
    await t.parties.closeParty(hostContext);
    await expect(t.guest(session.party.roomCode)).rejects.toMatchObject({
      code: 'PARTY_CLOSED',
    });
  });

  it('restores a guest via token and tracks presence changes', async () => {
    const t = makeParties();
    const { session } = await t.party();
    const { session: guest, context } = await t.guest(session.party.roomCode);
    t.events.publish.mockClear();

    await t.parties.markDisconnected(context);
    const restored = await t.parties.authenticateParticipant(
      guest.participantToken,
    );
    expect(restored.participant.status).toBe('DISCONNECTED');
    await t.parties.markConnected(restored);
    await t.parties.markConnected(restored);

    const snapshot = await t.parties.getSnapshot(restored);
    expect(snapshot.self.status).toBe('ACTIVE');
    expect(snapshot.participants).toHaveLength(2);
    // Repeated "connected" with no change is not re-broadcast.
    expect(t.events.publish).toHaveBeenCalledTimes(2);
  });

  it('revokes the token of a guest who leaves or is removed', async () => {
    const t = makeParties();
    const { session, hostContext } = await t.party();
    const a = await t.guest(session.party.roomCode, 'A');
    const b = await t.guest(session.party.roomCode, 'B');

    await t.parties.leaveParty(a.context);
    await expect(
      t.parties.authenticateParticipant(a.session.participantToken),
    ).rejects.toBeInstanceOf(UnauthenticatedError);

    await expect(
      t.parties.removeParticipant(b.context, hostContext.participant.id),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await t.parties.removeParticipant(hostContext, b.session.participant.id);
    await expect(
      t.parties.authenticateParticipant(b.session.participantToken),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(t.events.disconnectParticipant).toHaveBeenCalledWith(
      session.party.id,
      b.session.participant.id,
    );
    const snapshot = await t.parties.getSnapshot(hostContext);
    expect(snapshot.participants.map((p) => p.id)).toEqual([
      hostContext.participant.id,
    ]);
  });

  it('does not let the host leave and keeps host operations host-only', async () => {
    const t = makeParties();
    const { session, hostContext } = await t.party();
    const guest = await t.guest(session.party.roomCode);
    await expect(t.parties.leaveParty(hostContext)).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(
      t.parties.updateParty(guest.context, { name: 'Mine' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.parties.closeParty(guest.context)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const updated = await t.parties.updateParty(hostContext, {
      name: 'Saturday',
      allowDuplicateRequests: true,
    });
    expect(updated).toMatchObject({
      name: 'Saturday',
      settings: { allowDuplicateRequests: true, maxQueuedPerParticipant: null },
    });
  });

  it('issues a fresh host token only to the owning user and revokes the old one', async () => {
    const t = makeParties();
    const { session } = await t.party();
    await expect(
      t.parties.resumeHostSession(
        '00000000-0000-4000-8000-000000000099',
        session.party.id,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    const resumed = await t.parties.resumeHostSession(
      host.id,
      session.party.id,
    );
    expect(resumed.participant.id).toBe(session.participant.id);
    await expect(
      t.parties.authenticateParticipant(session.participantToken),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(
      t.parties.authenticateParticipant(resumed.participantToken),
    ).resolves.toMatchObject({ participant: { role: 'HOST' } });
  });

  it('closes the party, stops playback and disconnects everyone', async () => {
    const t = makeParties();
    const { session, hostContext } = await t.party();
    const song = t.repository.addSong();
    await t.queue.addSong(hostContext, { songId: song.id });
    await t.playback.play(hostContext);
    const closed = await t.parties.closeParty(hostContext);
    expect(closed).toMatchObject({
      status: 'CLOSED',
      playback: { status: 'IDLE' },
    });
    expect(t.events.disconnectParty).toHaveBeenCalledWith(session.party.id);
    await expect(
      t.queue.addSong(hostContext, { songId: song.id }),
    ).rejects.toMatchObject({
      code: 'PARTY_CLOSED',
    });
  });

  it('lets participants read only songs queued in their own open party', async () => {
    const t = makeParties();
    const { session, hostContext } = await t.party();
    const { context: guest } = await t.guest(session.party.roomCode, 'Ana');
    const queued = t.repository.addSong();
    const other = t.repository.addSong();
    const item = await t.queue.addSong(hostContext, { songId: queued.id });
    await expect(
      t.parties.assertCanReadSong(guest, queued.id),
    ).resolves.toBeUndefined();
    await expect(
      t.parties.assertCanReadSong(guest, other.id),
    ).rejects.toMatchObject({ code: 'SONG_NOT_FOUND' });

    // A removed request stays readable (it may have been on screen) ...
    await t.queue.removeItem(hostContext, item.id);
    await expect(
      t.parties.assertCanReadSong(guest, queued.id),
    ).resolves.toBeUndefined();
    // ... until the party closes.
    await t.parties.closeParty(hostContext);
    await expect(
      t.parties.assertCanReadSong(hostContext, queued.id),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
