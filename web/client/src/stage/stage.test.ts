import { describe, expect, it } from 'vitest';
import type { Participant, Playback, QueueItem, Song } from '../api';
import type { MicState } from '../party/socket';
import {
  dropIndex, firstNames, fullOrder, joinAddress, joinNames, latencyText, librarySuggestions, LOST_FOR_MS, micsOff, micView,
  moveItem, ordinal, queueMeta, queueStatus, singerKicker, singersOf, stageLines, waitingIds, withLocalChanges,
} from './stage';

const person = (id: string, displayName: string, patch: Partial<Participant> = {}): Participant => ({
  id, displayName, role: 'GUEST', status: 'ACTIVE', joinedAt: '2026-12-18T20:14:00Z', lastSeenAt: '2026-12-18T20:14:00Z', ...patch,
});
const item = (id: string, position: number, patch: Partial<QueueItem> = {}): QueueItem => ({
  id, position, status: 'QUEUED', requestedById: 'bia', singerIds: ['bia'],
  song: { id: `song-${id}`, title: id, artist: 'ABBA', durationMs: 231_000, thumbnailUrl: null, playable: true, processing: false }, ...patch,
});
const playback = (patch: Partial<Playback>): Playback => ({ status: 'PLAYING', queueItemId: 'a', positionMs: 0, updatedAt: '', version: 1, serverTime: '', ...patch });
const bia = person('bia', 'Bia Ramos');
const jonas = person('jonas', 'Jonas Weber');
const mei = person('mei', 'Mei');

describe('singers', () => {
  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
  });
  it('names the singers, or who asked for the song, without those who left', () => {
    expect(firstNames(singersOf(item('a', 0, { singerIds: ['mei', 'gone', 'bia'] }), [bia, mei]))).toBe('Mei & Bia');
    expect(singersOf(item('a', 0, { singerIds: [] }), [bia])).toEqual([bia]);
    expect(joinNames([])).toBe('Someone');
    expect(joinNames(['Bia', 'Mei', 'Jonas'])).toBe('Bia, Mei & Jonas');
  });
  it('says whether the song plays, waits or is paused', () => {
    expect(singerKicker(playback({}), 2)).toBe('Now singing · 3rd song tonight');
    expect(singerKicker(playback({ status: 'PAUSED' }), 0)).toBe('Up now · 1st song tonight');
    expect(singerKicker(playback({ status: 'PAUSED', positionMs: 4000 }), null)).toBe('Paused');
  });
});

describe('queue', () => {
  it('sums up the queue and when it ends', () => {
    const now = new Date(2026, 11, 18, 22, 0);
    expect(queueStatus([item('a', 0), item('b', 1)], 136_000, now, 'en-GB')).toBe('2 songs · 8 min · ends ≈ 22:09');
    expect(queueStatus([], 60_000, now, 'en-GB')).toBe('0 songs');
  });
  it('says why a song can’t be played yet', () => {
    expect(queueMeta(item('a', 0))).toBe('ABBA · 3:51');
    const { song } = item('a', 0);
    expect(queueMeta(item('a', 0, { song: { ...song, artist: null, durationMs: null, playable: false, processing: true } }))).toBe('preparing');
  });
  it('moves rows, and finds where a dragged one lands', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 0, 9)).toEqual(['b', 'a']);
    expect(dropIndex(1, 36, 74, 4)).toBe(1);
    expect(dropIndex(1, 38, 74, 4)).toBe(2);
    expect(dropIndex(1, -900, 74, 4)).toBe(0);
    expect(dropIndex(1, 900, 74, 4)).toBe(3);
  });
  it('shows local changes before the server has them', () => {
    const queue = [item('now', 0, { status: 'PLAYING' }), item('a', 1), item('b', 2), item('c', 3)];
    const none = () => false;
    expect(waitingIds(withLocalChanges(queue, ['c', 'gone', 'a', 'b'], none))).toEqual(['c', 'a', 'b']);
    expect(waitingIds(withLocalChanges([...queue, item('new', 4)], ['c', 'a', 'b'], none))).toEqual(['c', 'a', 'b', 'new']);
    expect(waitingIds(withLocalChanges(queue, null, (id) => id === 'b'))).toEqual(['a', 'c']);
    // The song on stage is never hidden or moved.
    expect(withLocalChanges(queue, ['c', 'a', 'b'], (id) => id === 'now')[0]).toMatchObject({ id: 'now', position: 0 });
  });
  it('sends the server every waiting song, with a hidden one after the song it followed', () => {
    expect(fullOrder(['c', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    expect(fullOrder(['c', 'b'], ['a', 'b', 'c'])).toEqual(['a', 'c', 'b']);
    expect(fullOrder(['b', 'a'], ['a', 'b'])).toEqual(['b', 'a']);
  });
  it('suggests songs of the library, ready ones first', () => {
    const song = (id: string, title: string, artist: string, state: Song['playback']) => ({ id, title, artist, playback: state }) as Song;
    const songs = [song('1', 'Água Viva', 'Ana', 'RUNNING'), song('2', 'Agua e Sal', 'Leo', 'READY'), song('3', 'Agua', 'Kim', 'FAILED')];
    expect(librarySuggestions(songs, ' agua ').map(({ id }) => id)).toEqual(['2', '1']);
    expect(librarySuggestions(songs, 'ana viva').map(({ id }) => id)).toEqual(['1']);
    expect(librarySuggestions(songs, ' ')).toEqual([]);
    expect(librarySuggestions(null, 'agua')).toEqual([]);
  });
});

describe('microphones', () => {
  const now = Date.parse('2026-12-18T21:00:00Z');
  const mic = (patch: Partial<MicState> = {}): MicState => ({ participantId: 'bia', enabled: true, muted: false, hostMuted: false, connection: 'CONNECTED', ...patch });
  const view = (state: MicState | undefined, patch: { receiving?: boolean; mixing?: boolean } = {}, guest = bia) =>
    micView(guest, state, { receiving: false, mixing: true, now, ...patch });

  it('is live only once this PC receives the sound', () => {
    expect(view(mic(), { receiving: true }).kind).toBe('live');
    expect(view(mic()).kind).toBe('connecting');
    expect(view(mic({ connection: 'FAILED' })).badge.label).toBe('Retrying');
  });
  it('trusts the phone when another tab mixes, and waits without a mixer', () => {
    expect(view(mic(), { mixing: false }).kind).toBe('live');
    expect(view(mic({ connection: 'CONNECTING' }), { mixing: false }).badge.label).toBe('Waiting');
  });
  it('says who muted it', () => {
    expect(view(mic({ muted: true }), { receiving: true })).toMatchObject({ kind: 'muted', note: 'Muted on the phone' });
    expect(view(mic({ muted: true, hostMuted: true }), { receiving: true }).note).toBe('Muted by you');
  });
  it('counts how long a phone has been gone, for a while', () => {
    const gone = (ms: number) => person('bia', 'Bia', { status: 'DISCONNECTED', lastSeenAt: new Date(now - ms).toISOString() });
    expect(view(undefined, {}, gone(12_000))).toMatchObject({ kind: 'offline', note: 'Lost 0:12 ago' });
    expect(view(undefined, {}, gone(LOST_FOR_MS)).kind).toBe('off');
    expect(view(undefined, {}, gone(-500)).note).toBe('Lost 0:00 ago');
  });
  it('sums up who has no microphone on', () => {
    expect(view(undefined).kind).toBe('off');
    expect(view(mic({ enabled: false })).kind).toBe('off');
    expect(micsOff([])).toBeNull();
    expect(micsOff([bia, jonas])).toBe('Microphone off: Bia & Jonas');
    expect(micsOff([bia, jonas, mei, bia, jonas, mei])).toBe('Microphone off: Bia, Jonas, Mei, Bia & 2 more');
    expect([latencyText(null), latencyText(37.6)]).toEqual(['– ms', '38 ms']);
  });
});

describe('stage', () => {
  it('shows where to type the code', () => {
    expect(joinAddress('https://192.168.1.5:5443/join/K7QX42')).toBe('192.168.1.5:5443/join');
    expect(joinAddress('https://karaoke.example/app/join/K7QX42')).toBe('karaoke.example/app/join');
  });
  it('picks the lines around the current one', () => {
    const lines = ['One', '', 'Three', 'Four'].map((text, position) => ({ position, timestampMs: position * 1000, text }));
    expect(stageLines(lines, -1)).toEqual({ previous: null, current: null, next: 'One', later: '♪' });
    expect(stageLines(lines, 1)).toEqual({ previous: 'One', current: '♪', next: 'Three', later: 'Four' });
    expect(stageLines(lines, 3)).toEqual({ previous: 'Three', current: 'Four', next: null, later: null });
  });
});
