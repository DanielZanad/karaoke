import { io, type Socket } from 'socket.io-client';
import { API_URL } from '../api';

export type MicConnection = 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'FAILED';

export interface MicState {
  participantId: string;
  enabled: boolean;
  muted: boolean;
  hostMuted: boolean;
  connection: MicConnection;
}

export interface MicSnapshot {
  mixerAvailable: boolean;
  mixerParticipantId: string | null;
  mics: MicState[];
}

export interface RtcSignal {
  fromParticipantId: string;
  sessionId: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export type Ack = { ok: true } | { error: string; message?: string };

/**
 * Where Socket.IO lives for a given API base URL. A relative base (`/api`,
 * the default) goes through the same-origin proxy at `/api/socket.io`; an
 * absolute one connects to that host directly.
 */
export function socketTarget(apiUrl: string, pageOrigin: string): { url: string; path: string } {
  const absolute = /^https?:\/\//.test(apiUrl);
  const base = absolute ? new URL(apiUrl) : null;
  const origin = base ? base.origin : pageOrigin;
  const prefix = (base ? base.pathname : apiUrl).replace(/\/+$/, '');
  return { url: `${origin}/parties`, path: `${prefix}/socket.io` };
}

/** Socket.IO connection to the `/parties` namespace (not yet connected). */
export function connectParty(token: string): Socket {
  const target = socketTarget(API_URL, window.location.origin);
  return io(target.url, {
    path: target.path,
    auth: { token },
    transports: ['websocket', 'polling'],
    // Connected by the owner once its listeners are attached.
    autoConnect: false,
    reconnectionDelayMax: 5_000,
  });
}

export async function ask(socket: Socket, event: string, body?: unknown): Promise<Ack> {
  try {
    return (await socket.timeout(5_000).emitWithAck(event, body)) as Ack;
  } catch {
    return { error: 'TIMEOUT' };
  }
}

export function newSessionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID().replace(/-/g, '');
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
