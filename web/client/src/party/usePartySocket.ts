import { useEffect, useMemo, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { PartySnapshot } from '../api';
import { connectParty, type MicSnapshot, type MicState } from './socket';

export interface PartyConnection {
  socket: Socket | null;
  snapshot: PartySnapshot | null;
  mics: MicSnapshot;
  connected: boolean;
  /** Set when the server rejected the token or the party closed. */
  fatal: string | null;
}

const EMPTY_MICS: MicSnapshot = { mixerAvailable: false, mixerParticipantId: null, mics: [] };

/**
 * Party socket with resynchronization: the server sends full snapshots on
 * connect; on any incremental party/queue/playback event we ask for a fresh
 * snapshot (`party:sync`), which keeps the client simple and always correct.
 * Microphone state is applied incrementally.
 */
export function usePartySocket(token: string | null): PartyConnection {
  const socket = useMemo(() => (token ? connectParty(token) : null), [token]);
  const [snapshot, setSnapshot] = useState<PartySnapshot | null>(null);
  const [mics, setMics] = useState<MicSnapshot>(EMPTY_MICS);
  const [connected, setConnected] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    // A new token is a new connection: nothing from the previous one carries over.
    setSnapshot(null);
    setMics(EMPTY_MICS);
    setConnected(false);
    setFatal(null);
    if (!socket) return;
    let syncTimer: number | undefined;
    const sync = () => {
      window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(async () => {
        try {
          const next = (await socket.timeout(5_000).emitWithAck('party:sync')) as PartySnapshot | { error: string };
          if (!('error' in next)) setSnapshot(next);
        } catch {
          // The next event or reconnect resynchronizes.
        }
      }, 50);
    };
    let fatalSeen = false;
    let retryTimer: number | undefined;
    const fail = (code: string) => {
      fatalSeen = true;
      setFatal(code);
    };
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', (reason) => {
      setConnected(false);
      // Server-side disconnects are not retried by Socket.IO. Retry once the
      // dust settles: a revoked token answers with `party:error`.
      if (reason === 'io server disconnect' && !fatalSeen)
        retryTimer = window.setTimeout(() => !fatalSeen && socket.connect(), 1_500);
    });
    socket.on('party:snapshot', (next: PartySnapshot) => setSnapshot(next));
    socket.on('party:error', ({ errorCode }: { errorCode: string }) => fail(errorCode));
    socket.on('party:closed', () => fail('PARTY_CLOSED'));
    socket.onAny((event: string) => {
      if (event === 'party:snapshot' || event === 'party:error' || event.startsWith('mic:') || event.startsWith('rtc:'))
        return;
      if (event.startsWith('party:') || event.startsWith('queue:') || event.startsWith('playback:')) sync();
    });
    socket.on('mic:snapshot', (next: MicSnapshot) => setMics(next));
    socket.on('mic:mixer', (next: Omit<MicSnapshot, 'mics'>) => setMics((current) => ({ ...current, ...next })));
    socket.on('mic:state', ({ mic }: { mic: MicState }) =>
      setMics((current) => ({
        ...current,
        mics: [...current.mics.filter((item) => item.participantId !== mic.participantId), mic],
      })),
    );
    socket.on('mic:removed', ({ participantId }: { participantId: string }) =>
      setMics((current) => ({ ...current, mics: current.mics.filter((item) => item.participantId !== participantId) })),
    );
    // Phones resuming from the background: catch up on anything missed.
    const onVisible = () => document.visibilityState === 'visible' && socket.connected && sync();
    document.addEventListener('visibilitychange', onVisible);
    socket.connect();
    return () => {
      window.clearTimeout(syncTimer);
      window.clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVisible);
      socket.removeAllListeners();
      socket.offAny();
      socket.disconnect();
    };
  }, [socket]);

  return { socket, snapshot, mics, connected, fatal };
}
