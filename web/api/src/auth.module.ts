import { randomBytes } from 'node:crypto';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  ACCESS_TOKEN_SIGNER,
  AUTH_USE_CASES,
  AUTH_SIGNING_KEY,
  PASSWORD_HASHER,
  USER_REPOSITORY,
} from './app/auth/auth.ports.js';
import type {
  AccessTokenSigner,
  PasswordHasher,
  UserRepository,
} from './app/auth/auth.ports.js';
import { AuthUseCases } from './app/auth/auth.use-cases.js';
import { HmacAccessTokenSigner } from './infra/auth/hmac-access-token.signer.js';
import { ScryptPasswordHasher } from './infra/auth/scrypt-password-hasher.js';
import { PrismaUserRepository } from './infra/database/prisma/prisma-user.repository.js';
import { AuthController } from './infra/http/auth.controller.js';
import { UserAuthGuard } from './infra/http/auth.guards.js';

/**
 * The signing key as hex. A primitive on purpose: DI providers may be wrapped
 * by instrumentation proxies, and Node's crypto rejects a proxied Buffer.
 */
function tokenKeyHex(config: ConfigService): string {
  const secret = config.get<string>('AUTH_TOKEN_SECRET', '');
  if (secret) return Buffer.from(secret, 'utf8').toString('hex');
  if (config.get('NODE_ENV') === 'production')
    throw new Error('AUTH_TOKEN_SECRET must be set in production');
  new Logger('AuthModule').warn(
    'AUTH_TOKEN_SECRET is not set; using an ephemeral key (tokens reset on restart)',
  );
  return randomBytes(32).toString('hex');
}

@Module({
  imports: [
    // Sign-in and sign-up attempts per client IP per minute (brute force).
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            ttl: 60_000,
            limit: Number(config.get('AUTH_RATE_LIMIT_PER_MINUTE') || 10),
          },
        ],
        errorMessage: 'Too many attempts; wait a minute and try again',
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    { provide: USER_REPOSITORY, useClass: PrismaUserRepository },
    { provide: PASSWORD_HASHER, useFactory: () => new ScryptPasswordHasher() },
    {
      provide: AUTH_SIGNING_KEY,
      inject: [ConfigService],
      useFactory: tokenKeyHex,
    },
    {
      provide: ACCESS_TOKEN_SIGNER,
      inject: [AUTH_SIGNING_KEY, ConfigService],
      useFactory: (keyHex: string, config: ConfigService) =>
        new HmacAccessTokenSigner(
          Buffer.from(keyHex, 'hex'),
          Number(config.get('AUTH_TOKEN_TTL_SECONDS', 43_200)),
        ),
    },
    {
      provide: AUTH_USE_CASES,
      inject: [
        USER_REPOSITORY,
        PASSWORD_HASHER,
        ACCESS_TOKEN_SIGNER,
        ConfigService,
      ],
      useFactory: (
        users: UserRepository,
        hasher: PasswordHasher,
        tokens: AccessTokenSigner,
        config: ConfigService,
      ) =>
        new AuthUseCases(users, hasher, tokens, {
          allowRegistration: config.get('ALLOW_REGISTRATION') === 'true',
        }),
    },
    UserAuthGuard,
  ],
  exports: [AUTH_USE_CASES, AUTH_SIGNING_KEY, UserAuthGuard],
})
export class AuthModule {}
