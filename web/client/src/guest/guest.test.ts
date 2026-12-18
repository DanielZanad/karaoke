import { describe, expect, it } from 'vitest';
import { ApiError, type PartySong, type Playback, type QueueItem } from '../api';
import type { GuestMicStatus } from '../rtc/guest-microphone';
import {
  banner, codeFromScan, joinProblem, levelText, micFace, ownRequests, picks, placeText, positionAtSnapshot, previewFacts,
  requestsText, signalBars, turns, waitText,
} from './guest';

const song = (id: string, patch: Partial<PartySong> = {}): PartySong => ({
  id, title: id, artist: null, durationMs: 180_000, thumbnailUrl: null, playable: true, processing: false, ...patch,
});
const item = (id: string, position: number, singer: string, patch: Partial<QueueItem> = {}): QueueItem => ({
  id: `item-${id}`, position, status: 'QUEUED', requestedById: singer, singerIds: [singer], song: song(id), ...patch,
});
const playback = (patch: Partial<Playback> = {}): Playback => ({
  status: 'PLAYING', queueItemId: 'item-now', positionMs: 10_000, version: 1,
  updatedAt: '2026-12-18T20:00:00.000Z', serverTime: '2026-12-18T20:00:05.000Z', ...patch,
});
const mic = (patch: Partial<GuestMicStatus> = {}): GuestMicStatus => ({
  permission: 'granted', enabled: true, muted: false, hostMuted: false, connection: 'CONNECTED', mixerAvailable: true,
  deviceId: null, devices: [], error: null, reconnecting: false, latencyMs: 38, ...patch,
});

describe('joining', () => {
  it('takes only the code from a scanned QR code', () => {
    expect(codeFromScan('https://192.168.1.5:5443/join/K7QX42')).toBe('K7QX42');
    expect(codeFromScan('https://karaoke.example/app/join/k7qx42/?a=1')).toBe('K7QX42');
    expect(codeFromScan(' k7qx42 ')).toBe('K7QX42');
    expect(codeFromScan('https://example.com/menu')).toBeNull();
    expect(codeFromScan('K7QX4')).toBeNull();
    // Codes never hold 0, O, 1, I or L: this is another kind of QR code.
    expect(codeFromScan('K7QXO2')).toBeNull();
    expect(codeFromScan('K7QX42OO')).toBeNull();
  });
  it('introduces the party', () => {
    const party = { id: 'p', roomCode: 'K7QX42', name: 'Friday', status: 'OPEN' } as const;
    expect(previewFacts({ party, hostName: 'Alex Moreno', guestCount: 8 })).toBe('Hosted by Alex · 8 guests singing');
    expect(previewFacts({ party, hostName: 'Alex', guestCount: 0 })).toBe('Hosted by Alex · be the first to join');
  });
  it('tells a wrong code from a bad network', () => {
    expect(joinProblem(new ApiError(404, 'PARTY_NOT_FOUND', 'x'))).toMatchObject({ code: true });
    expect(joinProblem(new ApiError(409, 'PARTY_CLOSED', 'x'))).toMatchObject({ code: true });
    expect(joinProblem(new ApiError(409, 'PARTY_FULL', 'x'))).toMatchObject({ title: 'The party is full', code: false });
    expect(joinProblem(new ApiError(400, undefined, 'Name is too long'))).toMatchObject({ body: 'Name is too long' });
    for (const error of [new TypeError('fetch'), new ApiError(502, undefined, 'x')])
      expect(joinProblem(error)).toMatchObject({ title: 'The party can’t be reached', code: false });
  });
});

describe('turns', () => {
  const queue = [item('now', 0, 'bia', { status: 'PLAYING' }), item('c', 3, 'me'), item('a', 1, 'leo'), item('b', 2, 'me')];
  it('knows where the song is without the phone’s clock', () => {
    expect(positionAtSnapshot(playback())).toBe(15_000);
    expect(positionAtSnapshot(playback({ status: 'PAUSED' }))).toBe(10_000);
    expect(positionAtSnapshot(playback({ serverTime: '2026-12-18T19:59:00.000Z' }))).toBe(10_000);
  });
  it('finds my next song and how long it takes', () => {
    const result = turns({ queue, playback: playback() }, 'me', 60_000);
    expect(result).toMatchObject({ myTurn: false, mine: { place: 1, waitMs: 300_000 }, next: { id: 'item-a' } });
    expect(result.mine?.item.id).toBe('item-b');
  });
  it('knows my turn, also for a duet', () => {
    const duet = [item('now', 0, 'bia', { status: 'PLAYING', singerIds: ['bia', 'me'] })];
    expect(turns({ queue: duet, playback: playback() }, 'me', 0)).toMatchObject({ myTurn: true, mine: null, next: null });
    // The host queued it for Bia: asking for a song doesn't make it yours to sing.
    const forBia = [item('now', 0, 'me', { status: 'PLAYING', singerIds: ['bia'] })];
    expect(turns({ queue: forBia, playback: playback() }, 'me', 0).myTurn).toBe(false);
  });
  it('words places and waits', () => {
    expect([0, 1, 3].map(placeText)).toEqual(['You’re next', '2nd in line', '4th in line']);
    expect([0, 40_000, 660_000].map(waitText)).toEqual([null, '< 1 min', '≈ 11 min']);
  });
});

describe('microphone', () => {
  it('shows live only when the host’s computer is connected', () => {
    expect(micFace(mic(), true).face).toBe('live');
    // The link dropped a moment ago: the browser still calls it connected, but nobody hears the guest.
    expect(micFace(mic({ reconnecting: true }), true).face).toBe('connecting');
    expect(micFace(mic({ connection: 'CONNECTING' }), true)).toMatchObject({ face: 'connecting', label: 'Connecting' });
    expect(micFace(mic({ connection: 'CONNECTING', mixerAvailable: false }), true).label).toBe('Waiting');
    expect(micFace(mic({ enabled: false }), true).face).toBe('off');
  });
  it('says who muted it', () => {
    expect(micFace(mic({ muted: true, hostMuted: true }), true).hint).toContain('host muted');
    expect(micFace(mic({ muted: true }), true).hint).toContain('your turn!');
  });
  it('shows one problem at a time', () => {
    expect(banner(mic(), true)).toBeNull();
    expect(banner(mic({ reconnecting: true }), false)?.title).toBe('Connection lost');
    expect(banner(mic({ mixerAvailable: false, reconnecting: true }), true)).toMatchObject({ tone: 'info', retry: false });
    expect(banner(mic({ reconnecting: true, latencyMs: null }), true)).toMatchObject({ title: 'Weak connection', retry: true });
    expect(banner(mic({ latencyMs: 240 }), true)?.body).toContain('late');
    expect(banner(mic({ enabled: false, mixerAvailable: false }), true)).toBeNull();
  });
  it('reads levels and signal', () => {
    expect([20, 120, 240, 900].map(signalBars)).toEqual([4, 3, 2, 1]);
    expect(levelText(0.25)).toEqual({ text: '−12 dB · good', tone: 'good' });
    expect([0, 0.001, 0.01, 0.9].map((rms) => levelText(rms).tone)).toEqual(['idle', 'idle', 'idle', 'loud']);
    expect(levelText(1).text).toBe('0 dB · too loud');
  });
});

describe('picking songs', () => {
  const settings = { allowDuplicateRequests: false, maxQueuedPerParticipant: 3 };
  const songs = [
    song('Zombie'), song('Água Viva', { artist: 'Ana' }), song('Soon', { playable: false, processing: true }),
    song('Mine'), song('Duet'), song('Theirs'), song('Stage'),
  ];
  const queue = [
    item('Stage', 0, 'leo', { status: 'PLAYING' }), item('Theirs', 1, 'leo'), item('Mine', 2, 'me'),
    item('Duet', 3, 'host', { singerIds: ['me', 'host'] }),
  ];
  it('says what can be done with each song, my own first', () => {
    const rows = picks(songs, '', queue, 'me', settings);
    expect(rows.map(({ song: { id }, state }) => [id, state.kind])).toEqual([
      ['Mine', 'mine'], ['Duet', 'mine'], ['Água Viva', 'add'], ['Stage', 'taken'], ['Theirs', 'taken'], ['Zombie', 'add'], ['Soon', 'preparing'],
    ]);
    expect(rows[0].state).toEqual({ kind: 'mine', place: 1, itemId: 'item-Mine' });
    // The host added the duet, so only the host can remove it.
    expect(rows[1].state).toMatchObject({ itemId: null });
  });
  it('searches title and artist, accents aside', () => {
    expect(picks(songs, 'agua ana', queue, 'me', settings).map((row) => row.song.id)).toEqual(['Água Viva']);
  });
  it('offers queued songs again when the party allows it', () => {
    const rows = picks(songs, 'theirs', queue, 'me', { ...settings, allowDuplicateRequests: true });
    expect(rows[0].state.kind).toBe('add');
  });
  it('counts only the songs I asked for', () => {
    expect(ownRequests(queue, 'me')).toBe(1);
    expect([requestsText(1, 3), requestsText(2, null)]).toEqual(['Your songs 1 of 3', 'Your songs 2']);
  });
});
