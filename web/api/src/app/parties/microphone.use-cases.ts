import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../shared/application.errors.js';
import type { Clock } from '../shared/clock.js';
import type { ParticipantContext } from './party.types.js';

/**
 * Wireless-microphone coordination (WebRTC signaling only).
 *
 * Topology: each guest phone opens one direct WebRTC connection to the
 * host's *mixer* — the single host browser tab that plays the instrumental
 * and mixes voices with the Web Audio API. Guests send offers and ICE
 * candidates; the mixer answers. This class decides who may signal whom and
 * where each message goes; it never sees audio. Raw microphone audio flows
 * only over the peer connection.
 *
 * State is in memory and ephemeral by design: after an API restart every
 * client reconnects its socket and renegotiates. A single API instance is
 * assumed (same as presence tracking).
 */

export type MicConnection = 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'FAILED';
const CONNECTIONS: readonly MicConnection[] = [
  'IDLE',
  'CONNECTING',
  'CONNECTED',
  'FAILED',
];

export interface MicState {
  participantId: string;
  /** The guest captured the microphone and wants to be heard. */
  enabled: boolean;
  /** Muted by the guest on their phone. */
  muted: boolean;
  /** Muted by the host at the mixer. */
  hostMuted: boolean;
  connection: MicConnection;
  updatedAt: Date;
}

export interface MicSnapshot {
  mixerAvailable: boolean;
  mixerParticipantId: string | null;
  mics: MicState[];
}

export type SessionDescription = { type: 'offer' | 'answer'; sdp: string };
export interface IceCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment: string | null;
}

/** A message the transport must deliver. */
export type Delivery =
  | { to: 'socket'; socketId: string; event: string; payload: object }
  | { to: 'party'; partyId: string; event: string; payload: object };

interface Session {
  sessionId: string;
  socketId: string;
}

interface PartyMics {
  mixer: { socketId: string; participantId: string } | null;
  mics: Map<string, MicState>;
  /** Current negotiation per guest participant. */
  sessions: Map<string, Session>;
}

const MAX_SDP_LENGTH = 32_768;
const MAX_CANDIDATE_LENGTH = 2_048;
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(
  value: unknown,
  max: number,
  label: string,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max)
    throw new ValidationError(`${label} is invalid`, 'INVALID_SIGNAL');
  return value;
}

export class MicrophoneUseCases {
  private readonly parties = new Map<string, PartyMics>();

  constructor(private readonly clock: Clock) {}

  snapshot(context: ParticipantContext): MicSnapshot {
    const party = this.parties.get(context.party.id);
    return {
      mixerAvailable: !!party?.mixer,
      mixerParticipantId: party?.mixer?.participantId ?? null,
      mics: [...(party?.mics.values() ?? [])].map((mic) => ({ ...mic })),
    };
  }

  /**
   * The host's tab becomes the party's mixer. A newer tab replaces an older
   * one (for example after a reload); the old tab is told to stand down and
   * guests renegotiate with the new mixer.
   */
  claimMixer(context: ParticipantContext, socketId: string): Delivery[] {
    this.requireHost(context);
    const party = this.party(context.party.id);
    const deliveries: Delivery[] = [];
    if (party.mixer && party.mixer.socketId !== socketId)
      deliveries.push({
        to: 'socket',
        socketId: party.mixer.socketId,
        event: 'mic:mixer-replaced',
        payload: {},
      });
    party.mixer = { socketId, participantId: context.participant.id };
    // Sessions belonged to the previous mixer; guests renegotiate on `mic:mixer`.
    party.sessions.clear();
    deliveries.push(this.mixerEvent(context.party.id, party));
    return deliveries;
  }

  /** Guest phone reports its microphone state. */
  updateState(context: ParticipantContext, input: unknown): Delivery[] {
    if (context.participant.role !== 'GUEST')
      throw new ForbiddenError(
        'Only guests send microphone state',
        'NOT_A_GUEST',
      );
    if (
      !isObject(input) ||
      typeof input.enabled !== 'boolean' ||
      typeof input.muted !== 'boolean' ||
      !CONNECTIONS.includes(input.connection as MicConnection)
    )
      throw new ValidationError(
        'enabled and muted must be booleans; connection must be IDLE, CONNECTING, CONNECTED or FAILED',
        'INVALID_MIC_STATE',
      );
    const party = this.party(context.party.id);
    const previous = party.mics.get(context.participant.id);
    const state: MicState = {
      participantId: context.participant.id,
      enabled: input.enabled,
      muted: input.muted,
      hostMuted: previous?.hostMuted ?? false,
      connection: input.enabled ? (input.connection as MicConnection) : 'IDLE',
      updatedAt: this.clock.now(),
    };
    party.mics.set(context.participant.id, state);
    if (!state.enabled) party.sessions.delete(context.participant.id);
    return [this.stateEvent(context.party.id, state)];
  }

  /** Host mutes or unmutes a guest at the mixer; the guest is told why it is silent. */
  moderate(context: ParticipantContext, input: unknown): Delivery[] {
    this.requireHost(context);
    if (
      !isObject(input) ||
      typeof input.participantId !== 'string' ||
      typeof input.hostMuted !== 'boolean'
    )
      throw new ValidationError(
        'participantId and hostMuted are required',
        'INVALID_MIC_MODERATION',
      );
    const mic = this.party(context.party.id).mics.get(input.participantId);
    if (!mic)
      throw new NotFoundError(
        'That participant has no microphone',
        'MIC_NOT_FOUND',
      );
    Object.assign(mic, {
      hostMuted: input.hostMuted,
      updatedAt: this.clock.now(),
    });
    return [this.stateEvent(context.party.id, mic)];
  }

  /**
   * Relays one SDP description or ICE candidate.
   *
   * - A guest may only signal the current mixer, and only with offers or
   *   candidates. An offer starts (or replaces) the guest's session; the
   *   session remembers the guest socket so the answer reaches that tab only.
   * - The host may only signal from the mixer socket, only with answers or
   *   candidates, and only for the guest's current session.
   */
  relay(
    context: ParticipantContext,
    socketId: string,
    input: unknown,
  ): Delivery[] {
    if (!isObject(input))
      throw new ValidationError('Signal must be an object', 'INVALID_SIGNAL');
    const sessionId = input.sessionId;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId))
      throw new ValidationError('sessionId is invalid', 'INVALID_SIGNAL');
    if (typeof input.targetParticipantId !== 'string')
      throw new ValidationError(
        'targetParticipantId is required',
        'INVALID_SIGNAL',
      );
    const signal = this.parseSignal(input);
    const party = this.party(context.party.id);
    const from = context.participant.id;
    const payload = { fromParticipantId: from, sessionId, ...signal };

    if (context.participant.role === 'GUEST') {
      if (!party.mixer)
        throw new ConflictError(
          'The host mixer is not connected',
          'MIXER_UNAVAILABLE',
        );
      if (input.targetParticipantId !== party.mixer.participantId)
        throw new ForbiddenError(
          'Guests may only signal the host mixer',
          'INVALID_TARGET',
        );
      if ('description' in signal) {
        if (signal.description.type !== 'offer')
          throw new ValidationError('Guests send offers', 'INVALID_SIGNAL');
        party.sessions.set(from, { sessionId, socketId });
      } else if (party.sessions.get(from)?.sessionId !== sessionId) {
        throw new ConflictError(
          'Unknown or replaced session',
          'UNKNOWN_SESSION',
        );
      }
      return [
        {
          to: 'socket',
          socketId: party.mixer.socketId,
          event: 'rtc:signal',
          payload,
        },
      ];
    }

    if (party.mixer?.socketId !== socketId)
      throw new ForbiddenError(
        'Only the active mixer tab can answer',
        'NOT_MIXER',
      );
    if ('description' in signal && signal.description.type !== 'answer')
      throw new ValidationError('The mixer sends answers', 'INVALID_SIGNAL');
    const session = party.sessions.get(input.targetParticipantId);
    if (!session || session.sessionId !== sessionId)
      throw new ConflictError('Unknown or replaced session', 'UNKNOWN_SESSION');
    return [
      {
        to: 'socket',
        socketId: session.socketId,
        event: 'rtc:signal',
        payload,
      },
    ];
  }

  /**
   * A socket went away. Clears the mixer if it was the mixer, and the
   * participant's microphone once their last socket is gone.
   */
  release(
    context: ParticipantContext,
    socketId: string,
    lastSocket: boolean,
  ): Delivery[] {
    const party = this.parties.get(context.party.id);
    if (!party) return [];
    const deliveries: Delivery[] = [];
    if (party.mixer?.socketId === socketId) {
      party.mixer = null;
      party.sessions.clear();
      deliveries.push(this.mixerEvent(context.party.id, party));
    }
    const id = context.participant.id;
    if (party.sessions.get(id)?.socketId === socketId)
      party.sessions.delete(id);
    if (lastSocket && party.mics.delete(id))
      deliveries.push({
        to: 'party',
        partyId: context.party.id,
        event: 'mic:removed',
        payload: { participantId: id },
      });
    if (!party.mixer && party.mics.size === 0)
      this.parties.delete(context.party.id);
    return deliveries;
  }

  private parseSignal(
    input: Record<string, unknown>,
  ): { description: SessionDescription } | { candidate: IceCandidate } {
    const hasDescription = input.description !== undefined;
    const hasCandidate = input.candidate !== undefined;
    if (hasDescription === hasCandidate)
      throw new ValidationError(
        'Send exactly one of description or candidate',
        'INVALID_SIGNAL',
      );
    if (hasDescription) {
      const description = input.description;
      if (
        !isObject(description) ||
        (description.type !== 'offer' && description.type !== 'answer') ||
        typeof description.sdp !== 'string' ||
        description.sdp.length === 0 ||
        description.sdp.length > MAX_SDP_LENGTH
      )
        throw new ValidationError('description is invalid', 'INVALID_SIGNAL');
      return { description: { type: description.type, sdp: description.sdp } };
    }
    const candidate = input.candidate;
    if (
      !isObject(candidate) ||
      typeof candidate.candidate !== 'string' ||
      candidate.candidate.length > MAX_CANDIDATE_LENGTH
    )
      throw new ValidationError('candidate is invalid', 'INVALID_SIGNAL');
    const index = candidate.sdpMLineIndex;
    if (
      index !== undefined &&
      index !== null &&
      (!Number.isInteger(index) || (index as number) < 0)
    )
      throw new ValidationError('candidate is invalid', 'INVALID_SIGNAL');
    return {
      candidate: {
        candidate: candidate.candidate,
        sdpMid: optionalString(candidate.sdpMid, 64, 'sdpMid'),
        sdpMLineIndex: (index as number | null | undefined) ?? null,
        usernameFragment: optionalString(
          candidate.usernameFragment,
          256,
          'usernameFragment',
        ),
      },
    };
  }

  private requireHost(context: ParticipantContext): void {
    if (context.participant.role !== 'HOST')
      throw new ForbiddenError('Only the host can do this', 'HOST_ONLY');
  }

  private party(partyId: string): PartyMics {
    let party = this.parties.get(partyId);
    if (!party) {
      party = { mixer: null, mics: new Map(), sessions: new Map() };
      this.parties.set(partyId, party);
    }
    return party;
  }

  private mixerEvent(partyId: string, party: PartyMics): Delivery {
    return {
      to: 'party',
      partyId,
      event: 'mic:mixer',
      payload: {
        mixerAvailable: !!party.mixer,
        mixerParticipantId: party.mixer?.participantId ?? null,
      },
    };
  }

  private stateEvent(partyId: string, state: MicState): Delivery {
    return {
      to: 'party',
      partyId,
      event: 'mic:state',
      payload: { mic: { ...state } },
    };
  }
}
