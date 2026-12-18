/** Plain logic of the host's party page and the TV stage: wording, the queue's order, microphone states. */
import type { Participant, Playback, QueueItem, Song } from '../api';
import { songGroup } from '../library/library';
import type { LyricsLine } from '../lyrics';
import type { MicState } from '../party/socket';
import { clock, count, timeOfDay } from '../shell/format';
import type { BadgeStatus } from '../ui/logic';

// --- Who sings ---------------------------------------------------------------

/** `1st`, `2nd`, `3rd`, `11th`. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;
}

/** The singers of a song, or whoever asked for it. People who left are skipped. */
export function singersOf(item: QueueItem, participants: Participant[]): Participant[] {
  const ids = item.singerIds.length > 0 ? item.singerIds : [item.requestedById];
  return ids.flatMap((id) => participants.find((person) => person.id === id) ?? []);
}

/** `Bia`, `Bia & Jonas`, `Bia, Mei & Jonas`. */
export function joinNames(names: string[]): string {
  if (names.length < 2) return names[0] ?? 'Someone';
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
export const firstNames = (people: Participant[]) => joinNames(people.map((person) => firstName(person.displayName)));
export const fullNames = (people: Participant[]) => joinNames(people.map((person) => person.displayName));

/** `Now singing · 3rd song tonight`; a song that was cued but not started yet says `Up now`. */
export function singerKicker(playback: Playback, songsSung: number | null): string {
  const state = playback.status === 'PLAYING' ? 'Now singing' : playback.positionMs > 0 ? 'Paused' : 'Up now';
  return songsSung === null ? state : `${state} · ${ordinal(songsSung + 1)} song tonight`;
}

// --- The queue ---------------------------------------------------------------

/** `6 songs · 22 min · ends ≈ 22:40`. `leftMs` is what remains of the current song. */
export function queueStatus(items: QueueItem[], leftMs: number, now: Date, locale?: string): string {
  const waiting = items.reduce((sum, item) => sum + (item.song.durationMs ?? 0), 0);
  const minutes = Math.round(waiting / 60_000);
  return [
    count(items.length, 'song'),
    minutes > 0 && `${minutes} min`,
    waiting > 0 && `ends ≈ ${timeOfDay(new Date(now.getTime() + leftMs + waiting), locale)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** `Kelly Clarkson · 3:08`, or why the song can't be played yet. */
export function queueMeta({ song }: QueueItem): string {
  const state = song.playable ? null : song.processing ? 'preparing' : 'no audio';
  return [song.artist, song.durationMs ? clock(song.durationMs / 1000) : null, state].filter(Boolean).join(' · ');
}

/** The list with the item at `from` moved to `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= list.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}

/**
 * Where a dragged row lands: it trades places once it covers half of a neighbour.
 * `step` is the height of a row with its gap.
 */
export function dropIndex(from: number, offset: number, step: number, length: number): number {
  if (step <= 0) return from;
  return Math.max(0, Math.min(length - 1, from + Math.round(offset / step)));
}

const waiting = (queue: QueueItem[]) => queue.filter((item) => item.status === 'QUEUED').sort((a, b) => a.position - b.position);
export const waitingIds = (queue: QueueItem[]) => waiting(queue).map((item) => item.id);

/**
 * The queue as the host sees it before the server has caught up: without the
 * song being removed, and in the order just chosen. Songs added meanwhile go
 * last; ones that started or went are ignored.
 */
export function withLocalChanges(queue: QueueItem[], order: string[] | null, hidden: (id: string) => boolean): QueueItem[] {
  const shown = queue.filter((item) => item.status !== 'QUEUED' || !hidden(item.id));
  if (!order) return shown;
  const place = new Map(order.map((id, index) => [id, index]));
  const sorted = waiting(shown).sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || 0);
  const positions = new Map(sorted.map((item, index) => [item.id, index]));
  return shown.map((item) => ({ ...item, position: positions.get(item.id) ?? item.position }));
}

/**
 * The full order to send to the server, which wants every waiting song: one
 * that is being removed (and may come back with Undo) stays behind the song it
 * followed.
 */
export function fullOrder(shownIds: string[], serverIds: string[]): string[] {
  const order = [...shownIds];
  serverIds.forEach((id, index) => {
    if (order.includes(id)) return;
    const before = serverIds[index - 1];
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id);
  });
  return order;
}

/** Songs of the library that match what was typed, ready ones first. Failed songs can't be queued. */
export function librarySuggestions(songs: Song[] | null, query: string, limit = 5): Song[] {
  const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!songs || words.length === 0) return [];
  const matches = songs.filter((song) => {
    if (songGroup(song.playback) === 'failed') return false;
    const text = plain([song.title, song.artist].filter(Boolean).join(' '));
    return words.every((word) => text.includes(word));
  });
  const ready = (song: Song) => Number(songGroup(song.playback) === 'ready');
  return matches.sort((a, b) => ready(b) - ready(a)).slice(0, limit);
}

// --- Microphones --------------------------------------------------------------

export type MicKind = 'live' | 'muted' | 'connecting' | 'offline' | 'off';

export interface MicView {
  kind: MicKind;
  badge: { status: BadgeStatus; label?: string };
  /** What replaces the latency, when there is something better to say. */
  note: string | null;
}

/** A phone that left this long ago isn't shown as a lost microphone any more. */
export const LOST_FOR_MS = 10 * 60_000;

/**
 * The state of one guest's microphone. `receiving` is true while this PC gets
 * the guest's sound; `mixing` is false until the party audio was started here.
 */
export function micView(
  guest: Participant,
  mic: MicState | undefined,
  { receiving, mixing, now }: { receiving: boolean; mixing: boolean; now: number },
): MicView {
  if (guest.status === 'DISCONNECTED') {
    const lost = now - Date.parse(guest.lastSeenAt);
    if (lost >= LOST_FOR_MS) return { kind: 'off', badge: { status: 'closed', label: 'Away' }, note: null };
    return { kind: 'offline', badge: { status: 'offline', label: 'Offline' }, note: `Lost ${clock(Math.max(0, lost) / 1000)} ago` };
  }
  if (!mic?.enabled) return { kind: 'off', badge: { status: 'closed', label: 'Mic off' }, note: null };
  if (mic.hostMuted) return { kind: 'muted', badge: { status: 'muted' }, note: 'Muted by you' };
  if (mic.muted) return { kind: 'muted', badge: { status: 'muted' }, note: 'Muted on the phone' };
  if (receiving || (!mixing && mic.connection === 'CONNECTED')) return { kind: 'live', badge: { status: 'live' }, note: null };
  if (!mixing) return { kind: 'connecting', badge: { status: 'connecting', label: 'Waiting' }, note: 'Waiting for the party audio' };
  return mic.connection === 'FAILED'
    ? { kind: 'connecting', badge: { status: 'connecting', label: 'Retrying' }, note: 'The connection failed' }
    : { kind: 'connecting', badge: { status: 'connecting' }, note: null };
}

/** `38 ms`, or `– ms` while it isn't known. */
export const latencyText = (ms: number | null) => `${ms === null ? '–' : Math.round(ms)} ms`;

/** `3 guests without a microphone on: Ana, Leo and Kim`. Null when everyone has one. */
export function micsOff(guests: Participant[]): string | null {
  if (guests.length === 0) return null;
  const shown = guests.slice(0, 4).map((guest) => firstName(guest.displayName));
  const rest = guests.length - shown.length;
  return `Microphone off: ${joinNames(rest > 0 ? [...shown, `${rest} more`] : shown)}`;
}

// --- Join card and lyrics -------------------------------------------------------

/** `192.168.1.5:5443/join`, the address guests type before the code. */
export function joinAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/(\/join)\/[^/]*$/, '$1');
}

export interface StageLines {
  previous: string | null;
  /** Null before the first line. An instrumental gap shows ♪. */
  current: string | null;
  next: string | null;
  later: string | null;
}

const shownText = (line: LyricsLine | undefined) => (line ? line.text.trim() || '♪' : null);

/** The lines around the one being sung; `active` is -1 before the first. */
export function stageLines(lines: readonly LyricsLine[], active: number): StageLines {
  return {
    previous: active > 0 ? shownText(lines[active - 1]) : null,
    current: active >= 0 ? shownText(lines[active]) : null,
    next: shownText(lines[active + 1]),
    later: shownText(lines[active + 2]),
  };
}
