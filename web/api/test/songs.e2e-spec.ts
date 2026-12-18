import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  AUDIO_JOB_QUEUE,
  FILE_STORAGE,
  LYRICS_PROVIDER,
} from '../src/app/songs/song.ports.js';
import type {
  AudioProcessingJobV1,
  FileStorage,
  LyricsProvider,
  ProviderLyrics,
} from '../src/app/songs/song.ports.js';
import { PrismaService } from '../src/infra/database/prisma/prisma.service.js';

/**
 * Upload -> worker callbacks -> signed, ranged asset streaming against the
 * real database and Prisma repository. Storage goes to a temporary directory
 * and jobs to an in-memory queue, so no real worker picks them up.
 */
describe('Songs and processing (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: FileStorage;
  let token: string;
  const jobs: AudioProcessingJobV1[] = [];
  const suffix = randomUUID().slice(0, 8);
  const workerToken = () => process.env.WORKER_CALLBACK_TOKEN ?? '';

  /** LRCLIB stand-in: entry ids '7' and '9'. */
  const providerEntry = (id: string, synced: string): ProviderLyrics => ({
    id,
    trackName: 'Song',
    artistName: 'Artist',
    albumName: null,
    durationSeconds: 120,
    language: 'en',
    syncedLyrics: synced,
    plainLyrics: synced.replace(/\[[^\]]*\]/g, ''),
    instrumental: false,
    providerResponse: { id: Number(id), source: 'fake' },
  });
  const lyricsProvider: LyricsProvider = {
    find: async () => providerEntry('7', '[00:01.00]One\n[00:02.00]Two'),
    search: async () => [],
    getById: async (id) =>
      id === '9' ? providerEntry('9', '[00:03.00]Other') : null,
  };

  function wav(): Buffer {
    const buffer = Buffer.concat([Buffer.alloc(12), randomBytes(52)]);
    buffer.write('RIFF', 0, 'ascii');
    buffer.write('WAVE', 8, 'ascii');
    return buffer;
  }

  beforeAll(async () => {
    process.env.WORKER_CALLBACK_TOKEN ||=
      'e2e-worker-token-0123456789abcdef0123';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AUDIO_JOB_QUEUE)
      .useValue({
        enqueue: async (job: AudioProcessingJobV1) => void jobs.push(job),
      })
      .overrideProvider(LYRICS_PROVIDER)
      .useValue(lyricsProvider)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    storage = app.get(FILE_STORAGE);
    const session = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        email: `songs-${suffix}@e2e.test`,
        displayName: 'E2E',
        password: 'e2e-password-123',
      })
      .expect(201);
    token = session.body.accessToken;
  });

  afterAll(async () => {
    const user = await prisma.user.findUnique({
      where: { email: `songs-${suffix}@e2e.test` },
    });
    if (user) {
      await prisma.party.deleteMany({ where: { hostUserId: user.id } });
      await prisma.song.deleteMany({ where: { addedByUserId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    await app.close();
  });

  it('requires a signed-in host to upload', () =>
    request(app.getHttpServer()).post('/songs/uploads').expect(401));

  it('processes an upload end to end and streams the instrumental by range', async () => {
    const server = app.getHttpServer();
    const audio = wav();
    const upload = await request(server)
      .post('/songs/uploads')
      .set('authorization', `Bearer ${token}`)
      .field('title', `E2E ${suffix}`)
      .field('permissionConfirmed', 'true')
      .attach('audio', audio, { filename: 'a.wav', contentType: 'audio/wav' })
      .expect(202);
    expect(upload.body.duplicate).toBe(false);
    const song = upload.body.song;
    const job = jobs.find((candidate) => candidate.songId === song.id)!;
    expect(job.input.sha256).toBe(
      createHash('sha256').update(audio).digest('hex'),
    );

    // The same audio again is a duplicate and is not queued twice.
    const duplicate = await request(server)
      .post('/songs/uploads')
      .set('authorization', `Bearer ${token}`)
      .field('title', 'Again')
      .field('permissionConfirmed', 'true')
      .attach('audio', audio, { filename: 'b.wav', contentType: 'audio/wav' })
      .expect(202);
    expect(duplicate.body).toMatchObject({
      duplicate: true,
      song: { id: song.id },
    });
    expect(
      jobs.filter((candidate) => candidate.songId === song.id),
    ).toHaveLength(1);

    const callback = (body: object) =>
      request(server)
        .post(`/processing/jobs/${job.jobId}/status`)
        .set('authorization', `Bearer ${workerToken()}`)
        .send({ contractVersion: 1, ...body });

    await request(server)
      .post(`/processing/jobs/${job.jobId}/status`)
      .set('authorization', 'Bearer wrong')
      .send({ contractVersion: 1, attempt: 1, status: 'RUNNING', progress: 1 })
      .expect(401);
    const running = await callback({
      attempt: 1,
      status: 'RUNNING',
      progress: 30,
    });
    expect(running.body).toMatchObject({
      job: { status: 'RUNNING', progress: 30 },
    });
    const stale = await callback({
      attempt: 2,
      status: 'RUNNING',
      progress: 30,
    }).expect(409);
    expect(stale.body.errorCode).toBe('STALE_ATTEMPT');

    const outputs = [];
    for (const request of job.outputs) {
      const contents = Buffer.concat([Buffer.from('RIFF'), randomBytes(60)]);
      await storage.write(request.storageKey, contents);
      outputs.push({
        role: request.role.toUpperCase(),
        storageKey: request.storageKey,
        mimeType: 'audio/wav',
        sizeBytes: contents.length,
        checksum: createHash('sha256').update(contents).digest('hex'),
      });
    }
    await callback({
      attempt: 1,
      status: 'SUCCEEDED',
      progress: 100,
      outputs,
    }).expect(200);
    // Redelivery of the same terminal status is idempotent; a conflicting one is TERMINAL_STATE.
    await callback({
      attempt: 1,
      status: 'SUCCEEDED',
      progress: 100,
      outputs,
    }).expect(200);
    const terminal = await callback({
      attempt: 1,
      status: 'FAILED',
      progress: 100,
      errorCode: 'DEMUCS_FAILED',
      errorMessage: 'late',
    }).expect(409);
    expect(terminal.body.errorCode).toBe('TERMINAL_STATE');

    const unknown = await request(server)
      .post(`/processing/jobs/${randomUUID()}/status`)
      .set('authorization', `Bearer ${workerToken()}`)
      .send({ contractVersion: 1, attempt: 1, status: 'RUNNING', progress: 1 })
      .expect(404);
    expect(unknown.body.errorCode).toBe('UNKNOWN_JOB');

    const ready = await request(server)
      .get(`/songs/${song.id}`)
      .set('authorization', `Bearer ${token}`)
      .expect(200);
    expect(ready.body.playback).toBe('READY');

    const { url } = (
      await request(server)
        .get(`/songs/${song.id}/assets/instrumental/url`)
        .set('authorization', `Bearer ${token}`)
        .expect(200)
    ).body as { url: string };
    const ranged = await request(server)
      .get(url)
      .set('range', 'bytes=0-3')
      .expect(206);
    expect(ranged.headers['content-range']).toBe('bytes 0-3/64');
    expect(Buffer.from(ranged.body as Buffer).toString('ascii')).toBe('RIFF');
    await request(server)
      .get(`/songs/${song.id}/assets/instrumental`)
      .expect(403);
    await request(server)
      .get(url.replace(/signature=[^&]+/, 'signature=forged'))
      .expect(403);
  });

  it('limits party tokens to queued songs and deletes a song once no party needs it', async () => {
    const server = app.getHttpServer();
    const auth = { authorization: `Bearer ${token}` };
    const upload = await request(server)
      .post('/songs/uploads')
      .set(auth)
      .field('title', `Delete me ${suffix}`)
      .field('permissionConfirmed', 'true')
      .attach('audio', wav(), { filename: 'd.wav', contentType: 'audio/wav' })
      .expect(202);
    const song = upload.body.song as { id: string };
    const jobId = jobs.find((job) => job.songId === song.id)!.jobId;
    const originalKey = (
      await prisma.audioAsset.findFirstOrThrow({ where: { songId: song.id } })
    ).storageKey;
    // A worker output for the song that no asset records yet.
    const strayKey = `processed/${song.id}/${jobId}/attempt-1/vocals.wav`;
    await storage.write(strayKey, Buffer.from('RIFF'));

    const party = await request(server)
      .post('/parties')
      .set(auth)
      .send({ name: `Delete ${suffix}` })
      .expect(201);
    const partyId = party.body.party.id as string;
    const hostToken = party.body.participantToken as string;
    const guest = await request(server)
      .post(`/parties/by-code/${party.body.party.roomCode}/join`)
      .send({ displayName: 'Guest' })
      .expect(201);
    const guestAuth = {
      authorization: `Bearer ${guest.body.participantToken}`,
    };

    // Not queued in the guest's party: looks missing.
    const hidden = await request(server)
      .get(`/songs/${song.id}`)
      .set(guestAuth)
      .expect(404);
    expect(hidden.body.errorCode).toBe('SONG_NOT_FOUND');
    await request(server)
      .post(`/parties/${partyId}/queue`)
      .set('authorization', `Bearer ${hostToken}`)
      .send({ songId: song.id })
      .expect(201);
    await request(server).get(`/songs/${song.id}`).set(guestAuth).expect(200);
    // Job details are for hosts only.
    await request(server)
      .get(`/processing/jobs/${jobId}`)
      .set(guestAuth)
      .expect(401);

    const inUse = await request(server)
      .delete(`/songs/${song.id}`)
      .set(auth)
      .expect(409);
    expect(inUse.body.errorCode).toBe('SONG_IN_USE');
    await request(server)
      .delete(`/songs/${song.id}`)
      .set(guestAuth)
      .expect(401);

    await request(server)
      .post(`/parties/${partyId}/close`)
      .set('authorization', `Bearer ${hostToken}`)
      .expect(200);
    const listed = async () =>
      (
        (await request(server).get('/songs').set(auth).expect(200)).body
          .songs as { id: string }[]
      ).map((item) => item.id);
    expect(await listed()).toContain(song.id);
    await request(server).get('/songs').set(guestAuth).expect(401);
    await request(server).delete(`/songs/${song.id}`).set(auth).expect(204);
    expect(await listed()).not.toContain(song.id);
    await request(server).get(`/songs/${song.id}`).set(auth).expect(404);
    expect(await storage.exists(originalKey)).toBe(false);
    expect(await storage.exists(strayKey)).toBe(false);
    expect(await prisma.queueItem.count({ where: { songId: song.id } })).toBe(
      0,
    );
  });

  it('keeps lyrics versions: edit, list, restore, never losing the original', async () => {
    const server = app.getHttpServer();
    const auth = { authorization: `Bearer ${token}` };
    const upload = await request(server)
      .post('/songs/uploads')
      .set(auth)
      .field('title', `Lyrics ${suffix}`)
      .field('permissionConfirmed', 'true')
      .attach('audio', wav(), { filename: 'l.wav', contentType: 'audio/wav' })
      .expect(202);
    const songId: string = upload.body.song.id;
    const base = `/songs/${songId}/lyrics`;

    const original = await request(server).get(base).set(auth).expect(200);
    expect(original.body).toMatchObject({ providerId: '7', status: 'SYNCED' });
    const originalVersion: string = original.body.versionId;
    await request(server)
      .put(`${base}/offset`)
      .set(auth)
      .send({ offsetMs: 400 })
      .expect(200);

    await request(server)
      .post(`${base}/versions`)
      .set(auth)
      .send({ lines: [{ timestampMs: -5, text: 'x' }] })
      .expect(400);
    await request(server)
      .post(`${base}/versions`)
      .send({ lines: [{ timestampMs: 5, text: 'x' }] })
      .expect(401);
    const edited = await request(server)
      .post(`${base}/versions`)
      .set(auth)
      .send({
        lines: [
          { timestampMs: 1_450, text: 'One' },
          { timestampMs: 2_380, text: 'Two' },
        ],
        basedOnVersionId: originalVersion,
        note: 'Timed by hand',
      })
      .expect(201);
    expect(edited.body).toMatchObject({ provider: 'EDIT', offsetMs: 0 });
    expect(edited.body.versionId).not.toBe(originalVersion);
    expect((await request(server).get(base).set(auth)).body.lines).toEqual([
      { position: 0, timestampMs: 1_450, text: 'One' },
      { position: 1, timestampMs: 2_380, text: 'Two' },
    ]);

    // Another provider pick is a third version; the same pick reuses it.
    await request(server)
      .post(`${base}/select`)
      .set(auth)
      .send({ candidateId: '9' })
      .expect(200);
    await request(server)
      .post(`${base}/select`)
      .set(auth)
      .send({ candidateId: '9' })
      .expect(200);

    const list = await request(server)
      .get(`${base}/versions`)
      .set(auth)
      .expect(200);
    expect(
      list.body.versions.map((v: { number: number; provider: string }) => [
        v.number,
        v.provider,
      ]),
    ).toEqual([
      [3, 'LRCLIB'],
      [2, 'EDIT'],
      [1, 'LRCLIB'],
    ]);
    expect(list.body.versions[1]).toMatchObject({
      note: 'Timed by hand',
      createdBy: 'E2E',
      basedOnVersionId: originalVersion,
      lineCount: 2,
    });
    expect(list.body.versions[2]).toMatchObject({ offsetMs: 400 });
    expect(list.body.activeVersionId).toBe(list.body.versions[0].id);

    const detail = await request(server)
      .get(`${base}/versions/${originalVersion}`)
      .set(auth)
      .expect(200);
    expect(detail.body.lines).toEqual([
      { timestampMs: 1_000, text: 'One' },
      { timestampMs: 2_000, text: 'Two' },
    ]);

    const restored = await request(server)
      .post(`${base}/versions/${originalVersion}/restore`)
      .set(auth)
      .expect(200);
    expect(restored.body).toMatchObject({
      versionId: originalVersion,
      providerId: '7',
      offsetMs: 400,
      rawSyncedLyrics: '[00:01.00]One\n[00:02.00]Two',
    });
    const stored = await prisma.lyricsVersion.findUniqueOrThrow({
      where: { id: originalVersion },
    });
    expect(stored.providerResponse).toEqual({ id: 7, source: 'fake' });
    await request(server)
      .post(`${base}/versions/${randomUUID()}/restore`)
      .set(auth)
      .expect(404);

    // Deleting the song removes its versions too.
    await request(server).delete(`/songs/${songId}`).set(auth).expect(204);
    expect(await prisma.lyricsVersion.count({ where: { songId } })).toBe(0);
  });
});
