import { describe, expect, it } from 'vitest';
import type { Lyrics, LyricsCandidate, ProcessingJob, QueueItem, Song } from '../api';
import {
  addedAgo, clampOffset, cueTime, headerBadges, lcdElapsed, lcdRemaining, lyricsKicker, offsetHint, offsetReadout,
  originalFormat, previewLines, queuePlace, shortError, songFailure, songKicker, songMeta, songSteps, versionTags,
} from './song';

const job = (patch: Partial<ProcessingJob> = {}): ProcessingJob => ({
  id: '7f3c0000-0000-4000-8000-00000000a91e', status: 'SUCCEEDED', progress: 100, attempt: 1, maxAttempts: 3,
  errorCode: null, errorMessage: null, ...patch,
});
const song = (patch: Partial<Song> = {}): Song => ({
  id: 's1', title: 'Satellite Hearts', artist: 'Mira Vale', album: null, source: 'youtube', sourceId: 'v',
  createdAt: '2026-12-18T12:00:00Z', durationMs: 208_000, thumbnailUrl: null, playback: 'READY',
  audioAssets: [{ role: 'ORIGINAL', mimeType: 'audio/flac', sizeBytes: 35_662_245 }],
  processingJobs: [], acquisition: null, ...patch,
});
const lyrics = (patch: Partial<Lyrics> = {}): Lyrics => ({
  status: 'SYNCED', plainLyrics: null, lines: [], providerId: '36368911', offsetMs: 0, provider: 'LRCLIB', versionId: 'v1', ...patch,
});
const now = Date.parse('2026-12-18T12:02:30Z');

describe('song header', () => {
  it('says when a song was added', () => {
    expect(addedAgo('2026-12-18T12:02:10Z', now)).toBe('added just now');
    expect(addedAgo('2026-12-18T12:00:00Z', now)).toBe('added 2 min ago');
    expect(addedAgo('2026-12-13T12:00:00Z', now, 'en-GB')).toBe('added Sun 13 Dec');
  });

  it('lists the facts that are known', () => {
    const done = job({ startedAt: '2026-12-18T12:00:00Z', finishedAt: '2026-12-18T12:00:38Z' });
    expect(songMeta(song({ album: 'Night Swim', processingJobs: [done] }), now)).toBe('Mira Vale · Night Swim · 3:28 · vocals removed in 0:38');
    expect(songMeta(song({ artist: null }), now)).toBe('3:28');
    expect(songMeta(song({ playback: 'RUNNING' }), now)).toBe('Mira Vale · from YouTube · 3:28 · added 2 min ago');
  });

  it('places the song in the party queue, the playing one first', () => {
    const item = (id: string, status: QueueItem['status'], position: number) => ({ status, position, song: { id } }) as QueueItem;
    const queue = [item('b', 'QUEUED', 9), item('old', 'PLAYED', 1), item('a', 'QUEUED', 5), item('now', 'PLAYING', 7)];
    expect(queuePlace(queue, 'b')).toBe('3 of 3 in tonight’s queue');
    expect(queuePlace(queue, 'now')).toBe('playing at the party now');
    expect(queuePlace(queue, 'old')).toBeNull();
    expect(songKicker(song(), '3 of 3 in tonight’s queue')).toBe('Ready to sing · 3 of 3 in tonight’s queue');
    expect(songKicker(song({ playback: 'FAILED' }), null)).toBe('Couldn’t prepare this song');
  });

  it('names the original file', () => {
    expect(originalFormat(song())).toBe('FLAC · 34.0 MB');
    expect(originalFormat(song({ audioAssets: [{ role: 'ORIGINAL', mimeType: 'audio/mpeg', sizeBytes: 2048 }] }))).toBe('MP3 · 2 KB');
    expect(originalFormat(song({ audioAssets: [] }))).toBeNull();
  });

  it('shows badges for each state', () => {
    const labels = (...args: Parameters<typeof headerBadges>) => headerBadges(...args).map((badge) => badge.label);
    expect(labels(song(), lyrics({ offsetMs: 4800 }), false, { status: 'ready' })).toEqual(['Vocals removed', 'FLAC · 34.0 MB', 'Lyrics synced · +4.8 s']);
    expect(labels(song({ playback: 'RUNNING' }), null, false, { status: 'processing' })).toEqual(['Separating vocals', 'Finding lyrics']);
    expect(labels(song({ playback: 'QUEUED' }), null, true, { status: 'queued', label: 'Waiting for worker' })).toEqual(['Waiting for worker', 'Lyrics unavailable']);
    expect(labels(song({ playback: 'FAILED', processingJobs: [job({ status: 'FAILED' })] }), lyrics({ status: 'NOT_FOUND' }), false, { status: 'failed' })).toEqual(['Vocals failed', 'No lyrics yet']);
  });
});

describe('times and timing', () => {
  it('prints cues and the deck display', () => {
    expect(cueTime(69_600)).toBe('01:09.6');
    expect(cueTime(-5)).toBe('00:00.0');
    expect(lcdElapsed(72.4)).toBe('01:12.40');
    expect(lcdElapsed(Number.NaN)).toBe('00:00.00');
    expect(lcdRemaining(72.4, 208)).toBe('-02:16');
    expect(lcdRemaining(0, 0)).toBe('-00:00');
  });

  it('describes the shift', () => {
    expect(offsetReadout(4800)).toBe('+4.80 s');
    expect(offsetReadout(-500)).toBe('−0.50 s');
    expect(offsetReadout(0)).toBe('0.00 s');
    expect(offsetHint(4800)).toContain('4.8 s later');
    expect(offsetHint(-1250)).toContain('1.25 s earlier');
    expect(clampOffset(500_000)).toBe(120_000);
    expect(clampOffset(-500_000.4)).toBe(-120_000);
  });

  it('labels where lyrics come from', () => {
    expect(lyricsKicker(lyrics())).toBe('Lyrics · Synced · LRCLIB #36368911');
    expect(lyricsKicker(lyrics({ provider: 'EDIT', providerId: null }))).toBe('Lyrics · Synced · Timed by hand');
    expect(lyricsKicker(lyrics({ provider: 'TRANSCRIPT', providerId: 'transcript' }))).toBe('Lyrics · Synced · Transcribed');
    expect(lyricsKicker(lyrics({ status: 'NOT_FOUND' }))).toBe('Lyrics');
  });

  it('warns about versions of another length', () => {
    const candidate = (durationSeconds: number | null) =>
      ({ synced: true, instrumental: false, firstLineMs: 4130, durationSeconds }) as LyricsCandidate;
    expect(versionTags(candidate(208), 208_000).map((tag) => tag.label)).toEqual(['Synced', 'same length', '1st line 0:04']);
    expect(versionTags(candidate(205), 208_000)[1]).toEqual({ label: '3 s shorter', tone: 'plain' });
    expect(versionTags(candidate(186), 208_000)[1]).toEqual({ label: '22 s shorter', tone: 'warn' });
    expect(versionTags(candidate(null), 208_000)).toHaveLength(2);
  });

  it('previews sung lines only', () => {
    const lines = ['', 'a', ' ', 'b', 'c'].map((text, position) => ({ position, timestampMs: position, text }));
    expect(previewLines(lines, 2).map((line) => line.text)).toEqual(['a', 'b']);
  });
});

describe('preparing and failed songs', () => {
  const states = (...args: Parameters<typeof songSteps>) => songSteps(...args).map((step) => `${step.key}:${step.state}`);

  it('follows the download', () => {
    const acquisition = job({ status: 'RUNNING', progress: 40 });
    const steps = songSteps(song({ playback: 'DOWNLOADING', acquisition, audioAssets: [] }), null, false, now);
    expect(steps.map((step) => step.state)).toEqual(['active', 'waiting', 'active', 'waiting']);
    expect(steps[0].value).toBe('40%');
    expect(states(song({ playback: 'DOWNLOADING', acquisition: job({ status: 'QUEUED' }) }), lyrics(), false, now)[0]).toBe('audio:waiting');
  });

  it('times the vocal removal', () => {
    const steps = songSteps(song({ playback: 'RUNNING', processingJobs: [job({ status: 'RUNNING', startedAt: '2026-12-18T12:01:52Z' })] }), lyrics(), false, now);
    expect(steps[0]).toMatchObject({ state: 'done', detail: 'Audio saved: FLAC, 3:28.' });
    expect(steps[1]).toMatchObject({ state: 'active', value: '0:38' });
    expect(steps[2].state).toBe('done');
  });

  it('explains failed vocals and lets them run again after the last automatic try', () => {
    const failed = song({ playback: 'FAILED', processingJobs: [job({ status: 'FAILED', attempt: 3, errorCode: 'DEMUCS_FAILED', errorMessage: 'Vocal separation failed.' })] });
    expect(songFailure(failed)).toMatchObject({ kind: 'vocals', title: 'Removing the vocals failed after 3 tries', retry: { type: 'processing' } });
    expect(songFailure(failed)?.hints.map((hint) => hint.icon)).toEqual(['retry', 'memory', 'delete']);
    expect(states(failed, lyrics({ status: 'NOT_FOUND' }), false, now)).toEqual(['audio:done', 'vocals:failed', 'lyrics:waiting']);
    expect(songSteps(failed, null, false, now)[1].detail).toBe('Vocal separation failed. · attempt 3 of 3 · job 7f3c…a91e');
  });

  it('explains a failed download', () => {
    const acquisition = job({ status: 'FAILED', errorCode: 'YOUTUBE_SIGN_IN_REQUIRED', errorMessage: 'YouTube asked this server to prove it is not a bot.' });
    const failed = song({ playback: 'FAILED', acquisition, audioAssets: [] });
    expect(songFailure(failed)).toMatchObject({ kind: 'download', title: 'Downloading from YouTube failed', body: expect.stringContaining('not a bot'), retry: { type: 'acquisition' } });
    expect(songFailure(failed)?.hints.map((hint) => hint.icon)).toContain('cookies');
    // The banner already says why.
    expect(songSteps(failed, null, true, now)[0].detail).toBe('attempt 1 of 3 · job 7f3c…a91e');
    expect(states(failed, null, true, now)).toEqual(['audio:failed', 'vocals:waiting', 'lyrics:waiting']);
  });

  it('offers no retry without a job', () => {
    expect(songFailure(song({ playback: 'NO_AUDIO' }))).toMatchObject({ kind: 'audio', retry: null });
    expect(songFailure(song())).toBeNull();
  });

  it('shortens worker logs', () => {
    expect(shortError('\n  first line\nsecond')).toBe('first line');
    expect(shortError('x'.repeat(500))).toHaveLength(240);
    expect(shortError(null)).toBeNull();
  });
});
