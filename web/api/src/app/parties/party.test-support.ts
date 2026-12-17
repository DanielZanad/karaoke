import { vi } from 'vitest';
import { InMemoryPartyRepository } from './in-memory-party.repository.js';
import type { PartyEventPublisher } from './party.ports.js';
import { PartyUseCases } from './party.use-cases.js';
import { PlaybackUseCases } from './playback.use-cases.js';
import { QueueUseCases } from './queue.use-cases.js';

/** Wires the party use cases to in-memory ports for unit tests. */
export const host = {
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'Host',
};

export function makeParties(
  options: { maxParticipants?: number; publicClientUrl?: string | null } = {},
) {
  let now = new Date('2026-12-17T20:00:00.000Z');
  const clock = { now: () => now };
  const repository = new InMemoryPartyRepository(clock.now);
  const events = {
    publish: vi.fn(),
    disconnectParticipant: vi.fn(),
    disconnectParty: vi.fn(),
  } satisfies PartyEventPublisher;
  const parties = new PartyUseCases(repository, events, clock, {
    publicClientUrl:
      options.publicClientUrl === undefined
        ? 'https://karaoke.test/'
        : options.publicClientUrl,
    maxParticipants: options.maxParticipants ?? 10,
  });
  return {
    repository,
    events,
    parties,
    queue: new QueueUseCases(repository, events),
    playback: new PlaybackUseCases(repository, events, clock),
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    async party(settings: Record<string, unknown> = {}) {
      const session = await parties.createParty(host, {
        name: 'Friday',
        ...settings,
      });
      const hostContext = await parties.authenticateParticipant(
        session.participantToken,
      );
      return { session, hostContext };
    },
    async guest(roomCode: string, displayName = 'Guest') {
      const session = await parties.joinParty(roomCode, { displayName });
      return {
        session,
        context: await parties.authenticateParticipant(
          session.participantToken,
        ),
      };
    },
  };
}
