import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { AUDIO_JOB_QUEUE, FILE_STORAGE } from '../src/app/songs/song.ports.js';
import type {
  AudioProcessingJobV1,
  FileStorage,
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
  let storageRoot: string;
  let token: string;
  const jobs: AudioProcessingJobV1[] = [];
  const suffix = randomUUID().slice(0, 8);
  const workerToken = () => process.env.WORKER_CALLBACK_TOKEN ?? '';

  function wav(): Buffer {
    const buffer = Buffer.concat([Buffer.alloc(12), randomBytes(52)]);
    buffer.write('RIFF', 0, 'ascii');
    buffer.write('WAVE', 8, 'ascii');
    return buffer;
  }

  beforeAll(async () => {
    storageRoot = mkdtempSync(join(tmpdir(), 'karaoke-e2e-'));
    process.env.STORAGE_ROOT = storageRoot;
    process.env.RECONCILE_INTERVAL_MS = '0';
    process.env.WORKER_CALLBACK_TOKEN ||=
      'e2e-worker-token-0123456789abcdef0123';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AUDIO_JOB_QUEUE)
      .useValue({
        enqueue: async (job: AudioProcessingJobV1) => void jobs.push(job),
      })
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
      await prisma.song.deleteMany({ where: { addedByUserId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    await app.close();
    rmSync(storageRoot, { recursive: true, force: true });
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
});
