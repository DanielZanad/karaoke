import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';

/**
 * Without CLIENT_ORIGIN, REST and Socket.IO accept browsers on the local
 * network and nothing else, through the same setup `main.ts` uses.
 */
describe('Local-network origins (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    // As if CLIENT_ORIGIN were not set, whatever the local `.env` says.
    app = configureApp(moduleRef.createNestApplication(), { clientOrigin: '' });
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  async function allowedOrigin(path: string, origin: string, method = 'GET') {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin,
        ...(method === 'OPTIONS'
          ? {
              'access-control-request-method': 'POST',
              'access-control-request-headers': 'authorization,content-type',
            }
          : {}),
      },
    });
    await response.arrayBuffer();
    return response.headers.get('access-control-allow-origin');
  }

  it.each([
    'https://192.168.1.20:5443',
    'https://10.0.0.7:5443',
    'https://karaoke.local:5443',
  ])('lets %s call REST and open Socket.IO', async (origin) => {
    expect(await allowedOrigin('/health', origin)).toBe(origin);
    expect(await allowedOrigin('/parties', origin, 'OPTIONS')).toBe(origin);
    expect(
      await allowedOrigin('/socket.io/?EIO=4&transport=polling', origin),
    ).toBe(origin);
  });

  it('refuses other origins on REST and Socket.IO', async () => {
    const origin = 'https://karaoke.example.com';
    expect(await allowedOrigin('/health', origin)).toBeNull();
    expect(await allowedOrigin('/parties', origin, 'OPTIONS')).toBeNull();
    expect(
      await allowedOrigin('/socket.io/?EIO=4&transport=polling', origin),
    ).toBeNull();
  });
});
