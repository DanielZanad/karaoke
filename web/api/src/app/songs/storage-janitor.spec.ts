import { randomUUID } from 'node:crypto';
import { makeSongs, wav } from './song.test-support.js';
import { StorageJanitor } from './storage-janitor.js';

const HOUR = 3_600_000;

describe('StorageJanitor', () => {
  it('deletes unreferenced old files and keeps assets, running attempts and recent files', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    const jobId = song.jobs[0].id;
    const original = song.audioAssets[0].storageKey;

    // Attempt 1 writes its outputs, then fails and is retried automatically.
    const failedOutputs = await env.writeOutputs(jobId);
    await env.processing.handleWorkerStatus(jobId, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'DEMUCS_FAILED',
      errorMessage: 'boom',
    });
    expect(env.repository.jobs.get(jobId)).toMatchObject({
      status: 'QUEUED',
      attempt: 2,
    });
    // Attempt 2 is running and has written part of its output.
    const running = `processed/${song.id}/${jobId}/attempt-2/instrumental.wav`;
    await env.storage.write(running, wav(3));
    // Files of a song that no longer exists.
    const deletedSong = `processed/${randomUUID()}/${randomUUID()}/attempt-1/vocals.wav`;
    await env.storage.write(deletedSong, wav(4));

    env.advance(2 * HOUR);
    // Just written and not recorded yet (an upload in progress).
    const fresh = `original/ab/${'ab'.repeat(32)}.wav`;
    await env.storage.write(fresh, wav(5));

    const janitor = new StorageJanitor(
      env.repository,
      env.storage,
      env.clock,
      HOUR,
    );
    const report = await janitor.sweep();

    expect(report).toMatchObject({
      skipped: false,
      deletedFiles: 3,
      keptFiles: 3,
    });
    expect(report.deletedBytes).toBeGreaterThan(0);
    expect([...env.storage.files.keys()].sort()).toEqual(
      [original, running, fresh].sort(),
    );
    for (const output of failedOutputs)
      expect(env.storage.files.has(output.storageKey)).toBe(false);
  });

  it('keeps the outputs of a finished job and removes them once the song is gone', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    const jobId = song.jobs[0].id;
    const outputs = await env.writeOutputs(jobId);
    await env.processing.handleWorkerStatus(jobId, {
      status: 'SUCCEEDED',
      attempt: 1,
      outputs,
    });
    // Another song keeps the database non-empty after the deletion below.
    await env.upload(9);
    env.advance(2 * HOUR);
    const janitor = new StorageJanitor(
      env.repository,
      env.storage,
      env.clock,
      HOUR,
    );
    await expect(janitor.sweep()).resolves.toMatchObject({ deletedFiles: 0 });

    // The database row goes, but (say) the file removal failed.
    await env.repository.deleteSong(song.id);
    await expect(janitor.sweep()).resolves.toMatchObject({ deletedFiles: 3 });
    expect(
      [...env.storage.files.keys()].some((key) => key.includes(song.id)),
    ).toBe(false);
  });

  it('refuses to sweep when the database knows no files but storage has some', async () => {
    const env = makeSongs();
    await env.storage.write('processed/x/y/attempt-1/vocals.wav', wav(1));
    env.advance(2 * HOUR);
    const report = await new StorageJanitor(
      env.repository,
      env.storage,
      env.clock,
      HOUR,
    ).sweep();
    expect(report).toMatchObject({ skipped: true, deletedFiles: 0 });
    expect(env.storage.files.size).toBe(1);
  });
});
