/** Plain logic of the guest's phone: codes, turns, the microphone's state and picking songs. */
import { ApiError, type PartyPreview, type PartySettings, type PartySnapshot, type PartySong, type Playback, type QueueItem } from '../api';
import type { GuestMicStatus } from '../rtc/guest-microphone';
import { count } from '../shell/format';
import { firstName, ordinal } from '../stage/stage';
import { normalizeCode, PARTY_CODE_LENGTH } from '../ui/logic';

// --- Joining -------------------------------------------------------------------

/**
 * The party code in a scanned QR code: a join link, or the bare code. Only the
 * code is used, so a QR code can never send the phone to another site.
 */
export function codeFromScan(text: string): string | null {
  const raw = /\/join\/([A-Za-z0-9]+)\/?(?:[?#].*)?$/.exec(text.trim())?.[1] ?? text.trim();
  return raw.length === PARTY_CODE_LENGTH && normalizeCode(raw).length === PARTY_CODE_LENGTH ? normalizeCode(raw) : null;
}

/** `Hosted by Alex · 8 guests singing`. */
export function previewFacts({ hostName, guestCount }: PartyPreview): string {
  return [hostName && `Hosted by ${firstName(hostName)}`, guestCount > 0 ? `${count(guestCount, 'guest')} singing` : 'be the first to join']
    .filter(Boolean)
    .join(' · ');
}

export interface JoinProblem {
  title: string;
  body: string;
  /** The code is wrong, as opposed to a problem with the network or the party. */
  code: boolean;
}

export const NO_PARTY: JoinProblem = {
  title: 'No open party with this code',
  body: 'Check the code on the TV. Parties close when the host ends them.',
  code: true,
};

export function joinProblem(error: unknown): JoinProblem {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.errorCode === 'PARTY_CLOSED') return NO_PARTY;
    if (error.errorCode === 'PARTY_FULL') return { title: 'The party is full', body: 'Ask the host. A place opens when someone leaves.', code: false };
    if (error.status < 500) return { title: 'You couldn’t join', body: error.message, code: false };
  }
  return { title: 'The party can’t be reached', body: 'Check that your phone is on the same Wi-Fi as the party, then try again.', code: false };
}

// --- Whose turn ------------------------------------------------------------------

/** The song's position when a snapshot was taken; the phone's own clock isn't involved. */
export function positionAtSnapshot(playback: Playback): number {
  if (playback.status !== 'PLAYING') return playback.positionMs;
  return playback.positionMs + Math.max(0, Date.parse(playback.serverTime) - Date.parse(playback.updatedAt));
}

const sings = (item: QueueItem, selfId: string) => item.singerIds.includes(selfId) || (item.singerIds.length === 0 && item.requestedById === selfId);

export interface Turns {
  current: QueueItem | null;
  /** The current song is this guest's. */
  myTurn: boolean;
  /** This guest's next waiting song, its place among the waiting ones (0 is next) and what plays before it. */
  mine: { item: QueueItem; place: number; waitMs: number } | null;
  /** The next waiting song, whoever sings it. */
  next: QueueItem | null;
}

/** `positionMs` is where the current song is. */
export function turns(snapshot: Pick<PartySnapshot, 'queue' | 'playback'>, selfId: string, positionMs: number): Turns {
  const current = snapshot.queue.find((item) => item.id === snapshot.playback.queueItemId) ?? null;
  const waiting = snapshot.queue
    .filter((item) => item.status === 'QUEUED' && item.id !== current?.id)
    .sort((a, b) => a.position - b.position);
  const place = waiting.findIndex((item) => sings(item, selfId));
  const left = current ? Math.max(0, (current.song.durationMs ?? 0) - positionMs) : 0;
  return {
    current,
    myTurn: current !== null && sings(current, selfId),
    mine:
      place < 0
        ? null
        : { item: waiting[place], place, waitMs: waiting.slice(0, place).reduce((sum, item) => sum + (item.song.durationMs ?? 0), left) },
    next: waiting[0] ?? null,
  };
}

/** `4th in line`, or `You’re next`. */
export const placeText = (place: number) => (place === 0 ? 'You’re next' : `${ordinal(place + 1)} in line`);

/** `≈ 11 min`; null when there is nothing to wait for. */
export function waitText(ms: number): string | null {
  return ms <= 0 ? null : ms < 60_000 ? '< 1 min' : `≈ ${Math.round(ms / 60_000)} min`;
}

// --- The microphone ------------------------------------------------------------------

export type MicFace = 'off' | 'connecting' | 'live' | 'muted';

/** What the big button shows, with a line under it. */
export function micFace(status: GuestMicStatus, myTurn: boolean): { face: MicFace; label: string; hint: string } {
  if (!status.enabled) return { face: 'off', label: 'Mic off', hint: 'Tap the mic to turn it on' };
  if (status.hostMuted) return { face: 'muted', label: 'Muted', hint: 'The host muted your microphone' };
  if (status.muted)
    return { face: 'muted', label: 'Muted', hint: myTurn ? 'It’s your turn! Tap the mic to unmute' : 'Tap the mic to unmute when it’s your turn' };
  if (status.connection === 'CONNECTED' && !status.reconnecting) return { face: 'live', label: 'Mic on', hint: 'The speakers are playing your voice' };
  return { face: 'connecting', label: status.mixerAvailable ? 'Connecting' : 'Waiting', hint: status.reconnecting ? 'Nobody hears you right now' : 'Nobody hears you yet' };
}

/** A round trip this long is heard as an echo of yourself. */
export const SLOW_MS = 150;

export interface Banner {
  tone: 'warning' | 'info';
  title: string;
  body: string;
  retry: boolean;
}

/** The one problem worth telling the singer about, the most serious first. */
export function banner(status: GuestMicStatus, connected: boolean): Banner | null {
  if (!connected) return { tone: 'warning', title: 'Connection lost', body: 'Reconnecting to the party. Check your Wi-Fi.', retry: false };
  if (!status.enabled) return null;
  if (!status.mixerAvailable)
    return { tone: 'info', title: 'Waiting for the host', body: 'Your mic connects when the host starts the party audio.', retry: false };
  if (status.reconnecting) return { tone: 'warning', title: 'Weak connection', body: 'Reconnecting… try moving closer to the router.', retry: true };
  if ((status.latencyMs ?? 0) > SLOW_MS)
    return { tone: 'warning', title: 'Weak connection', body: 'Your voice arrives late. Try moving closer to the router.', retry: true };
  return null;
}

/** Bars lit out of four for a round trip. */
export function signalBars(latencyMs: number): number {
  return latencyMs <= 60 ? 4 : latencyMs <= SLOW_MS ? 3 : latencyMs <= 300 ? 2 : 1;
}

/** `−12 dB · good` for an RMS level. Quiet rooms read `listening`. */
export function levelText(rms: number): { text: string; tone: 'idle' | 'good' | 'loud' } {
  const db = rms > 0 ? Math.round(20 * Math.log10(rms)) : -Infinity;
  if (db < -48) return { text: 'listening', tone: 'idle' };
  const value = `${db < 0 ? `−${-db}` : db} dB`;
  if (db > -5) return { text: `${value} · too loud`, tone: 'loud' };
  return db < -36 ? { text: `${value} · quiet`, tone: 'idle' } : { text: `${value} · good`, tone: 'good' };
}

// --- Picking songs ----------------------------------------------------------------------

export type PickState =
  | { kind: 'add' }
  | { kind: 'preparing' }
  /** On stage now, or waiting for somebody else. */
  | { kind: 'taken'; text: string }
  /** Waiting for this guest. `itemId` is set when they asked for it and may remove it. */
  | { kind: 'mine'; place: number; itemId: string | null };

export interface SongPick {
  song: PartySong;
  state: PickState;
}

/** Songs this guest asked for that still wait; the party's limit counts these. */
export const ownRequests = (queue: QueueItem[], selfId: string) =>
  queue.filter((item) => item.status === 'QUEUED' && item.requestedById === selfId).length;

/** `Your songs 1 of 3`, or `Your songs 1` without a limit. */
export const requestsText = (own: number, limit: number | null) => `Your songs ${own}${limit === null ? '' : ` of ${limit}`}`;

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The songs that match, with what the guest can do with each: their own first, then ready ones by title. */
export function picks(songs: PartySong[], query: string, queue: QueueItem[], selfId: string, settings: PartySettings): SongPick[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const waiting = queue.filter((item) => item.status === 'QUEUED').sort((a, b) => a.position - b.position);
  const stateOf = (song: PartySong): PickState => {
    const place = waiting.findIndex((item) => item.song.id === song.id && sings(item, selfId));
    if (place >= 0) return { kind: 'mine', place, itemId: waiting[place].requestedById === selfId ? waiting[place].id : null };
    if (!settings.allowDuplicateRequests) {
      const item = queue.find((other) => other.song.id === song.id && (other.status === 'QUEUED' || other.status === 'PLAYING'));
      if (item) return { kind: 'taken', text: item.status === 'PLAYING' ? 'On stage' : 'In the queue' };
    }
    return song.playable ? { kind: 'add' } : { kind: 'preparing' };
  };
  const { compare } = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const rank = ({ state }: SongPick) => (state.kind === 'mine' ? state.place - 1000 : state.kind === 'preparing' ? 1 : 0);
  return songs
    .filter((song) => {
      const text = plain([song.title, song.artist].filter(Boolean).join(' '));
      return words.every((word) => text.includes(word));
    })
    .map((song) => ({ song, state: stateOf(song) }))
    .sort((a, b) => rank(a) - rank(b) || compare(a.song.title, b.song.title));
}

// --- The end ---------------------------------------------------------------------------------

/** What the goodbye screen says about the night. */
export function nightFacts(snapshot: PartySnapshot): { party: string; name: string; sung: number; guests: number } {
  return {
    party: snapshot.party.name,
    name: firstName(snapshot.self.displayName),
    sung: snapshot.songsSung[snapshot.self.id] ?? 0,
    guests: snapshot.participants.filter((person) => person.role === 'GUEST').length,
  };
}
