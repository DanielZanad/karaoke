import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { PARTY_USE_CASES } from '../../app/parties/party.ports.js';
import type { PartyUseCases } from '../../app/parties/party.use-cases.js';
import type { ParticipantContext } from '../../app/parties/party.types.js';
import { MICROPHONE_USE_CASES } from '../../app/parties/party.ports.js';
import type {
  Delivery,
  MicrophoneUseCases,
} from '../../app/parties/microphone.use-cases.js';
import { ApplicationError } from '../../app/shared/application.errors.js';
import { bearerToken } from '../http/auth.guards.js';
import { snapshotView } from '../http/party.views.js';
import {
  participantRoom,
  partyRoom,
  SocketIoPartyEvents,
} from './socket-io-party-events.js';

interface PartySocketData {
  context?: ParticipantContext;
  /** Signaling rate limit: messages in the current window. */
  budget?: { windowStart: number; count: number };
}

type PartySocket = Socket & { data: PartySocketData };

/** Per-socket cap on signaling messages (ICE trickle sends bursts). */
const SIGNAL_WINDOW_MS = 10_000;
// Sized for the mixer socket: when it (re)claims, every guest renegotiates at
// once and it answers each with one SDP plus ~10-20 ICE candidates.
const SIGNAL_LIMIT = 1_000;

/**
 * Real-time delivery for parties. Clients authenticate with their participant
 * token (`auth: { token }` or an `Authorization: Bearer` header), receive a
 * `party:snapshot` on connect, then incremental events. All state changes go
 * through REST and the same use cases; this gateway only manages presence,
 * resynchronization and WebRTC signaling relay (`rtc:signal`, `mic:*`) for
 * wireless microphones — never audio. Presence counting is in-memory (single
 * API instance). CORS comes from `CLIENT_ORIGIN` via `ConfiguredIoAdapter`.
 */
@WebSocketGateway({ namespace: '/parties' })
export class PartyGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(PartyGateway.name);
  private readonly connections = new Map<string, number>();
  private namespace: Namespace | null = null;

  constructor(
    @Inject(PARTY_USE_CASES) private readonly parties: PartyUseCases,
    @Inject(MICROPHONE_USE_CASES) private readonly mics: MicrophoneUseCases,
    private readonly events: SocketIoPartyEvents,
  ) {}

  afterInit(namespace: Namespace): void {
    this.namespace = namespace;
    this.events.attach(namespace);
  }

  async handleConnection(socket: PartySocket): Promise<void> {
    const auth = socket.handshake.auth as { token?: unknown } | undefined;
    const token =
      typeof auth?.token === 'string'
        ? auth.token
        : bearerToken(socket.handshake.headers.authorization);
    let context: ParticipantContext;
    try {
      context = await this.parties.authenticateParticipant(token);
    } catch (error) {
      this.reject(socket, error);
      return;
    }
    if (context.party.status !== 'OPEN') {
      this.reject(socket, new Error('The party is closed'));
      return;
    }
    socket.data.context = context;
    const id = context.participant.id;
    const count = (this.connections.get(id) ?? 0) + 1;
    this.connections.set(id, count);
    await socket.join([partyRoom(context.party.id), participantRoom(id)]);
    try {
      if (count === 1) await this.parties.markConnected(context);
      socket.emit('party:snapshot', await this.snapshot(context));
      socket.emit('mic:snapshot', this.mics.snapshot(context));
    } catch (error) {
      this.logger.warn(`Socket setup failed: ${String(error)}`);
      socket.disconnect(true);
    }
  }

  async handleDisconnect(socket: PartySocket): Promise<void> {
    const context = socket.data.context;
    if (!context) return;
    const id = context.participant.id;
    const count = (this.connections.get(id) ?? 1) - 1;
    this.deliver(this.mics.release(context, socket.id, count <= 0));
    if (count > 0) {
      this.connections.set(id, count);
      return;
    }
    this.connections.delete(id);
    try {
      await this.parties.markDisconnected(context);
    } catch (error) {
      this.logger.warn(`Failed to record disconnect: ${String(error)}`);
    }
  }

  /** Clients request a fresh snapshot after missed events or a tab resume. */
  @SubscribeMessage('party:sync')
  async sync(@ConnectedSocket() socket: PartySocket) {
    const context = socket.data.context;
    if (!context) return { error: 'UNAUTHENTICATED' };
    try {
      return await this.snapshot(context);
    } catch (error) {
      return {
        error: error instanceof ApplicationError ? error.code : 'ERROR',
      };
    }
  }

  /** Host tab announces itself as the party's audio mixer. */
  @SubscribeMessage('mic:claim-mixer')
  claimMixer(@ConnectedSocket() socket: PartySocket) {
    return this.handle(socket, (context) =>
      this.mics.claimMixer(context, socket.id),
    );
  }

  /** Guest reports `{ enabled, muted, connection }`. */
  @SubscribeMessage('mic:state')
  micState(
    @ConnectedSocket() socket: PartySocket,
    @MessageBody() body: unknown,
  ) {
    return this.handle(socket, (context) =>
      this.mics.updateState(context, body),
    );
  }

  /** Host mutes/unmutes a guest at the mixer: `{ participantId, hostMuted }`. */
  @SubscribeMessage('mic:moderate')
  moderate(
    @ConnectedSocket() socket: PartySocket,
    @MessageBody() body: unknown,
  ) {
    return this.handle(socket, (context) => this.mics.moderate(context, body));
  }

  /** SDP offer/answer or ICE candidate for a guest <-> mixer connection. */
  @SubscribeMessage('rtc:signal')
  signal(@ConnectedSocket() socket: PartySocket, @MessageBody() body: unknown) {
    return this.handle(socket, (context) =>
      this.mics.relay(context, socket.id, body),
    );
  }

  @SubscribeMessage('mic:sync')
  micSync(@ConnectedSocket() socket: PartySocket) {
    const context = socket.data.context;
    if (!context) return { error: 'UNAUTHENTICATED' };
    return this.mics.snapshot(context);
  }

  /** Runs a microphone use case and acknowledges `{ ok }` or `{ error }`. */
  private handle(
    socket: PartySocket,
    action: (context: ParticipantContext) => Delivery[],
  ) {
    const context = socket.data.context;
    if (!context) return { error: 'UNAUTHENTICATED' };
    if (!this.withinBudget(socket)) return { error: 'RATE_LIMITED' };
    try {
      this.deliver(action(context));
      return { ok: true };
    } catch (error) {
      if (error instanceof ApplicationError)
        return { error: error.code, message: error.message };
      this.logger.warn(`Microphone signaling failed: ${String(error)}`);
      return { error: 'ERROR' };
    }
  }

  private withinBudget(socket: PartySocket): boolean {
    const now = Date.now();
    const budget = socket.data.budget;
    if (!budget || now - budget.windowStart >= SIGNAL_WINDOW_MS) {
      socket.data.budget = { windowStart: now, count: 1 };
      return true;
    }
    budget.count += 1;
    return budget.count <= SIGNAL_LIMIT;
  }

  private deliver(deliveries: Delivery[]): void {
    if (!this.namespace) return;
    for (const delivery of deliveries) {
      const target =
        delivery.to === 'socket'
          ? this.namespace.to(delivery.socketId)
          : this.namespace.to(partyRoom(delivery.partyId));
      target.emit(delivery.event, delivery.payload);
    }
  }

  private async snapshot(context: ParticipantContext) {
    return snapshotView(
      await this.parties.getSnapshot(context),
      this.parties.joinUrl(context.party.roomCode),
    );
  }

  private reject(socket: PartySocket, error: unknown): void {
    const code =
      error instanceof ApplicationError ? error.code : 'PARTY_CLOSED';
    socket.emit('party:error', { errorCode: code });
    socket.disconnect(true);
  }
}
