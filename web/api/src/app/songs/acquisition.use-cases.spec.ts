import { ALLOWED_CHANNEL, makeSongs } from './song.test-support.js';
import type { SongSearchResult } from './song.types.js';

const VIDEO = 'abcdefghijk';

function video(channel = ALLOWED_CHANNEL): SongSearchResult {
  return {
    provider: 'youtube',
    providerId: VIDEO,
    providerAccountId: channel,
    title: 'Owned song',
    artist: 'Owner',
    durationMs: 180_000,
    thumbnailUrl: null,
    sourceUrl: `https://www.youtube.com/watch?v=${VIDEO}`,
  };
}

describe('AcquisitionUseCases', () => {
  it('requires permission and an allowlisted channel', async () => {
    const env = makeSongs();
    env.videos.video = video();
    await expect(
      env.acquisitions.acquire(null, VIDEO, false),
    ).rejects.toMatchObject({
      code: 'ACQUISITION_NOT_ALLOWED',
    });
    env.videos.video = video('UCbbbbbbbbbbbbbbbbbbbbbb');
    await expect(
      env.acquisitions.acquire(null, VIDEO, true),
    ).rejects.toMatchObject({
      code: 'ACQUISITION_NOT_ALLOWED',
    });
    expect(env.acquisitionJobs).toHaveLength(0);
  });

  it('accepts any channel when the operator turns the allowlist off', async () => {
    const env = makeSongs({ allowAnyChannel: true });
    env.videos.video = video('UCbbbbbbbbbbbbbbbbbbbbbb');
    await expect(
      env.acquisitions.acquire(null, VIDEO, false),
    ).rejects.toMatchObject({ code: 'ACQUISITION_NOT_ALLOWED' });
    const added = await env.acquisitions.acquire(null, VIDEO, true);
    expect(added.duplicate).toBe(false);
    const [annotated] = await env.acquisitions.annotate([
      { ...video('UCcccccccccccccccccccccc'), providerId: 'othervideo1' },
    ]);
    expect(annotated.acquirable).toBe(true);
  });

  it('annotates search results with acquirability and library state', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const added = await env.acquisitions.acquire(null, VIDEO, true);
    const other = {
      ...video('UCbbbbbbbbbbbbbbbbbbbbbb'),
      providerId: 'zyxwvutsrqp',
    };
    const noChannel = {
      ...video(),
      providerId: 'nochannel01',
      providerAccountId: null,
    };
    const fresh = { ...video(), providerId: 'freshvideo1' };
    const annotated = await env.acquisitions.annotate([
      video(),
      other,
      noChannel,
      fresh,
    ]);
    expect(
      annotated.map((r) => [
        r.providerId,
        r.acquirable,
        r.songId,
        r.acquisitionStatus,
      ]),
    ).toEqual([
      [VIDEO, true, added.song.id, 'QUEUED'],
      ['zyxwvutsrqp', false, null, null],
      ['nochannel01', false, null, null],
      ['freshvideo1', true, null, null],
    ]);
    expect(await env.acquisitions.annotate([])).toEqual([]);
  });

  it('exposes the acquisition on the song record', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const added = await env.acquisitions.acquire(null, VIDEO, true);
    const song = await env.songs.getSong(added.song.id);
    expect(song.acquisition).toMatchObject({
      id: added.job.id,
      status: 'QUEUED',
    });
  });

  it('creates, dispatches and de-duplicates acquisitions, recording who attested', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const first = await env.acquisitions.acquire({ id: 'user-1' }, VIDEO, true);
    expect(first.duplicate).toBe(false);
    expect(first.song.addedByUserId).toBe('user-1');
    expect(first.song.permissionConfirmedAt).not.toBeNull();
    expect(env.acquisitionJobs).toHaveLength(1);
    expect(env.acquisitionJobs[0].storageKey).toBe(
      `original/youtube/${VIDEO}/attempt-1/source.flac`,
    );
    const second = await env.acquisitions.acquire(
      { id: 'user-2' },
      VIDEO,
      true,
    );
    expect(second).toMatchObject({
      duplicate: true,
      job: { id: first.job.id },
    });
    expect(env.acquisitionJobs).toHaveLength(1);
  });

  it('rejects a RUNNING callback for a different video', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const { job } = await env.acquisitions.acquire(null, VIDEO, true);
    await expect(
      env.acquisitions.handleWorkerStatus(job.id, {
        status: 'RUNNING',
        attempt: 1,
        progress: 1,
        videoId: 'zzzzzzzzzzz',
      }),
    ).rejects.toMatchObject({ code: 'JOB_MISMATCH' });
  });

  it('completes into a dispatched processing job', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const { job } = await env.acquisitions.acquire(null, VIDEO, true);
    await env.acquisitions.handleWorkerStatus(job.id, {
      status: 'RUNNING',
      attempt: 1,
      progress: 10,
      videoId: VIDEO,
    });
    await env.storage.write(job.storageKey, new Uint8Array(100));
    const result = await env.acquisitions.handleWorkerStatus(job.id, {
      status: 'SUCCEEDED',
      attempt: 1,
      output: {
        storageKey: job.storageKey,
        mimeType: 'audio/flac',
        sizeBytes: 100,
        checksum: 'c'.repeat(64),
      },
    });
    expect(result.job.status).toBe('SUCCEEDED');
    expect(result.processingJob?.status).toBe('QUEUED');
    expect(env.audioJobs).toHaveLength(1);
    expect(env.audioJobs[0].input.sha256).toBe('c'.repeat(64));
  });

  it('retries transient download failures under a new attempt key', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const { job } = await env.acquisitions.acquire(null, VIDEO, true);
    const result = await env.acquisitions.handleWorkerStatus(job.id, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'YOUTUBE_DOWNLOAD_FAILED',
      errorMessage: 'network',
    });
    expect(result.job).toMatchObject({ status: 'QUEUED', attempt: 2 });
    expect(env.acquisitionJobs.at(-1)?.storageKey).toContain('attempt-2');
  });

  it('lets a person retry a download past the automatic limit', async () => {
    const env = makeSongs();
    env.videos.video = video();
    const { job } = await env.acquisitions.acquire(null, VIDEO, true);
    await expect(env.acquisitions.retry(job.id)).rejects.toMatchObject({
      code: 'RETRY_NOT_ALLOWED',
    });
    for (const attempt of [1, 2, 3])
      await env.acquisitions.handleWorkerStatus(job.id, {
        status: 'FAILED',
        attempt,
        errorCode: 'YOUTUBE_DOWNLOAD_FAILED',
        errorMessage: 'network',
      });
    const again = await env.acquisitions.retry(job.id);
    expect(again.job).toMatchObject({
      status: 'QUEUED',
      attempt: 4,
      maxAttempts: 4,
    });
    expect(env.acquisitionJobs.at(-1)?.storageKey).toContain('attempt-4');
  });

  it('sends a waiting acquisition again only when the queue lost it', async () => {
    const env = makeSongs();
    env.videos.video = video();
    await env.acquisitions.acquire(null, VIDEO, true);
    env.advance(61_000);
    expect(await env.acquisitions.reconcile()).toEqual({
      dispatched: 0,
      stalled: 0,
    });
    env.acquisitionQueue.lose();
    expect(await env.acquisitions.reconcile()).toMatchObject({
      dispatched: 1,
    });
    expect(env.acquisitionJobs).toHaveLength(2);
  });
});
