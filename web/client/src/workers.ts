import { useEffect, useState } from 'react';
import type { ApiClient, Song } from './api';

export interface WorkerHealth {
  online: boolean;
  /** Milliseconds since the worker was last seen; null if it never started. */
  lastSeenMs: number | null;
  waiting: number | null;
  inProgress: number;
}

export interface WorkersHealth {
  audio: WorkerHealth;
  youtube: WorkerHealth;
}

/**
 * Explains why songs are not moving when the worker they wait for is not
 * running: YouTube downloads need the acquirer, vocal removal the audio worker.
 */
export function workerWarning(health: WorkersHealth | null, playbacks: Array<Song['playback']>): string | null {
  if (!health) return null;
  const missing: string[] = [];
  if (playbacks.includes('DOWNLOADING') && !health.youtube.online) missing.push('YouTube downloader');
  if (playbacks.some((playback) => playback === 'QUEUED' || playback === 'RUNNING') && !health.audio.online)
    missing.push('audio worker');
  if (missing.length === 0) return null;
  return `The ${missing.join(' and the ')} ${missing.length > 1 ? 'are' : 'is'} not running, so songs are waiting. Start the server's "worker" profile (see docs/self-hosting.md).`;
}

export interface WorkerNotice {
  title: string;
  body: string;
  /** `last seen 4 min ago`; null when the worker was never seen. */
  lastSeen: string | null;
}

/** `last seen 4 min ago`, from how long ago the worker was active. */
export function lastSeen(ms: number | null): string | null {
  if (ms === null) return null;
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `last seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `last seen ${hours} h ago` : `last seen ${Math.round(hours / 24)} days ago`;
}

/** The library's banner: which worker the waiting songs need, or null when nothing is stuck. */
export function workerNotice(health: WorkersHealth | null, playbacks: Array<Song['playback']>): WorkerNotice | null {
  if (!health) return null;
  const audio = playbacks.some((playback) => playback === 'QUEUED' || playback === 'RUNNING') && !health.audio.online;
  const youtube = playbacks.includes('DOWNLOADING') && !health.youtube.online;
  if (!audio && !youtube) return null;
  const title =
    audio && youtube
      ? 'The audio worker and the YouTube downloader are offline'
      : `The ${audio ? 'audio worker' : 'YouTube downloader'} is offline`;
  return {
    title,
    body: `New songs wait in the queue and continue when ${audio && youtube ? 'they’re' : 'it’s'} back. Songs that are ready still play.`,
    lastSeen: audio && youtube ? null : lastSeen((audio ? health.audio : health.youtube).lastSeenMs),
  };
}

/** Polls worker health while any of the given songs is still in progress; null otherwise. */
export function useWorkersHealth(api: ApiClient, playbacks: Array<Song['playback']>): WorkersHealth | null {
  const [health, setHealth] = useState<WorkersHealth | null>(null);
  const pending = playbacks.some((playback) => ['DOWNLOADING', 'QUEUED', 'RUNNING'].includes(playback));
  useEffect(() => {
    if (!pending) return;
    let active = true;
    const check = () =>
      api.workers().then(
        (next) => active && setHealth(next),
        () => active && setHealth(null),
      );
    void check();
    const timer = window.setInterval(check, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, pending]);
  return pending ? health : null;
}

export function useWorkerWarning(api: ApiClient, playbacks: Array<Song['playback']>): string | null {
  return workerWarning(useWorkersHealth(api, playbacks), playbacks);
}
