import {
  ForbiddenError,
  ValidationError,
} from '../shared/application.errors.js';
import { makeParties } from './party.test-support.js';
import { currentPositionMs } from './playback.use-cases.js';

async function setup() {
  const t = makeParties();
  const { session, hostContext } = await t.party();
  const guest = await t.guest(session.party.roomCode);
  const add = async (title: string, playable = true) =>
    t.queue.addSong(guest.context, {
      songId: t.repository.addSong({
        title,
        playable,
        processing: !playable,
        durationMs: 200_000,
      }).id,
    });
  return { ...t, session, hostContext, guest: guest.context, add };
}

describe('PlaybackUseCases', () => {
  it('starts the first playable song and reconstructs position from timestamps', async () => {
    const t = await setup();
    await t.add('Processing', false);
    const ready = await t.add('Ready');
    const { playback, queue } = await t.playback.play(t.hostContext);
    expect(playback).toMatchObject({
      status: 'PLAYING',
      queueItemId: ready.id,
      positionMs: 0,
      version: 1,
    });
    expect(queue[0]).toMatchObject({ id: ready.id, status: 'PLAYING' });
    t.advance(5_000);
    expect(
      currentPositionMs(
        playback,
        new Date(playback.updatedAt.getTime() + 5_000),
      ),
    ).toBe(5_000);
    expect(t.events.publish).toHaveBeenLastCalledWith(
      t.session.party.id,
      expect.objectContaining({ type: 'playback:started', playback }),
    );
  });

  it('pauses, seeks and resumes with monotonically increasing versions', async () => {
    const t = await setup();
    await t.add('A');
    await t.playback.play(t.hostContext);
    const paused = await t.playback.pause(t.hostContext, {
      positionMs: 12_000,
    });
    expect(paused.playback).toMatchObject({
      status: 'PAUSED',
      positionMs: 12_000,
      version: 2,
    });
    const sought = await t.playback.seek(t.hostContext, { positionMs: 30_000 });
    expect(sought.playback).toMatchObject({
      status: 'PAUSED',
      positionMs: 30_000,
      version: 3,
    });
    const resumed = await t.playback.play(t.hostContext);
    expect(resumed.playback).toMatchObject({
      status: 'PLAYING',
      positionMs: 30_000,
      version: 4,
    });
    // Playing while already playing is a no-op and is not re-broadcast.
    t.events.publish.mockClear();
    expect((await t.playback.play(t.hostContext)).playback.version).toBe(4);
    expect(t.events.publish).not.toHaveBeenCalled();
    await expect(
      t.playback.seek(t.hostContext, { positionMs: 999_999 }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      t.playback.pause(t.hostContext, { positionMs: -1 }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('only lets the host control playback', async () => {
    const t = await setup();
    await t.add('A');
    await expect(t.playback.play(t.guest)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(t.playback.skip(t.guest)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(t.playback.getPlayback(t.guest)).resolves.toBeDefined();
  });

  it('skips to the next song cued at position 0, then idles when the queue ends', async () => {
    const t = await setup();
    const a = await t.add('A');
    const b = await t.add('B');
    await t.playback.play(t.hostContext);
    const skipped = await t.playback.skip(t.hostContext);
    expect(skipped.playback).toMatchObject({
      status: 'PAUSED',
      queueItemId: b.id,
      positionMs: 0,
    });
    expect(t.repository.items.get(a.id)?.status).toBe('SKIPPED');
    const done = await t.playback.complete(t.hostContext, {
      queueItemId: b.id,
    });
    expect(done.playback).toMatchObject({ status: 'IDLE', queueItemId: null });
    expect(done.queue).toEqual([]);
    expect(t.repository.items.get(b.id)?.status).toBe('PLAYED');
    await expect(t.playback.skip(t.hostContext)).rejects.toMatchObject({
      code: 'NOTHING_PLAYING',
    });
    await expect(t.playback.play(t.hostContext)).rejects.toMatchObject({
      code: 'QUEUE_EMPTY',
    });
  });

  it('treats duplicate completion reports as no-ops', async () => {
    const t = await setup();
    const a = await t.add('A');
    const b = await t.add('B');
    await t.playback.play(t.hostContext);
    const first = await t.playback.complete(t.hostContext, {
      queueItemId: a.id,
    });
    const again = await t.playback.complete(t.hostContext, {
      queueItemId: a.id,
    });
    expect(again.playback).toEqual(first.playback);
    expect(again.playback.queueItemId).toBe(b.id);
  });

  it('jumps to a specific waiting song, skipping the current one', async () => {
    const t = await setup();
    const a = await t.add('A');
    const b = await t.add('B');
    const pending = await t.add('Pending', false);
    await t.playback.play(t.hostContext);
    await expect(
      t.playback.play(t.hostContext, { queueItemId: pending.id }),
    ).rejects.toMatchObject({ code: 'SONG_NOT_READY' });
    const jumped = await t.playback.play(t.hostContext, { queueItemId: b.id });
    expect(jumped.playback).toMatchObject({
      status: 'PLAYING',
      queueItemId: b.id,
    });
    expect(t.repository.items.get(a.id)?.status).toBe('SKIPPED');
  });

  it('counts the songs each singer sang to the end', async () => {
    const t = await setup();
    const songId = () =>
      t.repository.addSong({ title: 'Duet', playable: true }).id;
    const both = [t.guest.participant.id, t.hostContext.participant.id];
    const duet = await t.queue.addSong(t.hostContext, {
      songId: songId(),
      singerIds: both,
    });
    const solo = await t.add('Solo');
    await t.add('Skipped');
    await t.playback.play(t.hostContext);
    await t.playback.complete(t.hostContext, { queueItemId: duet.id });
    await t.playback.complete(t.hostContext, { queueItemId: solo.id });
    await t.playback.skip(t.hostContext);
    const { songsSung } = await t.parties.getSnapshot(t.hostContext);
    expect(songsSung).toEqual({ [both[0]]: 2, [both[1]]: 1 });
  });
});
