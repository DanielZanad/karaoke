import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Song, type SongSearchCandidate } from '../api';
import { filterResults, resultState, SearchCache, searchErrorText } from './search';

const result = (providerId: string, patch: Partial<SongSearchCandidate> = {}): SongSearchCandidate => ({
  provider: 'youtube', providerId, providerAccountId: null, title: providerId, artist: 'Channel', durationMs: 227_000,
  thumbnailUrl: null, sourceUrl: '', acquirable: true, songId: null, acquisitionStatus: null, ...patch,
});
const song = (sourceId: string, playback: Song['playback'], source = 'youtube'): Song => ({
  id: `song-${sourceId}`, title: sourceId, artist: null, album: null, source, sourceId, createdAt: '', durationMs: null,
  thumbnailUrl: null, playback, processingJobs: [], acquisition: null, audioAssets: [],
});

describe('filterResults', () => {
  const results = [
    result('a', { title: 'The Killers - Mr. Brightside (Official Music Video)' }),
    result('b', { title: 'Mr. Brightside (Lyrics)' }),
    result('c', { title: 'Mr. Brightside (Karaoke Version)' }),
    result('d', { title: 'Mr. Brightside but it’s 1 hour', durationMs: 3_604_000 }),
    result('e', { title: 'Unofficial cut', durationMs: null }),
  ];
  const ids = (filter: Parameters<typeof filterResults>[1]) => filterResults(results, filter).map((item) => item.providerId);

  it('goes by title words and length', () => {
    expect(ids('all')).toHaveLength(5);
    expect(ids('official')).toEqual(['a']);
    expect(ids('lyric')).toEqual(['b']);
    expect(ids('karaoke')).toEqual(['c']);
    expect(ids('short')).toEqual(['a', 'b', 'c']);
  });
});

describe('resultState', () => {
  it('follows the library from download to ready', () => {
    expect(resultState(result('a'), [])).toEqual({ songId: null, badge: null, action: 'add' });
    expect(resultState(result('a'), [song('a', 'DOWNLOADING')])).toMatchObject({ songId: 'song-a', badge: { status: 'downloading' }, action: 'adding' });
    expect(resultState(result('a'), [song('a', 'READY')])).toMatchObject({ badge: { status: 'ready' }, action: 'library' });
    expect(resultState(result('a'), [song('a', 'FAILED')])).toMatchObject({ badge: { status: 'failed' }, action: 'failed' });
  });

  it('offers a video again once its song was deleted', () => {
    const added = result('a', { songId: 'song-a', acquisitionStatus: 'SUCCEEDED' });
    expect(resultState(added, null).action).toBe('library');
    expect(resultState(added, []).action).toBe('add');
  });

  it('ignores songs from other sources and blocks channels that are not allowed', () => {
    expect(resultState(result('a'), [song('a', 'READY', 'user-upload')]).action).toBe('add');
    expect(resultState(result('a', { acquirable: false }), [])).toMatchObject({ badge: { status: 'unavailable' }, action: 'blocked' });
    expect(resultState(result('a', { acquirable: false }), [song('a', 'READY')]).action).toBe('library');
  });
});

describe('SearchCache', () => {
  it('asks YouTube once per query and times it', async () => {
    const fetchPage = vi.fn(async () => ({ results: [result('a')], nextPageToken: null }));
    let time = 0;
    const cache = new SearchCache(fetchPage, () => (time += 420));
    const [first, second] = await Promise.all([cache.search('abba'), cache.search('abba')]);
    expect(first).toBe(second);
    expect(first.tookMs).toBe(420);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('adds pages without repeating videos', async () => {
    const pages: Record<string, { results: SongSearchCandidate[]; nextPageToken: string | null }> = {
      first: { results: [result('a'), result('b')], nextPageToken: 'p2' },
      p2: { results: [result('b'), result('c')], nextPageToken: null },
    };
    const fetchPage = vi.fn(async (_query: string, token = 'first') => pages[token]);
    const cache = new SearchCache(fetchPage);
    await cache.search('abba');
    expect((await cache.more('abba')).results.map((item) => item.providerId)).toEqual(['a', 'b', 'c']);
    await cache.more('abba');
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect((await cache.search('abba')).results).toHaveLength(3);
  });

  it('forgets failures, and keeps loaded pages when the next one fails', async () => {
    const fetchPage = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ results: [result('a')], nextPageToken: 'p2' })
      .mockRejectedValueOnce(new Error('down'));
    const cache = new SearchCache(fetchPage);
    await expect(cache.search('abba')).rejects.toThrow('down');
    expect((await cache.search('abba')).results).toHaveLength(1);
    await expect(cache.more('abba')).rejects.toThrow('down');
    expect((await cache.search('abba')).results).toHaveLength(1);
  });
});

describe('searchErrorText', () => {
  it('explains a missing YouTube key', () => {
    expect(searchErrorText(new ApiError(503, 'YOUTUBE_NOT_CONFIGURED', 'x'))).toMatch(/YOUTUBE_API_KEY/);
    expect(searchErrorText(new Error('boom'))).toBe('boom');
  });
});
