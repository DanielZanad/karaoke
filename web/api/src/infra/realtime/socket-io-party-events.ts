import { Injectable, Logger } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import type {
  PartyEvent,
  PartyEventPublisher,
} from '../../app/parties/party.ports.js';
import { eventView } from '../http/party.views.js';

export const partyRoom = (partyId: string) => `party:${partyId}`;
export const participantRoom = (participantId: string) =>
  `participant:${participantId}`;

/**
 * Delivers application events to the sockets of a party. Use cases depend on
 * the `PartyEventPublisher` port only; the gateway attaches the namespace.
 */
@Injectable()
export class SocketIoPartyEvents implements PartyEventPublisher {
  private readonly logger = new Logger(SocketIoPartyEvents.name);
  private namespace: Namespace | null = null;

  attach(namespace: Namespace): void {
    this.namespace = namespace;
  }

  publish(partyId: string, event: PartyEvent): void {
    if (!this.namespace) return;
    try {
      this.namespace.to(partyRoom(partyId)).emit(event.type, eventView(event));
    } catch (error) {
      // Delivery is best-effort; clients recover through snapshots.
      this.logger.warn(`Failed to publish ${event.type}: ${String(error)}`);
    }
  }

  disconnectParticipant(_partyId: string, participantId: string): void {
    this.namespace?.in(participantRoom(participantId)).disconnectSockets(true);
  }

  disconnectParty(partyId: string): void {
    this.namespace?.in(partyRoom(partyId)).disconnectSockets(true);
  }
}
