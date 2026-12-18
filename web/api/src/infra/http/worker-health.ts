import type { Redis } from 'ioredis';
import { AUDIO_JOBS_STREAM } from '../queues/redis-stream-audio-queue.js';
import { YOUTUBE_ACQUISITIONS_STREAM } from '../queues/redis-stream-youtube-acquisition.queue.js';

/** Consumer groups the workers read (see workers/audio and the acquirer). */
export const WORKER_GROUPS = {
  audio: { stream: AUDIO_JOBS_STREAM, group: 'karaoke-audio-workers' },
  youtube: {
    stream: YOUTUBE_ACQUISITIONS_STREAM,
    group: 'karaoke-youtube-acquirers',
  },
} as const;

/**
 * Workers poll every 5 s and refresh the entry they are working on at least
 * every heartbeat (60 s by default), so a consumer silent for longer than
 * this has stopped.
 */
export const WORKER_ONLINE_WITHIN_MS = 180_000;

export interface WorkerHealth {
  /** A consumer talked to Redis within WORKER_ONLINE_WITHIN_MS. */
  online: boolean;
  consumers: number;
  /** Milliseconds since the most recently active consumer was seen. */
  lastSeenMs: number | null;
  /** Jobs delivered to a worker and not yet finished. */
  inProgress: number;
  /** Jobs on the queue no worker has picked up yet (null if unknown). */
  waiting: number | null;
}

/** Redis replies field/value lists as flat arrays; turns one into a record. */
function record(reply: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(reply)) return out;
  for (let index = 0; index + 1 < reply.length; index += 2)
    out[String(reply[index])] = reply[index + 1];
  return out;
}

const count = (value: unknown): number | null =>
  value === null || value === undefined || Number.isNaN(Number(value))
    ? null
    : Number(value);

/** Summarizes `XINFO GROUPS` and `XINFO CONSUMERS` replies for one group. */
export function summarizeWorkerGroup(
  group: string,
  groupsReply: unknown,
  consumersReply: unknown,
): WorkerHealth {
  const info = (Array.isArray(groupsReply) ? groupsReply : [])
    .map(record)
    .find((entry) => entry.name === group);
  const idles = (Array.isArray(consumersReply) ? consumersReply : [])
    .map(record)
    .map((consumer) => count(consumer.idle))
    .filter((idle): idle is number => idle !== null);
  const lastSeenMs = idles.length ? Math.min(...idles) : null;
  return {
    online: lastSeenMs !== null && lastSeenMs <= WORKER_ONLINE_WITHIN_MS,
    consumers: idles.length,
    lastSeenMs,
    inProgress: count(info?.pending) ?? 0,
    waiting: info ? count(info.lag) : null,
  };
}

/** Reads one worker group; a missing stream or group means no worker yet. */
export async function readWorkerHealth(
  redis: Redis,
  target: { stream: string; group: string },
): Promise<WorkerHealth> {
  let groups: unknown = [];
  let consumers: unknown = [];
  try {
    groups = await redis.call('XINFO', 'GROUPS', target.stream);
    consumers = await redis.call(
      'XINFO',
      'CONSUMERS',
      target.stream,
      target.group,
    );
  } catch (error) {
    // "no such key" / "NOGROUP": nothing has been queued or no worker
    // ever started. Anything else (Redis down) is the caller's problem.
    if (!/no such key|NOGROUP/i.test(String(error))) throw error;
  }
  return summarizeWorkerGroup(target.group, groups, consumers);
}
