/** Plain logic of the Library and Search pages: statuses, filters, sorting and wording. */
import type { Lyrics, QueueItem, Song } from '../api';
import { clock, count } from '../shell/format';
import type { BadgeStatus } from '../ui/logic';

/** The API lists at most this many songs. */
export const LIBRARY_LIMIT = 500;

export type SongGroup = 'ready' | 'preparing' | 'failed';
export type LibraryFilter = 'all' | SongGroup;
export type LibrarySort = 'recent' | 'title' | 'artist';

/** Songs without audio can't be played either, so they count as failed. */
export function songGroup(playback: Song['playback']): SongGroup {
  if (playback === 'READY' || playback === 'SUCCEEDED') return 'ready';
  if (playback === 'FAILED' || playback === 'NO_AUDIO') return 'failed';
  return 'preparing';
}

/** The status badge of a song. `label` is set where the badge's default wording doesn't fit. */
export function songBadge(
  playback: Song['playback'],
  workers: { audio: { online: boolean }; youtube: { online: boolean } } | null = null,
): { status: BadgeStatus; label?: string } {
  switch (playback) {
    case 'READY':
    case 'SUCCEEDED':
      return { status: 'ready' };
    case 'DOWNLOADING':
      return workers && !workers.youtube.online ? { status: 'queued', label: 'Waiting for worker' } : { status: 'downloading' };
    case 'QUEUED':
      return workers && !workers.audio.online ? { status: 'queued', label: 'Waiting for worker' } : { status: 'queued' };
    case 'RUNNING':
      return { status: 'processing' };
    case 'FAILED':
      return { status: 'failed' };
    case 'NO_AUDIO':
      return { status: 'unavailable', label: 'No audio' };
  }
}

export function groupCounts(songs: Song[]): Record<LibraryFilter, number> {
  const counts = { all: songs.length, ready: 0, preparing: 0, failed: 0 };
  for (const song of songs) counts[songGroup(song.playback)] += 1;
  return counts;
}

/** The songs to list. The API's order is newest first; names sort in the viewer's language. */
export function visibleSongs(songs: Song[], filter: LibraryFilter, sort: LibrarySort, locale?: string): Song[] {
  const shown = filter === 'all' ? [...songs] : songs.filter((song) => songGroup(song.playback) === filter);
  if (sort === 'recent') return shown;
  const { compare } = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return shown.sort((a, b) => {
    const byTitle = compare(a.title, b.title);
    if (sort === 'title') return byTitle;
    // Songs without an artist go last.
    if (!a.artist || !b.artist) return a.artist ? -1 : b.artist ? 1 : byTitle;
    return compare(a.artist, b.artist) || byTitle;
  });
}

/** `38.2 MB`, `3.1 GB`. */
export function fileSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit < 2 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** `Library · 24 songs · 3.1 GB`: what the songs' audio files take up. */
export function libraryFacts(songs: Song[]): string {
  const bytes = songs.reduce((sum, song) => sum + song.audioAssets.reduce((total, asset) => total + asset.sizeBytes, 0), 0);
  return ['Library', count(songs.length, 'song'), bytes > 0 && fileSize(bytes)].filter(Boolean).join(' · ');
}

export const sourceLabel = (source: string) => (source === 'youtube' ? 'YouTube' : 'Upload');

export const songClock = (durationMs: number | null) => (durationMs ? clock(durationMs / 1000) : '–');

/** The song to show in the preparing card, and how many are being prepared. */
export function preparingSong(songs: Song[]): { song: Song; total: number } | null {
  const waiting = songs.filter((song) => songGroup(song.playback) === 'preparing');
  if (waiting.length === 0) return null;
  const rank = (song: Song) => {
    if (song.playback === 'RUNNING') return 0;
    if (song.playback === 'DOWNLOADING' && song.acquisition?.status === 'RUNNING') return 1;
    return 2;
  };
  // What a worker is on now; among equals the oldest, which is next in line.
  const [song] = waiting.sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
  return { song, total: waiting.length };
}

export type LyricsLookup = 'searching' | 'error' | Lyrics['status'];

export interface PrepStep {
  key: 'audio' | 'vocals' | 'lyrics';
  label: string;
  state: 'done' | 'active' | 'waiting';
  value: string;
}

const LYRICS_VALUE: Record<LyricsLookup, string> = {
  searching: 'searching',
  error: 'try later',
  SYNCED: 'synced',
  UNSYNCED: 'not timed',
  NOT_FOUND: 'not found',
};

/**
 * Steps of the preparing card. The worker reports no useful percentage while
 * it separates (one long step), so that step shows its running time.
 */
export function prepSteps(song: Song, lyrics: LyricsLookup, now: number): PrepStep[] {
  const youtube = song.source === 'youtube';
  const downloading = song.playback === 'DOWNLOADING';
  const separating = song.playback === 'RUNNING';
  const startedAt = song.processingJobs[0]?.startedAt;
  return [
    {
      key: 'audio',
      label: youtube ? 'Download audio' : 'Upload audio',
      state: !downloading ? 'done' : song.acquisition?.status === 'RUNNING' ? 'active' : 'waiting',
      value: !downloading ? 'done' : song.acquisition?.status === 'RUNNING' ? 'running' : 'waiting',
    },
    {
      key: 'vocals',
      label: 'Remove vocals',
      state: separating ? 'active' : 'waiting',
      value: !separating ? 'waiting' : startedAt ? clock((now - Date.parse(startedAt)) / 1000) : 'running',
    },
    {
      key: 'lyrics',
      label: 'Find synced lyrics',
      state: lyrics === 'searching' ? 'active' : 'done',
      value: LYRICS_VALUE[lyrics],
    },
  ];
}

/** The waiting part of a party's queue, in playing order. */
export function upNext(queue: QueueItem[]): QueueItem[] {
  return queue.filter((item) => item.status === 'QUEUED').sort((a, b) => a.position - b.position);
}

/** `6 songs · 22 min`; the time covers the songs whose length is known. */
export function queueFacts(items: QueueItem[]): string {
  const minutes = Math.round(items.reduce((sum, item) => sum + (item.song.durationMs ?? 0), 0) / 60_000);
  return [count(items.length, 'song'), minutes > 0 && `${minutes} min`].filter(Boolean).join(' · ');
}

/**
 * A title (and artist) to start from for an uploaded file:
 * `ABBA - Dancing Queen.mp3`, `garage-demo_take3.flac` → `Garage demo take3`.
 */
export function namesFromFile(fileName: string): { title: string; artist: string } {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const [first, ...rest] = base.split(/ [-–—] /);
  if (rest.length > 0) return { artist: first.trim(), title: rest.join(' - ').trim() };
  const words = base.includes(' ') ? base : base.replace(/-/g, ' ');
  return { artist: '', title: words.charAt(0).toUpperCase() + words.slice(1) };
}

/** `38.2 MB · FLAC`. */
export function fileFacts(file: { name: string; size: number }): string {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1];
  return [fileSize(file.size), extension?.toUpperCase()].filter(Boolean).join(' · ');
}
