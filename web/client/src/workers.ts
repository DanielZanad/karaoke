import { useEffect, useState } from 'react';
import type { ApiClient, Song } from './api';

export interface WorkerHealth {
  online: boolean;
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

/** Polls worker health while any of the given songs is still in progress. */
export function useWorkerWarning(api: ApiClient, playbacks: Array<Song['playback']>): string | null {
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
  return pending ? workerWarning(health, playbacks) : null;
}
