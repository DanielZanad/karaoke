import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderUnavailableError } from '../../../app/songs/song.errors.js';
import type {
  SongSearchPage,
  SongSearchProvider,
  YouTubeVideoMetadataProvider,
} from '../../../app/songs/song.ports.js';
import type { SongSearchResult } from '../../../app/songs/song.types.js';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max = 2048): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    ? value
    : null;
}

/** ISO-8601 duration (PT#H#M#S, optionally P#D) to milliseconds. */
export function durationToMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value,
    );
  if (!match || value === 'P' || value === 'PT') return null;
  const [, days, hours, minutes, seconds] = match;
  return Math.round(
    (Number(days ?? 0) * 86_400 +
      Number(hours ?? 0) * 3600 +
      Number(minutes ?? 0) * 60 +
      Number(seconds ?? 0)) *
      1000,
  );
}

/** Validates and normalizes one snippet; returns null for unusable items. */
export function resultFromSnippet(
  videoId: unknown,
  snippet: unknown,
  duration: unknown,
): SongSearchResult | null {
  if (
    typeof videoId !== 'string' ||
    !VIDEO_ID.test(videoId) ||
    !isObject(snippet)
  )
    return null;
  const title = str(snippet.title, 500);
  if (!title) return null;
  const channelId = str(snippet.channelId, 64);
  const thumbnails = isObject(snippet.thumbnails) ? snippet.thumbnails : {};
  const thumbnailUrl =
    ['maxres', 'standard', 'high', 'medium', 'default']
      .map((size) =>
        isObject(thumbnails[size]) ? str(thumbnails[size].url) : null,
      )
      .find((url) => url?.startsWith('https://')) ?? null;
  return {
    provider: 'youtube',
    providerId: videoId,
    providerAccountId:
      channelId && CHANNEL_ID.test(channelId) ? channelId : null,
    title,
    artist: str(snippet.channelTitle, 500) ?? 'Unknown channel',
    durationMs: durationToMs(duration),
    thumbnailUrl,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/**
 * YouTube Data API v3 adapter for discovery and metadata only. It never
 * downloads media; acquisition is a separate, allowlisted flow.
 */
@Injectable()
export class YouTubeSearchProvider
  implements SongSearchProvider, YouTubeVideoMetadataProvider
{
  constructor(private readonly config: ConfigService) {}

  async search(
    query: string,
    limit: number,
    pageToken?: string,
  ): Promise<SongSearchPage> {
    const search = await this.request('search', {
      part: 'snippet',
      type: 'video',
      maxResults: String(limit),
      q: query,
      ...(pageToken ? { pageToken } : {}),
    });
    const items = Array.isArray(search.items)
      ? search.items.filter(isObject)
      : [];
    const ids = items
      .map((item) => (isObject(item.id) ? item.id.videoId : undefined))
      .filter(
        (id): id is string => typeof id === 'string' && VIDEO_ID.test(id),
      );
    const durations = new Map<string, unknown>();
    if (ids.length > 0) {
      const details = await this.request('videos', {
        part: 'contentDetails',
        id: ids.join(','),
      });
      for (const item of Array.isArray(details.items)
        ? details.items.filter(isObject)
        : [])
        if (typeof item.id === 'string' && isObject(item.contentDetails))
          durations.set(item.id, item.contentDetails.duration);
    }
    const results = items
      .map((item) => {
        const videoId = isObject(item.id) ? item.id.videoId : undefined;
        return resultFromSnippet(
          videoId,
          item.snippet,
          typeof videoId === 'string' ? durations.get(videoId) : undefined,
        );
      })
      .filter((result): result is SongSearchResult => result !== null);
    return { results, nextPageToken: str(search.nextPageToken, 200) };
  }

  async getVideo(videoId: string): Promise<SongSearchResult | null> {
    const data = await this.request('videos', {
      part: 'snippet,contentDetails',
      id: videoId,
    });
    const video = (
      Array.isArray(data.items) ? data.items.filter(isObject) : []
    ).find((item) => item.id === videoId);
    if (!video) return null;
    return resultFromSnippet(
      videoId,
      video.snippet,
      isObject(video.contentDetails)
        ? video.contentDetails.duration
        : undefined,
    );
  }

  private async request(
    resource: 'search' | 'videos',
    params: Record<string, string>,
  ) {
    const key = this.config.get<string>('YOUTUBE_API_KEY');
    if (!key)
      throw new ProviderUnavailableError(
        'YouTube search is not configured; set YOUTUBE_API_KEY',
        'YOUTUBE_NOT_CONFIGURED',
      );
    const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
    url.search = new URLSearchParams({ ...params, key }).toString();
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    } catch {
      throw new ProviderUnavailableError(
        'YouTube could not be reached',
        'YOUTUBE_UNREACHABLE',
      );
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const reason =
        isObject(body) &&
        isObject(body.error) &&
        Array.isArray(body.error.errors)
          ? (body.error.errors.find(isObject)?.reason as string | undefined)
          : undefined;
      if (
        response.status === 403 &&
        (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded')
      )
        throw new ProviderUnavailableError(
          'The YouTube API quota for today is exhausted',
          'YOUTUBE_QUOTA_EXCEEDED',
        );
      if (response.status === 400 || response.status === 403)
        throw new ProviderUnavailableError(
          'YouTube rejected the request; check YOUTUBE_API_KEY',
          'YOUTUBE_REQUEST_REJECTED',
        );
      throw new ProviderUnavailableError(
        'YouTube is unavailable',
        'YOUTUBE_UNAVAILABLE',
      );
    }
    if (!isObject(body))
      throw new ProviderUnavailableError(
        'YouTube returned an invalid response',
        'YOUTUBE_UNAVAILABLE',
      );
    return body;
  }
}
