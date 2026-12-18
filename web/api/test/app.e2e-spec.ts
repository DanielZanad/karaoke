import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('Health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('/health (GET) reports liveness', () =>
    request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' }));

  it('/health/ready (GET) checks PostgreSQL and Redis', () =>
    request(app.getHttpServer())
      .get('/health/ready')
      .expect(200)
      .expect({ status: 'ok', checks: { database: 'up', redis: 'up' } }));

  it('/health/workers (GET) reports both worker groups from Redis', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/health/workers')
      .expect(200);
    const shape = {
      online: expect.any(Boolean),
      consumers: expect.any(Number),
      inProgress: expect.any(Number),
    };
    expect(body).toMatchObject({
      status: 'ok',
      workers: { audio: shape, youtube: shape },
    });
  });
});
