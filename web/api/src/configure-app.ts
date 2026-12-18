import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { clientOriginPolicy } from './infra/config/client-origins.js';
import { MulterExceptionFilter } from './infra/http/multer-exception.filter.js';
import { ConfiguredIoAdapter } from './infra/realtime/configured-io.adapter.js';

/**
 * HTTP-level setup shared by `main.ts` and the e2e tests. `clientOrigin`
 * overrides the `CLIENT_ORIGIN` setting (tests).
 */
export function configureApp(
  app: INestApplication,
  options: { clientOrigin?: string } = {},
): INestApplication {
  // CLIENT_ORIGIN, or any local-network origin when it is not set; the same
  // policy for REST and Socket.IO.
  const origin = clientOriginPolicy(
    options.clientOrigin ?? app.get(ConfigService).get<string>('CLIENT_ORIGIN'),
  );
  // The client nginx (a Docker-network peer) sets X-Forwarded-For to the
  // real client address; the rate limit keys on it.
  (app as NestExpressApplication).set('trust proxy', 'loopback, uniquelocal');
  app.useGlobalFilters(new MulterExceptionFilter());
  app.useWebSocketAdapter(new ConfiguredIoAdapter(app, origin));
  app.enableCors({ origin });
  return app;
}
