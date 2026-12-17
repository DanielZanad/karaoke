import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from './auth.module.js';
import {
  MICROPHONE_USE_CASES,
  PARTY_EVENT_PUBLISHER,
  PARTY_REPOSITORY,
  PARTY_USE_CASES,
  PLAYBACK_USE_CASES,
  QUEUE_USE_CASES,
} from './app/parties/party.ports.js';
import { CLOCK, systemClock } from './app/shared/clock.js';
import type {
  Clock,
  PartyEventPublisher,
  PartyRepository,
} from './app/parties/party.ports.js';
import { MicrophoneUseCases } from './app/parties/microphone.use-cases.js';
import { PartyUseCases } from './app/parties/party.use-cases.js';
import { PlaybackUseCases } from './app/parties/playback.use-cases.js';
import { QueueUseCases } from './app/parties/queue.use-cases.js';
import { PrismaPartyRepository } from './infra/database/prisma/prisma-party.repository.js';
import { ParticipantAuthGuard } from './infra/http/auth.guards.js';
import { PartiesController } from './infra/http/parties.controller.js';
import { IceServersService } from './infra/realtime/ice-servers.js';
import { PartyGateway } from './infra/realtime/party.gateway.js';
import { SocketIoPartyEvents } from './infra/realtime/socket-io-party-events.js';

@Module({
  imports: [AuthModule],
  controllers: [PartiesController],
  providers: [
    { provide: PARTY_REPOSITORY, useClass: PrismaPartyRepository },
    SocketIoPartyEvents,
    { provide: PARTY_EVENT_PUBLISHER, useExisting: SocketIoPartyEvents },
    { provide: CLOCK, useValue: systemClock },
    {
      provide: PARTY_USE_CASES,
      inject: [PARTY_REPOSITORY, PARTY_EVENT_PUBLISHER, CLOCK, ConfigService],
      useFactory: (
        parties: PartyRepository,
        events: PartyEventPublisher,
        clock: Clock,
        config: ConfigService,
      ) =>
        new PartyUseCases(parties, events, clock, {
          // Optional: without it, clients build join links themselves.
          publicClientUrl: config.get<string>('PUBLIC_CLIENT_URL') || null,
          maxParticipants: Number(config.get('MAX_PARTY_PARTICIPANTS', 30)),
        }),
    },
    {
      provide: QUEUE_USE_CASES,
      inject: [PARTY_REPOSITORY, PARTY_EVENT_PUBLISHER],
      useFactory: (parties: PartyRepository, events: PartyEventPublisher) =>
        new QueueUseCases(parties, events),
    },
    {
      provide: PLAYBACK_USE_CASES,
      inject: [PARTY_REPOSITORY, PARTY_EVENT_PUBLISHER, CLOCK],
      useFactory: (
        parties: PartyRepository,
        events: PartyEventPublisher,
        clock: Clock,
      ) => new PlaybackUseCases(parties, events, clock),
    },
    {
      provide: MICROPHONE_USE_CASES,
      inject: [CLOCK],
      useFactory: (clock: Clock) => new MicrophoneUseCases(clock),
    },
    IceServersService,
    ParticipantAuthGuard,
    PartyGateway,
  ],
  exports: [PARTY_USE_CASES],
})
export class PartiesModule {}
