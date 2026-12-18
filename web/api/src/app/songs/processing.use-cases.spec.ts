import { ProcessingJobConflictError } from './song.errors.js';
import { makeSongs } from './song.test-support.js';

async function uploaded() {
  const env = makeSongs();
  const { song } = await env.upload();
  return { ...env, songId: song.id, jobId: song.jobs[0].id };
}

describe('ProcessingUseCases', () => {
  it('dispatches new uploads with the checksum and marks them enqueued', async () => {
    const env = await uploaded();
    expect(env.audioJobs).toHaveLength(1);
    expect(env.audioJobs[0].input.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(env.audioJobs[0].outputs.map((output) => output.storageKey)).toEqual(
      [
        `processed/${env.songId}/${env.jobId}/attempt-1/instrumental.wav`,
        `processed/${env.songId}/${env.jobId}/attempt-1/vocals.wav`,
      ],
    );
    expect(env.repository.jobs.get(env.jobId)?.enqueuedAt).not.toBeNull();
  });

  it('leaves the job undispatched when the queue is down and the reconciler re-sends it', async () => {
    const env = makeSongs();
    env.audioQueue.fail = true;
    const { song } = await env.upload();
    const jobId = song.jobs[0].id;
    expect(env.repository.jobs.get(jobId)).toMatchObject({
      status: 'QUEUED',
      enqueuedAt: null,
    });

    env.audioQueue.fail = false;
    expect(await env.processing.reconcile()).toEqual({
      dispatched: 0,
      stalled: 0,
    });
    env.advance(61_000);
    expect(await env.processing.reconcile()).toEqual({
      dispatched: 1,
      stalled: 0,
    });
    expect(env.audioJobs).toHaveLength(1);
    expect(env.repository.jobs.get(jobId)?.enqueuedAt).not.toBeNull();
  });

  it('sends a waiting job again only when the queue lost it', async () => {
    const env = await uploaded();
    env.advance(61_000);
    // Still on the queue (a worker is just busy or stopped): left alone.
    expect(await env.processing.reconcile()).toEqual({
      dispatched: 0,
      stalled: 0,
    });
    // Redis was emptied, but cannot be asked right now: still left alone.
    env.audioQueue.lose();
    env.audioQueue.fail = true;
    expect(await env.processing.reconcile()).toMatchObject({ dispatched: 0 });
    // Reachable again: the lost job is sent once more.
    env.audioQueue.fail = false;
    expect(await env.processing.reconcile()).toMatchObject({ dispatched: 1 });
    expect(env.audioJobs.map((job) => job.jobId)).toEqual([
      env.jobId,
      env.jobId,
    ]);
    // The new send refreshed the job, so the grace period starts again.
    expect(await env.processing.reconcile()).toMatchObject({ dispatched: 0 });
  });

  it('tracks progress monotonically and completes with validated outputs', async () => {
    const env = await uploaded();
    await env.processing.handleWorkerStatus(env.jobId, {
      status: 'RUNNING',
      attempt: 1,
      progress: 40,
    });
    const job = await env.processing.handleWorkerStatus(env.jobId, {
      status: 'RUNNING',
      attempt: 1,
      progress: 10,
    });
    expect(job.progress).toBe(40);

    const outputs = await env.writeOutputs(env.jobId);
    const done = await env.processing.handleWorkerStatus(env.jobId, {
      status: 'SUCCEEDED',
      attempt: 1,
      outputs,
    });
    expect(done.status).toBe('SUCCEEDED');
    const song = await env.songs.getSong(env.songId);
    expect(song.audioAssets.map((asset) => asset.role).sort()).toEqual([
      'INSTRUMENTAL',
      'ORIGINAL',
      'VOCALS',
    ]);
  });

  it('treats a repeated terminal callback as a no-op but rejects a different one', async () => {
    const env = await uploaded();
    const outputs = await env.writeOutputs(env.jobId);
    await env.processing.handleWorkerStatus(env.jobId, {
      status: 'SUCCEEDED',
      attempt: 1,
      outputs,
    });
    await expect(
      env.processing.handleWorkerStatus(env.jobId, {
        status: 'SUCCEEDED',
        attempt: 1,
        outputs,
      }),
    ).resolves.toMatchObject({ status: 'SUCCEEDED' });
    await expect(
      env.processing.handleWorkerStatus(env.jobId, {
        status: 'FAILED',
        attempt: 1,
        errorCode: 'DEMUCS_FAILED',
        errorMessage: 'late',
      }),
    ).rejects.toMatchObject({ code: 'TERMINAL_STATE' });
  });

  it('rejects stale attempts and outputs outside the attempt prefix', async () => {
    const env = await uploaded();
    await expect(
      env.processing.handleWorkerStatus(env.jobId, {
        status: 'RUNNING',
        attempt: 2,
        progress: 1,
      }),
    ).rejects.toMatchObject({ code: 'STALE_ATTEMPT' });
    const outputs = await env.writeOutputs(env.jobId);
    await expect(
      env.processing.handleWorkerStatus(env.jobId, {
        status: 'SUCCEEDED',
        attempt: 1,
        outputs: outputs.map((o) => ({
          ...o,
          storageKey: `original/${o.role}.wav`,
        })),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' });
    expect(env.repository.jobs.get(env.jobId)?.status).toBe('QUEUED');
  });

  it('retries transient failures automatically but not permanent ones', async () => {
    const env = await uploaded();
    const retried = await env.processing.handleWorkerStatus(env.jobId, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'DEMUCS_FAILED',
      errorMessage: 'out of memory',
    });
    expect(retried).toMatchObject({ status: 'QUEUED', attempt: 2 });
    expect(env.audioJobs.at(-1)?.attempt).toBe(2);

    const failed = await env.processing.handleWorkerStatus(env.jobId, {
      status: 'FAILED',
      attempt: 2,
      errorCode: 'INVALID_AUDIO',
      errorMessage: 'not audio',
    });
    expect(failed).toMatchObject({
      status: 'FAILED',
      attempt: 2,
      errorCode: 'INVALID_AUDIO',
    });
  });

  it('allows manual retry only for failed jobs', async () => {
    const env = await uploaded();
    await expect(env.processing.retry(env.jobId)).rejects.toBeInstanceOf(
      ProcessingJobConflictError,
    );
    await env.processing.handleWorkerStatus(env.jobId, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'INVALID_AUDIO',
      errorMessage: 'bad',
    });
    await expect(env.processing.retry(env.jobId)).resolves.toMatchObject({
      status: 'QUEUED',
      attempt: 2,
    });
  });

  it('stops retrying by itself at the limit, but a person can go on', async () => {
    const env = await uploaded();
    const fail = (attempt: number) =>
      env.processing.handleWorkerStatus(env.jobId, {
        status: 'FAILED',
        attempt,
        errorCode: 'DEMUCS_FAILED',
        errorMessage: 'out of memory',
      });
    await fail(1);
    await fail(2);
    expect(await fail(3)).toMatchObject({ status: 'FAILED', attempt: 3 });
    expect(await env.processing.retry(env.jobId)).toMatchObject({
      status: 'QUEUED',
      attempt: 4,
      maxAttempts: 4,
    });
    expect(env.audioJobs.at(-1)).toMatchObject({ attempt: 4, maxAttempts: 4 });
    // One request gives one more attempt, not a new series.
    expect(await fail(4)).toMatchObject({ status: 'FAILED', attempt: 4 });
  });

  it('fails stalled jobs and retries them', async () => {
    const env = await uploaded();
    await env.processing.handleWorkerStatus(env.jobId, {
      status: 'RUNNING',
      attempt: 1,
      progress: 5,
    });
    env.advance(601_000);
    expect(await env.processing.reconcile()).toMatchObject({ stalled: 1 });
    expect(env.repository.jobs.get(env.jobId)).toMatchObject({
      status: 'QUEUED',
      attempt: 2,
    });
  });

  it('reports unknown jobs as UNKNOWN_JOB', async () => {
    const env = makeSongs();
    await expect(
      env.processing.handleWorkerStatus(
        '00000000-0000-4000-8000-000000000000',
        {
          status: 'RUNNING',
          attempt: 1,
          progress: 1,
        },
      ),
    ).rejects.toMatchObject({ code: 'UNKNOWN_JOB' });
  });
});
