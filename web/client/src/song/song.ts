/** Plain logic of the song page: header facts, preparing steps, failures, lyrics labels and timing. */
import type { Lyrics, LyricsCandidate, ProcessingJob, QueueItem, Song } from '../api';
import { fileSize, songClock, songGroup } from '../library/library';
import { formatTime, lengthMatch, type LyricsLine } from '../lyrics';
import { clock, count, day, timeOfDay } from '../shell/format';
import type { BadgeStatus } from '../ui/logic';

/** `added 2 min ago`, `added 20:31`, `added Sat 13 Dec`. */
export function addedAgo(createdAt: string, now: number, locale?: string): string {
  const added = new Date(createdAt);
  const minutes = Math.floor((now - added.getTime()) / 60_000);
  if (minutes < 1) return 'added just now';
  if (minutes < 60) return `added ${minutes} min ago`;
  const today = new Date(now);
  return `added ${added.toDateString() === today.toDateString() ? timeOfDay(added, locale) : day(added, today, locale)}`;
}

const seconds = (job: ProcessingJob | undefined): number | null =>
  job?.startedAt && job.finishedAt ? (Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000 : null;

const length = (song: Song) => (song.durationMs ? songClock(song.durationMs) : null);

/** The line under the title. */
export function songMeta(song: Song, now: number, locale?: string): string {
  if (songGroup(song.playback) === 'ready') {
    const took = seconds(song.processingJobs.find((job) => job.status === 'SUCCEEDED'));
    return [song.artist, song.album, length(song), took !== null && `vocals removed in ${clock(took)}`].filter(Boolean).join(' · ');
  }
  const from = song.source === 'youtube' ? 'from YouTube' : 'uploaded';
  return [song.artist, from, length(song), addedAgo(song.createdAt, now, locale)].filter(Boolean).join(' · ');
}

/** `3 of 6 in tonight’s queue`, for a song waiting or playing in the open party. */
export function queuePlace(queue: QueueItem[], songId: string): string | null {
  const active = queue
    .filter((item) => item.status === 'PLAYING' || item.status === 'QUEUED')
    .sort((a, b) => Number(b.status === 'PLAYING') - Number(a.status === 'PLAYING') || a.position - b.position);
  const index = active.findIndex((item) => item.song.id === songId);
  if (index < 0) return null;
  if (active[index].status === 'PLAYING') return 'playing at the party now';
  return `${index + 1} of ${active.length} in tonight’s queue`;
}

/** The small line above the title. */
export function songKicker(song: Song, place: string | null): string {
  const group = songGroup(song.playback);
  if (group === 'failed') return 'Couldn’t prepare this song';
  const state = group === 'ready' ? 'Ready to sing' : place ? 'Preparing' : 'Preparing · about a minute on a GPU, longer on a CPU';
  return [state, place].filter(Boolean).join(' · ');
}

const FORMATS: Record<string, string> = {
  mpeg: 'MP3', mp3: 'MP3', flac: 'FLAC', 'x-flac': 'FLAC', wav: 'WAV', 'x-wav': 'WAV', wave: 'WAV',
  mp4: 'M4A', 'x-m4a': 'M4A', aac: 'AAC', ogg: 'OGG', webm: 'WEBM',
};

/** `FLAC · 34.0 MB`: the original file kept on the server. */
export function originalFormat(song: Song): string | null {
  const original = song.audioAssets.find((asset) => asset.role === 'ORIGINAL');
  if (!original) return null;
  const type = original.mimeType?.split(';')[0].split('/')[1] ?? '';
  return [FORMATS[type] ?? type.toUpperCase(), fileSize(original.sizeBytes)].filter(Boolean).join(' · ');
}

export type BadgeIcon = 'lyrics' | 'file';
export interface HeaderBadge {
  status: BadgeStatus;
  label: string;
  icon?: BadgeIcon;
}

/** `+4.8 s`, `−0.5 s`. */
const signed = (offsetMs: number, digits: number) =>
  `${offsetMs > 0 ? '+' : offsetMs < 0 ? '−' : ''}${(Math.abs(offsetMs) / 1000).toFixed(digits)} s`;

export function lyricsBadge(lyrics: Lyrics | null, failed: boolean): HeaderBadge {
  if (failed) return { status: 'unavailable', label: 'Lyrics unavailable' };
  if (!lyrics) return { status: 'queued', label: 'Finding lyrics', icon: 'lyrics' };
  if (lyrics.status === 'NOT_FOUND') return { status: 'unavailable', label: 'No lyrics yet' };
  if (lyrics.status === 'UNSYNCED') return { status: 'queued', label: 'Lyrics not timed', icon: 'lyrics' };
  const shift = lyrics.offsetMs ? ` · ${signed(lyrics.offsetMs, 1)}` : '';
  return { status: 'processing', label: `Lyrics synced${shift}`, icon: 'lyrics' };
}

/** Who provided the lyrics: `LRCLIB #36368911`, `Transcribed`, `Timed by hand`. */
export function lyricsSource(lyrics: Lyrics): string {
  if (lyrics.provider === 'TRANSCRIPT') return 'Transcribed';
  if (lyrics.provider === 'EDIT') return 'Timed by hand';
  return lyrics.providerId && /^\d+$/.test(lyrics.providerId) ? `${lyrics.provider} #${lyrics.providerId}` : lyrics.provider;
}

export function lyricsKicker(lyrics: Lyrics | null): string {
  if (!lyrics || lyrics.status === 'NOT_FOUND') return 'Lyrics';
  return ['Lyrics', lyrics.status === 'SYNCED' ? 'Synced' : 'Not timed', lyricsSource(lyrics)].join(' · ');
}

/** `01:09.6`, the time printed before a line. */
export function cueTime(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const minutes = Math.floor(tenths / 600);
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

/** The deck's display: `01:12.40` and `-02:16`. */
export function lcdElapsed(position: number): string {
  const hundredths = Math.max(0, Math.floor((Number.isFinite(position) ? position : 0) * 100));
  const minutes = Math.floor(hundredths / 6000);
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}
export function lcdRemaining(position: number, duration: number): string {
  const left = Math.max(0, Math.ceil((duration || 0) - (position || 0)));
  return `-${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
}

// --- Timing shift ------------------------------------------------------------

/** One press of Earlier or Later. */
export const NUDGE_MS = 500;
const MAX_OFFSET_MS = 120_000;

export const clampOffset = (offsetMs: number) => Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(offsetMs)));

/** `+4.80 s`, the large readout. */
export const offsetReadout = (offsetMs: number) => signed(offsetMs, 2);

export function offsetHint(offsetMs: number): string {
  if (offsetMs === 0) return 'Lines too early or late? Press “Singing starts now” right when the first words are sung. It’s saved for this song.';
  const shift = `${(Math.abs(offsetMs) / 1000).toFixed(Math.abs(offsetMs) % 100 === 0 ? 1 : 2)} s ${offsetMs > 0 ? 'later' : 'earlier'}`;
  return `Lines show ${shift} than in the lyrics file. Saved for this song and used on the party stage.`;
}

// --- Lyrics versions -----------------------------------------------------------

export interface VersionTag {
  label: string;
  tone: 'good' | 'plain' | 'warn';
}

/** A wrong length by this much usually means another recording. */
const FAR_OFF_SECONDS = 5;

export function versionTags(candidate: LyricsCandidate, songDurationMs: number | null): VersionTag[] {
  const tags: VersionTag[] = [];
  if (candidate.instrumental) tags.push({ label: 'Instrumental', tone: 'plain' });
  else tags.push(candidate.synced ? { label: 'Synced', tone: 'good' } : { label: 'Text only', tone: 'plain' });
  const match = lengthMatch(candidate.durationSeconds, songDurationMs);
  if (match) {
    const off = Math.abs((candidate.durationSeconds ?? 0) - (songDurationMs ?? 0) / 1000);
    tags.push({ label: match, tone: off > FAR_OFF_SECONDS ? 'warn' : 'plain' });
  }
  if (candidate.firstLineMs !== null) tags.push({ label: `1st line ${formatTime(candidate.firstLineMs / 1000)}`, tone: 'plain' });
  return tags;
}

// --- Preparing and failed ------------------------------------------------------

export type StepState = 'done' | 'active' | 'waiting' | 'failed';
export interface SongStep {
  key: 'audio' | 'vocals' | 'lyrics' | 'ready';
  state: StepState;
  title: string;
  detail: string;
  /** A time or percentage at the end of the row. */
  value?: string;
}

const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id);

/** The first line of an error, kept short: workers may send a whole log. */
export function shortError(message: string | null): string | null {
  const line = message?.split('\n').find((part) => part.trim())?.trim();
  if (!line) return null;
  return line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

/** Failure codes in plain words; others show the worker's message. */
const EXPLAINED: Record<string, string> = {
  DEMUCS_FAILED: 'The audio worker couldn’t separate this song. Most often the graphics card ran out of free memory; the worker’s log has the exact reason.',
  VIDEO_UNAVAILABLE: 'YouTube doesn’t offer this video to the server: it may be private, removed or restricted.',
  ACQUISITION_TIMEOUT: 'The download took too long and was stopped.',
  STALLED: 'The worker stopped answering while it worked on this song.',
  QUEUE_UNAVAILABLE: 'The server’s job queue could not be reached.',
  OUTPUT_STORAGE_FAILED: 'The result could not be saved. Check the free space in the storage folder.',
  AUDIO_TOO_LARGE: 'The audio is larger than this server accepts.',
  SOURCE_TOO_LARGE: 'The video is larger than this server accepts.',
};

/** The worker's own words, unless the banner above already shows them. */
const failedDetail = (job: ProcessingJob) =>
  [EXPLAINED[job.errorCode ?? ''] ? shortError(job.errorMessage) : null, `attempt ${job.attempt} of ${job.maxAttempts}`, `job ${shortId(job.id)}`].filter(Boolean).join(' · ');

function lyricsStep(lyrics: Lyrics | null, lyricsFailed: boolean): SongStep {
  const step = (state: StepState, detail: string): SongStep => ({ key: 'lyrics', state, title: 'Lyrics', detail });
  if (lyricsFailed) return step('waiting', 'The lyrics service didn’t answer. They are looked up again when the song is ready.');
  if (!lyrics) return step('active', 'Looking for synced lyrics…');
  const later = 'You can pick another version or transcribe the vocals once the song is ready.';
  if (lyrics.status === 'SYNCED')
    return step('done', lyrics.provider === 'LRCLIB' ? `Synced lyrics found on LRCLIB. ${later}` : `Synced lyrics: ${lyricsSource(lyrics).toLowerCase()}.`);
  if (lyrics.status === 'UNSYNCED') return step('done', `Found the words, but without times. ${later}`);
  return step('waiting', 'No lyrics found yet. Search again or transcribe the vocals once the song is ready.');
}

/** The rows of the preparing and failed cards. */
export function songSteps(song: Song, lyrics: Lyrics | null, lyricsFailed: boolean, now: number): SongStep[] {
  const youtube = song.source === 'youtube';
  const job = song.processingJobs[0];
  const { acquisition } = song;
  const downloadFailed = !job && acquisition?.status === 'FAILED';
  const downloading = song.playback === 'DOWNLOADING';
  const running = downloading && acquisition?.status === 'RUNNING';
  const saved = ['Audio saved', [originalFormat(song)?.split(' · ')[0], length(song)].filter(Boolean).join(', ')].filter(Boolean).join(': ');

  const audio: SongStep = downloadFailed
    ? { key: 'audio', state: 'failed', title: 'Downloading from YouTube', detail: failedDetail(acquisition) }
    : downloading
      ? {
          key: 'audio',
          state: running ? 'active' : 'waiting',
          title: 'Downloading from YouTube',
          detail: running ? 'Saving the audio on the server.' : 'Waiting for the YouTube downloader.',
          value: running && acquisition.progress > 0 ? `${acquisition.progress}%` : undefined,
        }
      : song.playback === 'NO_AUDIO'
        ? { key: 'audio', state: 'failed', title: 'Audio', detail: 'This song has no audio file.' }
        : { key: 'audio', state: 'done', title: youtube ? 'Downloaded from YouTube' : 'Uploaded', detail: `${saved}.` };

  const separating = song.playback === 'RUNNING';
  const elapsed = job?.startedAt ? clock((now - Date.parse(job.startedAt)) / 1000) : undefined;
  const vocals: SongStep =
    song.playback === 'FAILED' && job
      ? { key: 'vocals', state: 'failed', title: 'Removing the vocals', detail: failedDetail(job), value: job.finishedAt ? timeOfDay(new Date(job.finishedAt)) : undefined }
      : {
          key: 'vocals',
          state: separating ? 'active' : 'waiting',
          title: 'Removing the vocals',
          detail: song.playback === 'QUEUED' ? 'Waiting for the audio worker.' : 'Splits the song into the instrumental and the vocals.',
          value: separating ? elapsed : undefined,
        };

  const steps = [audio, vocals, lyricsStep(lyrics, lyricsFailed)];
  if (songGroup(song.playback) === 'preparing')
    steps.push({ key: 'ready', state: 'waiting', title: 'Ready to sing', detail: 'Opens the player with the instrumental and the lyrics.' });
  return steps;
}

export interface SongFailure {
  kind: 'download' | 'vocals' | 'audio';
  title: string;
  body: string;
  /** Null when there is no job to run again. */
  retry: { type: 'acquisition' | 'processing'; jobId: string } | null;
  hints: Array<{ icon: 'retry' | 'memory' | 'cookies' | 'delete'; text: string }>;
}

/** What went wrong and what can be done, or null when the song didn't fail. */
export function songFailure(song: Song): SongFailure | null {
  if (songGroup(song.playback) !== 'failed') return null;
  const remove = { icon: 'delete' as const, text: 'Delete the song: its files are removed from the server.' };
  const processing = song.processingJobs[0];
  const job = processing ?? song.acquisition;
  if (song.playback === 'NO_AUDIO' || !job)
    return { kind: 'audio', title: 'This song has no audio', body: 'Delete it, then add it again from YouTube or upload a file.', retry: null, hints: [remove] };
  const tries = job.attempt > 1 ? ` after ${count(job.attempt, 'try', 'tries')}` : '';
  const body = EXPLAINED[job.errorCode ?? ''] ?? shortError(job.errorMessage) ?? 'The server gave no reason.';
  if (!processing)
    return {
      kind: 'download',
      title: `Downloading from YouTube failed${tries}`,
      body,
      retry: { type: 'acquisition', jobId: job.id },
      hints: [
        { icon: 'retry', text: 'Try again: the download starts over.' },
        ...(job.errorCode === 'YOUTUBE_SIGN_IN_REQUIRED'
          ? [{ icon: 'cookies' as const, text: 'Give the server fresh YouTube cookies: see “YouTube cookies” in docs/self-hosting.md.' }]
          : []),
        remove,
      ],
    };
  return {
    kind: 'vocals',
    title: `Removing the vocals failed${tries}`,
    body,
    retry: { type: 'processing', jobId: job.id },
    hints: [
      { icon: 'retry', text: 'Try again: the audio is kept, only the failed step runs again.' },
      ...(job.errorCode === 'DEMUCS_FAILED'
        ? [{ icon: 'memory' as const, text: 'Close other apps that use the graphics card, set DEMUCS_SEGMENT=5, or run the worker on the CPU (docs/self-hosting.md).' }]
        : []),
      remove,
    ],
  };
}

/** The header's badges, the state of the audio first. */
export function headerBadges(song: Song, lyrics: Lyrics | null, lyricsFailed: boolean, audio: { status: BadgeStatus; label?: string }): HeaderBadge[] {
  const lyricsState = lyricsBadge(lyrics, lyricsFailed);
  const failure = songFailure(song);
  if (failure) {
    const label = { download: 'Download failed', vocals: 'Vocals failed', audio: 'No audio' }[failure.kind];
    return [{ status: 'failed', label }, lyricsState];
  }
  if (songGroup(song.playback) === 'preparing') {
    const state = { status: audio.status, label: audio.label ?? { DOWNLOADING: 'Downloading', QUEUED: 'Queued' }[song.playback as string] ?? 'Separating vocals' };
    return [state, lyricsState];
  }
  const format = originalFormat(song);
  return [{ status: 'ready', label: 'Vocals removed' }, ...(format ? [{ status: 'queued' as const, label: format, icon: 'file' as const }] : []), lyricsState];
}

/** The first sung lines, for the preview next to the preparing steps. */
export const previewLines = (lines: readonly LyricsLine[], limit = 4) => lines.filter((line) => line.text.trim()).slice(0, limit);
