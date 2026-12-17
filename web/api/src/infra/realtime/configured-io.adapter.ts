import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';
import type { OriginPolicy } from '../config/client-origins.js';

/**
 * Socket.IO adapter that applies the REST origin policy (`CLIENT_ORIGIN`, or
 * any local-network origin when it is not set; see `configureApp`). Gateway
 * decorators are evaluated before `.env` is loaded, so they cannot set it.
 */
export class ConfiguredIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly origin: OriginPolicy,
  ) {
    super(app);
  }

  override createIOServer(
    port: number | undefined,
    options?: ServerOptions,
  ): Server {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.origin },
    } as ServerOptions) as Server;
  }
}
