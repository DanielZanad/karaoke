import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
  ValidationError,
} from '../shared/application.errors.js';
import type { PartyStore } from './party.ports.js';
import type {
  ParticipantContext,
  PartyRecord,
  PartySettings,
} from './party.types.js';

/** Unambiguous characters: no 0/O, 1/I/L. */
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
export const MAX_SINGERS_PER_ITEM = 4;
export const MAX_QUEUE_LIMIT = 100;

export function generateRoomCode(): string {
  let code = '';
  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1)
    code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  return code;
}

export function normalizeRoomCode(value: string): string | null {
  const code = value.trim().toUpperCase();
  if (code.length !== ROOM_CODE_LENGTH) return null;
  for (const char of code) if (!ROOM_CODE_ALPHABET.includes(char)) return null;
  return code;
}

/** Party-scoped participant credential; only its SHA-256 hash is stored. */
export function generateParticipantToken(): { token: string; hash: string } {
  const token = `pt_${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashParticipantToken(token) };
}

export function hashParticipantToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizePartyName(value: unknown): string {
  if (typeof value !== 'string') throw new ValidationError('name is required');
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 100)
    throw new ValidationError('name must be 1-100 characters');
  return name;
}

export function normalizeSettings(
  input: {
    allowDuplicateRequests?: unknown;
    maxQueuedPerParticipant?: unknown;
  },
  current: PartySettings,
): PartySettings {
  const settings = { ...current };
  if (input.allowDuplicateRequests !== undefined) {
    if (typeof input.allowDuplicateRequests !== 'boolean')
      throw new ValidationError('allowDuplicateRequests must be a boolean');
    settings.allowDuplicateRequests = input.allowDuplicateRequests;
  }
  if (input.maxQueuedPerParticipant !== undefined) {
    const limit = input.maxQueuedPerParticipant;
    if (
      limit !== null &&
      (typeof limit !== 'number' ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > MAX_QUEUE_LIMIT)
    )
      throw new ValidationError(
        `maxQueuedPerParticipant must be null or an integer between 1 and ${MAX_QUEUE_LIMIT}`,
      );
    settings.maxQueuedPerParticipant = limit;
  }
  return settings;
}

export const DEFAULT_SETTINGS: PartySettings = {
  allowDuplicateRequests: false,
  maxQueuedPerParticipant: null,
};

export function assertHost(context: ParticipantContext): void {
  if (context.participant.role !== 'HOST')
    throw new ForbiddenError(
      'Only the host can perform this action',
      'HOST_ONLY',
    );
}

export function assertPartyOpen(party: PartyRecord): void {
  if (party.status !== 'OPEN')
    throw new ConflictError('The party is closed', 'PARTY_CLOSED');
}

/**
 * Re-reads the party and participant inside a locked transaction, so checks
 * run against current state rather than the state seen by the guard.
 */
export async function reloadContext(
  store: PartyStore,
  context: ParticipantContext,
): Promise<ParticipantContext> {
  const [party, participant] = await Promise.all([
    store.findParty(context.party.id),
    store.findParticipant(context.participant.id),
  ]);
  if (!party) throw new NotFoundError('Party not found', 'PARTY_NOT_FOUND');
  if (
    !participant ||
    participant.partyId !== party.id ||
    participant.status === 'LEFT'
  )
    throw new UnauthenticatedError('Participant session is no longer valid');
  return { party, participant };
}

export function parsePositionMs(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 24 * 60 * 60 * 1000
  )
    throw new ValidationError('positionMs must be a non-negative integer');
  return value;
}
