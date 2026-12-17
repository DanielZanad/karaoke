import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderUnavailableError } from '../../../app/songs/song.errors.js';
import type {
  LyricsProvider,
  ProviderLyrics,
} from '../../../app/songs/song.ports.js';

interface LRCLibEntry {
  id?: unknown;
  trackName?: unknown;
  artistName?: unknown;
  albumName?: unknown;
  duration?: unknown;
  instrumental?: unknown;
  syncedLyrics?: unknown;
  plainLyrics?: unknown;
  lang?: unknown;
  language?: unknown;
}

type LookupInput = Parameters<LyricsProvider['find']>[0];

function normalized(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Removes common video-title noise so YouTube metadata ("Artist - Song
 * (Official Video)") matches catalogue titles.
 */
export function cleanTitle(title: string, artist: string): string {
  let cleaned = title
    .replace(
      /[([](?:official|lyric|lyrics|audio|video|hd|4k|remaster|visualizer|mv)[^)\]]*[)\]]/gi,
      '',
    )
    .replace(/\b(?:official\s+(?:music\s+)?video|lyric\s+video)\b/gi, '')
    .trim();
  const dash = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash && normalized(artist).includes(normalized(dash[1])))
    cleaned = dash[2];
  return cleaned.trim() || title;
}

export function isValidEntry(value: unknown): value is LRCLibEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as LRCLibEntry;
  return (
    typeof entry.trackName === 'string' &&
    typeof entry.artistName === 'string' &&
    (entry.syncedLyrics === undefined ||
      entry.syncedLyrics === null ||
      typeof entry.syncedLyrics === 'string') &&
    (entry.plainLyrics === undefined ||
      entry.plainLyrics === null ||
      typeof entry.plainLyrics === 'string')
  );
}

export function scoreEntry(entry: LRCLibEntry, input: LookupInput): number {
  const wantedTitle = normalized(cleanTitle(input.title, input.artist));
  const wantedArtist = normalized(input.artist);
  const title = normalized(entry.trackName as string);
  const artist = normalized(entry.artistName as string);
  let score =
    title === wantedTitle
      ? 4
      : title && (title.includes(wantedTitle) || wantedTitle.includes(title))
        ? 2
        : 0;
  if (wantedArtist && artist === wantedArtist) score += 4;
  else if (
    wantedArtist &&
    artist &&
    (artist.includes(wantedArtist) || wantedArtist.includes(artist))
  )
    score += 2;
  const duration = typeof entry.duration === 'number' ? entry.duration : null;
  if (input.durationSeconds !== null && duration !== null) {
    const diff = Math.abs(duration - input.durationSeconds);
    score += diff <= 2 ? 2 : diff <= 8 ? 1 : -2;
  }
  if (typeof entry.syncedLyrics === 'string' && entry.syncedLyrics.trim())
    score += 1;
  return score;
}

/** LRCLIB adapter: exact signature lookup first, then ranked search. */
@Injectable()
export class LRCLibProvider implements LyricsProvider {
  constructor(private readonly config: ConfigService) {}

  async find(input: LookupInput): Promise<ProviderLyrics | null> {
    const title = cleanTitle(input.title, input.artist);
    if (input.artist && input.durationSeconds !== null) {
      const exact = await this.request('/api/get', {
        track_name: title,
        artist_name: input.artist,
        ...(input.album ? { album_name: input.album } : {}),
        duration: String(input.durationSeconds),
      });
      if (isValidEntry(exact)) return this.toLyrics(exact);
    }
    const data = await this.request('/api/search', {
      q: [title, input.artist].filter(Boolean).join(' '),
    });
    if (!Array.isArray(data)) return null;
    const best = data
      .filter(isValidEntry)
      .map((entry) => ({ entry, score: scoreEntry(entry, input) }))
      .sort((a, b) => b.score - a.score)[0];
    return best && best.score >= 4 ? this.toLyrics(best.entry) : null;
  }

  async search(
    input: LookupInput & { query?: string },
    limit: number,
  ): Promise<ProviderLyrics[]> {
    const q =
      input.query?.trim() ||
      [cleanTitle(input.title, input.artist), input.artist]
        .filter(Boolean)
        .join(' ');
    const data = await this.request('/api/search', { q });
    if (!Array.isArray(data)) return [];
    const seen = new Set<string>();
    return data
      .filter(isValidEntry)
      .map((entry, order) => ({
        entry,
        order,
        score: scoreEntry(entry, input),
      }))
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .filter(({ entry }) => {
        // LRCLIB often stores the same lyrics several times.
        const key = [
          normalized(entry.trackName as string),
          normalized(entry.artistName as string),
          typeof entry.duration === 'number' ? Math.round(entry.duration) : '',
          (typeof entry.syncedLyrics === 'string'
            ? entry.syncedLyrics
            : typeof entry.plainLyrics === 'string'
              ? entry.plainLyrics
              : ''
          ).slice(0, 300),
        ].join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, limit)
      .map(({ entry }) => this.toLyrics(entry));
  }

  async getById(id: string): Promise<ProviderLyrics | null> {
    const entry = await this.request(`/api/get/${encodeURIComponent(id)}`, {});
    return isValidEntry(entry) ? this.toLyrics(entry) : null;
  }

  private toLyrics(entry: LRCLibEntry): ProviderLyrics {
    return {
      id:
        typeof entry.id === 'number' || typeof entry.id === 'string'
          ? String(entry.id)
          : null,
      trackName: entry.trackName as string,
      artistName: entry.artistName as string,
      albumName: typeof entry.albumName === 'string' ? entry.albumName : null,
      durationSeconds:
        typeof entry.duration === 'number' && Number.isFinite(entry.duration)
          ? entry.duration
          : null,
      language:
        typeof entry.lang === 'string'
          ? entry.lang
          : typeof entry.language === 'string'
            ? entry.language
            : null,
      syncedLyrics:
        typeof entry.syncedLyrics === 'string' ? entry.syncedLyrics : null,
      plainLyrics:
        typeof entry.plainLyrics === 'string' ? entry.plainLyrics : null,
      instrumental: entry.instrumental === true,
      providerResponse: entry,
    };
  }

  /** GET with one retry on network errors and 5xx; 404 yields null. */
  private async request(
    path: string,
    params: Record<string, string>,
  ): Promise<unknown> {
    const base = this.config
      .get<string>('LRCLIB_BASE_URL', 'https://lrclib.net')
      .replace(/\/$/, '');
    const url = new URL(`${base}${path}`);
    url.search = new URLSearchParams(params).toString();
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await fetch(url, {
          headers: { 'User-Agent': 'KaraokeSelfHosted/0.1' },
          signal: AbortSignal.timeout(8_000),
        });
        if (response.status === 404) return null;
        if (response.ok) return (await response.json()) as unknown;
        if (response.status < 500 || attempt >= 2)
          throw new ProviderUnavailableError(
            'Lyrics provider returned an error',
            'LYRICS_PROVIDER_ERROR',
          );
      } catch (error) {
        if (error instanceof ProviderUnavailableError) throw error;
        if (attempt >= 2)
          throw new ProviderUnavailableError(
            'Lyrics provider could not be reached',
            'LYRICS_PROVIDER_UNREACHABLE',
          );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
