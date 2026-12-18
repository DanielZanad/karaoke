import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../shared/application.errors.js';
import { host, makeParties } from './party.test-support.js';

async function setup(settings: Record<string, unknown> = {}) {
  const t = makeParties();
  const { session, hostContext } = await t.party(settings);
  const guest = await t.guest(session.party.roomCode, 'Guest');
  const other = await t.guest(session.party.roomCode, 'Other');
  return {
    ...t,
    session,
    hostContext,
    guest: guest.context,
    other: other.context,
  };
}

describe('QueueUseCases', () => {
  it('adds songs in order with the requester as default singer and broadcasts', async () => {
    const t = await setup();
    const a = t.repository.addSong({ title: 'A' });
    const b = t.repository.addSong({
      title: 'B',
      playable: false,
      processing: true,
    });
    const first = await t.queue.addSong(t.guest, { songId: a.id });
    const second = await t.queue.addSong(t.other, {
      songId: b.id,
      singerIds: [t.other.participant.id, t.guest.participant.id],
    });
    expect(first.singerIds).toEqual([t.guest.participant.id]);
    expect(second.singerIds).toEqual([
      t.other.participant.id,
      t.guest.participant.id,
    ]);
    const queue = await t.queue.listQueue(t.guest);
    expect(queue.map((item) => item.song.title)).toEqual(['A', 'B']);
    expect(t.events.publish).toHaveBeenLastCalledWith(
      t.session.party.id,
      expect.objectContaining({ type: 'queue:song-added', item: second }),
    );
  });

  it('offers guests the songs that can be sung or are being prepared', async () => {
    const t = await setup();
    t.repository.addSong({ title: 'Ready' });
    t.repository.addSong({ title: 'Failed', playable: false });
    t.repository.addSong({
      title: 'Preparing',
      playable: false,
      processing: true,
    });
    const titles = (await t.queue.listSongs(t.guest)).map((s) => s.title);
    expect(titles).toEqual(['Preparing', 'Ready']);

    await t.parties.closeParty(t.hostContext);
    const closed = await t.parties.authenticateParticipant(
      (await t.parties.resumeHostSession(host.id, t.session.party.id))
        .participantToken,
    );
    await expect(t.queue.listSongs(closed)).rejects.toMatchObject({
      code: 'PARTY_CLOSED',
    });
  });

  it('rejects invalid songs and singers', async () => {
    const t = await setup();
    const failed = t.repository.addSong({ playable: false, processing: false });
    const song = t.repository.addSong();
    await expect(
      t.queue.addSong(t.guest, { songId: 'nope' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      t.queue.addSong(t.guest, {
        songId: '00000000-0000-4000-8000-00000000abcd',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      t.queue.addSong(t.guest, { songId: failed.id }),
    ).rejects.toMatchObject({
      code: 'SONG_UNAVAILABLE',
    });
    await expect(
      t.queue.addSong(t.guest, {
        songId: song.id,
        singerIds: ['00000000-0000-4000-8000-00000000abcd'],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_SINGER' });
    await expect(
      t.queue.addSong(t.guest, { songId: song.id, singerIds: [] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('prevents duplicate requests unless the party allows them', async () => {
    const strict = await setup();
    const song = strict.repository.addSong();
    await strict.queue.addSong(strict.guest, { songId: song.id });
    await expect(
      strict.queue.addSong(strict.other, { songId: song.id }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_REQUEST' });

    const relaxed = await setup({ allowDuplicateRequests: true });
    const again = relaxed.repository.addSong();
    await relaxed.queue.addSong(relaxed.guest, { songId: again.id });
    await expect(
      relaxed.queue.addSong(relaxed.other, { songId: again.id }),
    ).resolves.toBeDefined();
  });

  it('enforces the per-participant limit for guests but not the host', async () => {
    const t = await setup({ maxQueuedPerParticipant: 1 });
    const [a, b, c, d] = [1, 2, 3, 4].map(() => t.repository.addSong());
    await t.queue.addSong(t.guest, { songId: a.id });
    await expect(
      t.queue.addSong(t.guest, { songId: b.id }),
    ).rejects.toMatchObject({
      code: 'QUEUE_LIMIT_REACHED',
    });
    await t.queue.addSong(t.hostContext, { songId: c.id });
    await t.queue.addSong(t.hostContext, { songId: d.id });
  });

  it('lets requesters remove their own waiting items and the host remove any', async () => {
    const t = await setup();
    const [a, b] = [1, 2].map(() => t.repository.addSong());
    const mine = await t.queue.addSong(t.guest, { songId: a.id });
    const theirs = await t.queue.addSong(t.other, { songId: b.id });
    await expect(t.queue.removeItem(t.guest, theirs.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(
      (await t.queue.removeItem(t.guest, mine.id)).map((i) => i.id),
    ).toEqual([theirs.id]);
    expect(await t.queue.removeItem(t.hostContext, theirs.id)).toEqual([]);
    await expect(
      t.queue.removeItem(t.hostContext, theirs.id),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('does not remove the current song (skip it instead)', async () => {
    const t = await setup();
    const song = t.repository.addSong();
    const item = await t.queue.addSong(t.guest, { songId: song.id });
    await t.playback.play(t.hostContext);
    await expect(
      t.queue.removeItem(t.hostContext, item.id),
    ).rejects.toMatchObject({
      code: 'QUEUE_ITEM_NOT_WAITING',
    });
  });

  it('lets only the host reorder, and rejects stale orderings', async () => {
    const t = await setup();
    const items = [];
    for (const title of ['A', 'B', 'C'])
      items.push(
        await t.queue.addSong(t.hostContext, {
          songId: t.repository.addSong({ title }).id,
        }),
      );
    const [a, b, c] = items;
    await expect(
      t.queue.reorder(t.guest, [c.id, b.id, a.id]),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      t.queue.reorder(t.hostContext, [c.id, a.id]),
    ).rejects.toMatchObject({
      code: 'STALE_QUEUE',
    });
    const queue = await t.queue.reorder(t.hostContext, [c.id, a.id, b.id]);
    expect(queue.map((item) => item.song.title)).toEqual(['C', 'A', 'B']);
    // Newly added songs go to the end.
    await t.queue.addSong(t.guest, {
      songId: t.repository.addSong({ title: 'D' }).id,
    });
    expect((await t.queue.listQueue(t.guest)).map((i) => i.song.title)).toEqual(
      ['C', 'A', 'B', 'D'],
    );
    await expect(t.queue.reorder(t.hostContext, 'x')).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      t.queue.reorder(t.hostContext, [a.id, a.id]),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(ConflictError).toBeDefined();
  });
});
