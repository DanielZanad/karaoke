/** Plain logic of the YouTube search: filters, the state of each result, and a cache of searches. */
import { ApiError, type ApiClient, type Song, type SongSearchCandidate } from '../api';
import type { BadgeStatus } from '../ui/logic';
import { LIBRARY_LIMIT, songBadge, songGroup } from './library';

export const MIN_QUERY = 2;

export function searchErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.errorCode === 'YOUTUBE_NOT_CONFIGURED')
      return 'YouTube search is not configured on this server. Set YOUTUBE_API_KEY in the API settings.';
    if (error.status === 401) return 'Your session expired. Sign in again.';
  }
  return error instanceof Error ? error.message : 'Something went wrong';
}

export type ResultFilter = 'all' | 'official' | 'lyric' | 'karaoke' | 'short';

export const RESULT_FILTERS: Array<{ key: ResultFilter; label: string }> = [
  { key: 'all', label: 'All results' },
  { key: 'official', label: 'Official videos' },
  { key: 'lyric', label: 'Lyric videos' },
  { key: 'karaoke', label: 'Karaoke versions' },
  { key: 'short', label: 'Under 10 min' },
];

const matches: Record<ResultFilter, (result: SongSearchCandidate) => boolean> = {
  all: () => true,
  official: ({ title }) => /\bofficial\b/i.test(title),
  lyric: ({ title }) => /\blyrics?\b/i.test(title),
  karaoke: ({ title }) => /\b(karaoke|instrumental|sing[- ]?along|backing track)\b/i.test(title),
  short: ({ durationMs }) => durationMs !== null && durationMs < 600_000,
};

/** Filters work on the loaded results: YouTube only gives titles and durations to go by. */
export function filterResults(results: SongSearchCandidate[], filter: ResultFilter): SongSearchCandidate[] {
  return results.filter(matches[filter]);
}

export interface ResultState {
  /** The song in the library, if this video was added. */
  songId: string | null;
  badge: { status: BadgeStatus; label?: string } | null;
  /** add: offer it; adding: being prepared; library: ready; failed: look at it; blocked: can't be added. */
  action: 'add' | 'adding' | 'library' | 'failed' | 'blocked';
}

/**
 * What a result shows. The library is fresher than the search (it is polled,
 * and results come from a cache), so it decides whenever it is loaded.
 */
export function resultState(
  result: SongSearchCandidate,
  songs: Song[] | null,
  workers: Parameters<typeof songBadge>[1] = null,
): ResultState {
  const song = songs?.find((item) => item.source === 'youtube' && item.sourceId === result.providerId);
  if (song) {
    const group = songGroup(song.playback);
    return {
      songId: song.id,
      badge: songBadge(song.playback, workers),
      action: group === 'ready' ? 'library' : group === 'failed' ? 'failed' : 'adding',
    };
  }
  // Not listed: deleted since the search, unless the list is cut short or still loading.
  const mayExist = songs === null || songs.length >= LIBRARY_LIMIT;
  if (result.songId && mayExist)
    return { songId: result.songId, badge: null, action: result.acquisitionStatus === 'FAILED' ? 'failed' : 'library' };
  if (!result.acquirable) return { songId: null, badge: { status: 'unavailable' }, action: 'blocked' };
  return { songId: null, badge: null, action: 'add' };
}

export interface SearchResults {
  results: SongSearchCandidate[];
  nextPageToken: string | null;
  /** How long the first page took. */
  tookMs: number;
}

type FetchPage = (query: string, pageToken?: string) => Promise<Omit<SearchResults, 'tookMs'>>;

/**
 * Remembers searches while the app is open, so coming back to the page (or a
 * double render in development) doesn't spend YouTube quota again. Failures
 * are not kept.
 */
export class SearchCache {
  private readonly searches = new Map<string, Promise<SearchResults>>();

  constructor(
    private readonly fetchPage: FetchPage,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private keep(query: string, next: Promise<SearchResults>, fallback?: Promise<SearchResults>): Promise<SearchResults> {
    this.searches.set(query, next);
    next.catch(() => {
      if (this.searches.get(query) !== next) return;
      if (fallback) this.searches.set(query, fallback);
      else this.searches.delete(query);
    });
    return next;
  }

  search(query: string): Promise<SearchResults> {
    const known = this.searches.get(query);
    if (known) return known;
    const started = this.now();
    return this.keep(
      query,
      this.fetchPage(query).then((page) => ({ ...page, tookMs: this.now() - started })),
    );
  }

  /** Adds the next page to a search; returns it unchanged when there is none. */
  async more(query: string): Promise<SearchResults> {
    const before = this.search(query);
    const current = await before;
    if (!current.nextPageToken || this.searches.get(query) !== before) return this.search(query);
    return this.keep(
      query,
      this.fetchPage(query, current.nextPageToken).then((page) => {
        const seen = new Set(current.results.map((result) => result.providerId));
        return {
          ...current,
          // YouTube repeats videos across pages now and then.
          results: [...current.results, ...page.results.filter((result) => !seen.has(result.providerId))],
          nextPageToken: page.nextPageToken,
        };
      }),
      before,
    );
  }
}

/** One cache per signed-in session, shared by the search page and the party's queue. */
const caches = new WeakMap<ApiClient, SearchCache>();
export function searchCache(api: ApiClient): SearchCache {
  let cache = caches.get(api);
  if (!cache) caches.set(api, (cache = new SearchCache((query, pageToken) => api.searchSongs(query, pageToken))));
  return cache;
}
