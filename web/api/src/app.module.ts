import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import {
  HealthController,
  HealthRedis,
} from './infra/http/health.controller.js';
import { AuthModule } from './auth.module.js';
import { validateEnv } from './infra/config/env.validation.js';
import { PrismaModule } from './infra/database/prisma/prisma.module.js';
import { ApplicationErrorFilter } from './infra/http/application-error.filter.js';
import { PartiesModule } from './parties.module.js';
import { SongsModule } from './songs.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'api',
    }),
    PrismaModule,
    SongsModule,
    AuthModule,
    PartiesModule,
  ],
  controllers: [HealthController],
  providers: [
    HealthRedis,
    { provide: APP_FILTER, useClass: ApplicationErrorFilter },
  ],
})
export class AppModule {}
