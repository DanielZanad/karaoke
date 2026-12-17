import { ProcessingJobConflictError } from './song.errors.js';
import { makeSongs } from './song.test-support.js';

/** An uploaded song whose vocal separation has finished. */
async function separated() {
  const env = makeSongs();
  const { song } = await env.upload();
  const separationId = song.jobs[0].id;
  await env.processing.handleWorkerStatus(separationId, {
    status: 'SUCCEEDED',
    attempt: 1,
    outputs: await env.writeOutputs(separationId),
  });
  return { ...env, songId: song.id, separationId };
}

const TRANSCRIPT = {
  contractVersion: 1,
  language: 'en',
  model: 'small',
  lines: [
    { startMs: 11_240, text: 'Static on the radio tonight' },
    { startMs: 5_830, text: 'I left the porch light on for you' },
  ],
};

async function writeTranscript(
  env: Awaited<ReturnType<typeof separated>>,
  jobId: string,
  body: unknown = TRANSCRIPT,
) {
  const storageKey = `processed/${env.songId}/${jobId}/attempt-1/transcript.json`;
  const bytes = Buffer.from(JSON.stringify(body));
  await env.storage.write(storageKey, bytes);
  return [
    {
      role: 'TRANSCRIPT' as const,
      storageKey,
      mimeType: 'application/json',
      sizeBytes: bytes.length,
      checksum: 'c'.repeat(64),
    },
  ];
}

describe('vocal transcription', () => {
  it('is unavailable until the vocals have been separated', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    expect((await env.songs.transcription(song.id)).status).toBe('UNAVAILABLE');
    await expect(env.songs.transcribe(song.id)).rejects.toMatchObject({
      code: 'VOCALS_NOT_READY',
    });
  });

  it('dispatches one transcribe-vocals job for the vocals and reuses it while active', async () => {
    const env = await separated();
    const state = await env.songs.transcribe(env.songId);
    expect(state).toMatchObject({ status: 'QUEUED', candidate: null });

    const job = env.audioJobs.at(-1)!;
    const vocals = (await env.songs.getSong(env.songId)).audioAssets.find(
      (asset) => asset.role === 'VOCALS',
    )!;
    expect(job).toMatchObject({
      mode: 'transcribe-vocals',
      maxAttempts: 2,
      input: { storageKey: vocals.storageKey },
      outputs: [
        {
          role: 'transcript',
          format: 'json',
          storageKey: `processed/${env.songId}/${state.jobId}/attempt-1/transcript.json`,
        },
      ],
    });

    expect((await env.songs.transcribe(env.songId)).jobId).toBe(state.jobId);
    expect(
      env.audioJobs.filter((j) => j.mode === 'transcribe-vocals'),
    ).toHaveLength(1);
    // The song's own status still follows the separation job.
    expect((await env.songs.getSong(env.songId)).jobs.map((j) => j.id)).toEqual(
      [env.separationId],
    );
  });

  it('stores the transcript, offers it as a candidate and uses it as synced lyrics', async () => {
    const env = await separated();
    const { jobId } = await env.songs.transcribe(env.songId);
    await env.processing.handleWorkerStatus(jobId!, {
      status: 'SUCCEEDED',
      attempt: 1,
      outputs: await writeTranscript(env, jobId!),
    });

    const state = await env.songs.transcription(env.songId);
    expect(state).toMatchObject({
      status: 'SUCCEEDED',
      language: 'en',
      candidate: {
        id: 'transcript',
        synced: true,
        firstLineMs: 5_830,
        preview: [
          'I left the porch light on for you',
          'Static on the radio tonight',
        ],
        selected: false,
      },
    });

    const lyrics = await env.songs.selectLyrics(env.songId, 'transcript');
    expect(lyrics).toMatchObject({
      provider: 'TRANSCRIPT',
      providerId: 'transcript',
      status: 'SYNCED',
      offsetMs: 0,
      rawSyncedLyrics:
        '[00:05.83]I left the porch light on for you\n[00:11.24]Static on the radio tonight',
    });
    expect(lyrics.lines.map((line) => line.timestampMs)).toEqual([
      5_830, 11_240,
    ]);
    expect(
      (await env.songs.transcription(env.songId)).candidate?.selected,
    ).toBe(true);
    // Not passed on to the lyrics provider.
    expect(env.lyricsProvider.getById).not.toHaveBeenCalled();
  });

  it('cannot select a transcript that does not exist yet', async () => {
    const env = await separated();
    await expect(
      env.songs.selectLyrics(env.songId, 'transcript'),
    ).rejects.toMatchObject({ code: 'LYRICS_CANDIDATE_NOT_FOUND' });
  });

  it('rejects a transcript that does not match transcript.v1', async () => {
    const env = await separated();
    const { jobId } = await env.songs.transcribe(env.songId);
    const outputs = await writeTranscript(env, jobId!, { lines: 'nope' });
    await expect(
      env.processing.handleWorkerStatus(jobId!, {
        status: 'SUCCEEDED',
        attempt: 1,
        outputs,
      }),
    ).rejects.toBeInstanceOf(ProcessingJobConflictError);
    expect(await env.repository.findTranscript(env.songId)).toBeNull();
  });

  it('rejects audio outputs on a transcription job', async () => {
    const env = await separated();
    const { jobId } = await env.songs.transcribe(env.songId);
    const [output] = await writeTranscript(env, jobId!);
    await expect(
      env.processing.handleWorkerStatus(jobId!, {
        status: 'SUCCEEDED',
        attempt: 1,
        outputs: [{ ...output, mimeType: 'audio/wav' }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_OUTPUT' });
  });

  it('retries a transient failure once, then reports the error', async () => {
    const env = await separated();
    const { jobId } = await env.songs.transcribe(env.songId);
    await env.processing.handleWorkerStatus(jobId!, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'TRANSCRIPTION_FAILED',
      errorMessage: 'whisper crashed',
    });
    expect(await env.songs.transcription(env.songId)).toMatchObject({
      status: 'QUEUED',
    });
    await env.processing.handleWorkerStatus(jobId!, {
      status: 'FAILED',
      attempt: 2,
      errorCode: 'TRANSCRIPTION_FAILED',
      errorMessage: 'whisper crashed',
    });
    expect(await env.songs.transcription(env.songId)).toMatchObject({
      status: 'FAILED',
      errorMessage: 'whisper crashed',
    });
    // A new request starts a fresh job.
    env.advance(1_000);
    const again = await env.songs.transcribe(env.songId);
    expect(again.status).toBe('QUEUED');
    expect(again.jobId).not.toBe(jobId);
  });
});
