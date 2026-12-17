import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { UnauthenticatedError } from '../../app/shared/application.errors.js';
import { bearerToken } from './auth.guards.js';

/** Authenticates internal worker callbacks with `WORKER_CALLBACK_TOKEN`. */
@Injectable()
export class WorkerAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const expected = Buffer.from(
      this.config.get<string>('WORKER_CALLBACK_TOKEN', ''),
    );
    const supplied = Buffer.from(
      bearerToken(request.headers.authorization) ?? '',
    );
    if (
      expected.length === 0 ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new UnauthenticatedError(
        'Worker callback is not authorized',
        'WORKER_UNAUTHORIZED',
      );
    return true;
  }
}
