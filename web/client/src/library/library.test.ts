import { describe, expect, it } from 'vitest';
import type { ProcessingJob, QueueItem, Song } from '../api';
import {
  fileFacts,
  fileSize,
  groupCounts,
  libraryFacts,
  namesFromFile,
  preparingSong,
  prepSteps,
  queueFacts,
  songBadge,
  songClock,
  upNext,
  visibleSongs,
} from './library';

const job = (patch: Partial<ProcessingJob> = {}): ProcessingJob => ({
  id: 'job', status: 'RUNNING', progress: 20, attempt: 1, maxAttempts: 3, errorCode: null, errorMessage: null, ...patch,
});
const song = (id: string, patch: Partial<Song> = {}): Song => ({
  id, title: id, artist: null, album: null, source: 'youtube', sourceId: `video-${id}`, createdAt: '2026-12-18T10:00:00.000Z',
  durationMs: 200_000, thumbnailUrl: null, playback: 'READY', processingJobs: [], acquisition: null, audioAssets: [], ...patch,
});

describe('library list', () => {
  const songs = [
    song('Valerie', { artist: 'Mark Ronson' }),
    song('dancing queen', { artist: 'ABBA', playback: 'RUNNING' }),
    song('Toxic', { artist: 'ABBA', playback: 'FAILED' }),
    song('Demo', { playback: 'DOWNLOADING' }),
    song('Empty', { playback: 'NO_AUDIO' }),
  ];
  const titles = (list: Song[]) => list.map((item) => item.title);

  it('counts every song in exactly one status', () => {
    expect(groupCounts(songs)).toEqual({ all: 5, ready: 1, preparing: 2, failed: 2 });
  });

  it('filters and sorts without changing the list', () => {
    expect(titles(visibleSongs(songs, 'preparing', 'recent'))).toEqual(['dancing queen', 'Demo']);
    expect(titles(visibleSongs(songs, 'all', 'title', 'en'))).toEqual(['dancing queen', 'Demo', 'Empty', 'Toxic', 'Valerie']);
    expect(titles(visibleSongs(songs, 'all', 'artist', 'en'))).toEqual(['dancing queen', 'Toxic', 'Valerie', 'Demo', 'Empty']);
    expect(songs[0].title).toBe('Valerie');
  });

  it('says when a song waits for a stopped worker', () => {
    const workers = { audio: { online: false }, youtube: { online: true } };
    expect(songBadge('QUEUED')).toEqual({ status: 'queued' });
    expect(songBadge('QUEUED', workers)).toEqual({ status: 'queued', label: 'Waiting for worker' });
    expect(songBadge('DOWNLOADING', workers)).toEqual({ status: 'downloading' });
    expect(songBadge('SUCCEEDED')).toEqual({ status: 'ready' });
  });

  it('words sizes and lengths', () => {
    expect(fileSize(900)).toBe('900 B');
    expect(fileSize(38.2 * 1024 ** 2)).toBe('38.2 MB');
    expect(fileSize(3.1 * 1024 ** 3)).toBe('3.1 GB');
    expect(songClock(227_000)).toBe('3:47');
    expect(songClock(null)).toBe('–');
    expect(libraryFacts([])).toBe('Library · 0 songs');
    const sized = song('a', { audioAssets: [{ role: 'ORIGINAL', sizeBytes: 1024 ** 2 }, { role: 'VOCALS', sizeBytes: 1024 ** 2 }] });
    expect(libraryFacts([sized])).toBe('Library · 1 song · 2.0 MB');
  });
});

describe('preparing card', () => {
  it('shows what a worker is on, then the oldest waiting song', () => {
    const old = song('old', { playback: 'QUEUED', createdAt: '2026-12-18T09:00:00.000Z' });
    const newer = song('newer', { playback: 'QUEUED' });
    const running = song('running', { playback: 'RUNNING' });
    expect(preparingSong([song('ready')])).toBeNull();
    expect(preparingSong([newer, old])).toMatchObject({ song: { id: 'old' }, total: 2 });
    expect(preparingSong([newer, running, old])).toMatchObject({ song: { id: 'running' }, total: 3 });
  });

  it('walks a YouTube song through its steps', () => {
    const now = Date.parse('2026-12-18T10:00:38.000Z');
    const states = (item: Song, lyrics: Parameters<typeof prepSteps>[1]) =>
      prepSteps(item, lyrics, now).map((step) => [step.state, step.value]);
    const waiting = song('a', { playback: 'DOWNLOADING', acquisition: job({ status: 'QUEUED' }) });
    expect(states(waiting, 'searching')).toEqual([['waiting', 'waiting'], ['waiting', 'waiting'], ['active', 'searching']]);
    const downloading = song('a', { playback: 'DOWNLOADING', acquisition: job() });
    expect(states(downloading, 'NOT_FOUND')[0]).toEqual(['active', 'running']);
    const separating = song('a', { playback: 'RUNNING', processingJobs: [job({ startedAt: '2026-12-18T10:00:00.000Z' })] });
    expect(states(separating, 'SYNCED')).toEqual([['done', 'done'], ['active', '0:38'], ['done', 'synced']]);
  });

  it('names the first step of an uploaded file', () => {
    expect(prepSteps(song('a', { source: 'user-upload', playback: 'QUEUED' }), 'SYNCED', 0)[0]).toMatchObject({
      label: 'Upload audio',
      state: 'done',
    });
  });
});

describe('up next', () => {
  const item = (id: string, position: number, status: QueueItem['status'] = 'QUEUED', durationMs: number | null = 210_000): QueueItem => ({
    id, position, status, requestedById: 'guest', singerIds: [],
    song: { id, title: id, artist: null, durationMs, thumbnailUrl: null, playable: true, processing: false },
  });

  it('lists waiting songs in playing order', () => {
    const queue = [item('c', 3), item('now', 0, 'PLAYING'), item('a', 1), item('gone', 2, 'REMOVED')];
    expect(upNext(queue).map((entry) => entry.id)).toEqual(['a', 'c']);
    expect(queueFacts(upNext(queue))).toBe('2 songs · 7 min');
    expect(queueFacts([item('a', 1, 'QUEUED', null)])).toBe('1 song');
  });
});

describe('uploaded files', () => {
  it('suggests names from the file name', () => {
    expect(namesFromFile('garage-demo_take3.flac')).toEqual({ artist: '', title: 'Garage-demo take3' });
    expect(namesFromFile('garage-demo-take3.flac')).toEqual({ artist: '', title: 'Garage demo take3' });
    expect(namesFromFile('ABBA - Dancing Queen - Live.mp3')).toEqual({ artist: 'ABBA', title: 'Dancing Queen - Live' });
  });

  it('describes the file', () => {
    expect(fileFacts({ name: 'take3.flac', size: 38.2 * 1024 ** 2 })).toBe('38.2 MB · FLAC');
    expect(fileFacts({ name: 'noextension', size: 2048 })).toBe('2 KB');
  });
});
