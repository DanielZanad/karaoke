import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Redis } from 'ioredis';
import type { YouTubeAcquisitionJobV1 } from '../../app/songs/song.types.js';
import { PLACEHOLDER_SECRETS } from '../config/env.validation.js';
import { YOUTUBE_ACQUISITIONS_STREAM } from '../queues/redis-stream-youtube-acquisition.queue.js';
import {
  CallbackOutcomeError,
  classifyAcquisitionExit,
  classifyCallbackResponse,
  JobFailure,
  parseStreamFields,
  ytDlpArguments,
} from './worker-protocol.js';

/**
 * Allowlisted YouTube acquisition worker. Consumes youtube-acquisition v1 jobs
 * from a Redis Stream consumer group, downloads audio with yt-dlp, converts it
 * to FLAC with FFmpeg, and reports youtube-acquisition-status v1 callbacks.
 *
 * Delivery: a message is acknowledged only once its outcome is recorded by the
 * API (or the API says it is obsolete). Messages left pending by a crashed
 * consumer are reclaimed with XAUTOCLAIM.
 */

const GROUP = 'karaoke-youtube-acquirers';
const STREAM = YOUTUBE_ACQUISITIONS_STREAM;

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  return value;
}

const config = {
  maxAudioBytes: positiveInt('MAX_YOUTUBE_AUDIO_BYTES', 104_857_600),
  maxSourceBytes: positiveInt('MAX_YOUTUBE_SOURCE_BYTES', 524_288_000),
  timeoutMs: positiveInt('YOUTUBE_ACQUISITION_TIMEOUT_MS', 1_200_000),
  heartbeatMs: positiveInt('WORKER_HEARTBEAT_MS', 60_000),
  storageRoot: resolve(process.env.STORAGE_ROOT ?? '/app/storage'),
  apiUrl: (process.env.API_INTERNAL_URL ?? 'http://api:3000').replace(
    /\/$/,
    '',
  ),
  token: process.env.WORKER_CALLBACK_TOKEN ?? '',
  ytDlp: process.env.YOUTUBE_DLP_BIN ?? 'yt-dlp',
  ffmpeg: process.env.FFMPEG_BIN ?? 'ffmpeg',
  /** Optional; read for every job, so adding the file needs no restart. */
  cookiesFile: process.env.YOUTUBE_COOKIES_FILE ?? '',
};
/** Entries idle longer than a job can take belong to a dead consumer. */
const CLAIM_IDLE_MS = config.timeoutMs + 5 * 60_000;

interface StreamEntry {
  id: string;
  fields: string[];
}

export function validAcquisitionJob(
  value: unknown,
): value is YouTubeAcquisitionJobV1 {
  if (!value || typeof value !== 'object') return false;
  const job = value as Partial<YouTubeAcquisitionJobV1>;
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return (
    job.contractVersion === 1 &&
    typeof job.acquisitionJobId === 'string' &&
    uuid.test(job.acquisitionJobId) &&
    typeof job.songId === 'string' &&
    uuid.test(job.songId) &&
    typeof job.videoId === 'string' &&
    /^[A-Za-z0-9_-]{11}$/.test(job.videoId) &&
    Number.isSafeInteger(job.attempt) &&
    Number.isSafeInteger(job.maxAttempts) &&
    Number(job.attempt) > 0 &&
    Number(job.maxAttempts) >= Number(job.attempt) &&
    job.storageKey ===
      `original/youtube/${job.videoId}/attempt-${job.attempt}/source.flac`
  );
}

async function callback(
  jobId: string,
  body: Record<string, unknown>,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(
      `${config.apiUrl}/songs/acquisitions/${jobId}/status`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ contractVersion: 1, ...body }),
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch (error) {
    throw new CallbackOutcomeError({
      kind: 'retry',
      message: `API unreachable: ${String(error)}`,
    });
  }
  const outcome = classifyCallbackResponse(
    response.status,
    await response.json().catch(() => null),
  );
  if (outcome.kind !== 'ok') throw new CallbackOutcomeError(outcome);
}

function resolveStorageKey(key: string): string {
  if (
    !key ||
    isAbsolute(key) ||
    key.includes('\\') ||
    key.split('/').includes('..')
  )
    throw new JobFailure(
      'INVALID_JOB',
      'Invalid storage key in acquisition job',
    );
  const destination = resolve(config.storageRoot, key);
  if (!destination.startsWith(`${config.storageRoot}${sep}`))
    throw new JobFailure(
      'INVALID_JOB',
      'Acquisition output path is outside storage root',
    );
  return destination;
}

function captureStderr(stream: NodeJS.ReadableStream): () => string {
  let content = '';
  stream.on('data', (chunk: Buffer | string) => {
    content = `${content}${chunk.toString()}`.slice(-8000);
  });
  return () => content.trim();
}

function waitForClose(child: ReturnType<typeof spawn>) {
  return new Promise<{ code: number | null }>((resolveClose, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolveClose({ code }));
  });
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function limiter(
  max: number,
  failure: () => JobFailure,
  onChunk?: (chunk: Buffer) => void,
) {
  let total = 0;
  const transform = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (total > max) return done(failure());
      onChunk?.(chunk);
      done(null, chunk);
    },
  });
  return { transform, size: () => total };
}

/**
 * A private copy of the operator's cookies file, or null without one. yt-dlp
 * writes to the file it is given, and the original is mounted read-only.
 */
export async function copyCookies(source: string): Promise<string | null> {
  if (!source) return null;
  const copy = join(tmpdir(), `youtube-cookies-${randomUUID()}.txt`);
  try {
    const content = await readFile(source);
    await writeFile(copy, content, { mode: 0o600, flag: 'wx' });
    return copy;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.error(`Cannot use the YouTube cookies file: ${String(error)}`);
    await rm(copy, { force: true });
    return null;
  }
}

async function acquireAudio(job: YouTubeAcquisitionJobV1, signal: AbortSignal) {
  const destination = resolveStorageKey(job.storageKey);
  const temporary = `${destination}.partial-${randomUUID()}`;
  try {
    await mkdir(dirname(destination), { recursive: true });
  } catch (error) {
    throw new JobFailure(
      'OUTPUT_STORAGE_FAILED',
      `Cannot create output directory: ${String(error)}`,
    );
  }

  const cookies = await copyCookies(config.cookiesFile);
  const downloader = spawn(config.ytDlp, ytDlpArguments(job.videoId, cookies), {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ffmpeg = spawn(
    config.ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-vn',
      '-map',
      '0:a:0',
      '-c:a',
      'flac',
      // Stop just past the limit; the size check below then rejects it.
      '-fs',
      String(config.maxAudioBytes + 1),
      '-f',
      'flac',
      // Written straight to a seekable file (not a pipe) so FFmpeg can fill
      // in the FLAC header's total length when it finishes; downstream
      // validation reads the duration from it.
      '-n',
      temporary,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  const downloaderError = captureStderr(downloader.stderr!);
  const ffmpegError = captureStderr(ffmpeg.stderr!);
  const downloaderClosed = waitForClose(downloader);
  const ffmpegClosed = waitForClose(ffmpeg);
  const kill = () => {
    downloader.kill('SIGKILL');
    ffmpeg.kill('SIGKILL');
  };

  const source = limiter(
    config.maxSourceBytes,
    () =>
      new JobFailure(
        'SOURCE_TOO_LARGE',
        'Downloaded media exceeds MAX_YOUTUBE_SOURCE_BYTES',
      ),
  );
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, config.timeoutMs);
  timer.unref();
  signal.addEventListener('abort', kill, { once: true });

  try {
    try {
      await pipeline(downloader.stdout!, source.transform, ffmpeg.stdin!);
    } catch (error) {
      if (error instanceof JobFailure) throw error;
      // Pipe errors (EPIPE etc.) are explained by the exit codes below.
    }
    const [downloadExit, ffmpegExit] = await Promise.all([
      downloaderClosed,
      ffmpegClosed,
    ]);
    signal.throwIfAborted();
    if (timedOut)
      throw new JobFailure(
        'ACQUISITION_TIMEOUT',
        `Acquisition exceeded ${config.timeoutMs} ms`,
      );
    const sizeBytes = await stat(temporary).then(
      (stats) => stats.size,
      () => 0,
    );
    // Checked before exit codes: hitting `-fs` stops FFmpeg, which then
    // breaks the downloader's pipe and makes it exit non-zero.
    if (sizeBytes > config.maxAudioBytes)
      throw new JobFailure(
        'AUDIO_TOO_LARGE',
        'Acquired audio exceeds MAX_YOUTUBE_AUDIO_BYTES',
      );
    if (downloadExit.code !== 0 || ffmpegExit.code !== 0)
      throw classifyAcquisitionExit({
        downloadCode: downloadExit.code,
        ffmpegCode: ffmpegExit.code,
        downloaderStderr: downloaderError(),
        ffmpegStderr: ffmpegError(),
      });
    if (sizeBytes < 1)
      throw new JobFailure('NO_AUDIO', 'No audio was produced for this video');
    const checksum = await sha256File(temporary);
    try {
      await chmod(temporary, 0o600);
      await rename(temporary, destination);
    } catch (error) {
      throw new JobFailure(
        'OUTPUT_STORAGE_FAILED',
        `Cannot store acquired audio: ${String(error)}`,
      );
    }
    return { storageKey: job.storageKey, sizeBytes, checksum };
  } catch (error) {
    kill();
    await Promise.allSettled([downloaderClosed, ffmpegClosed]);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', kill);
    await rm(temporary, { force: true });
    if (cookies) await rm(cookies, { force: true });
  }
}

/** Processes one entry. Returns true when the entry may be acknowledged. */
async function handleEntry(
  entry: StreamEntry,
  shutdown: AbortSignal,
): Promise<boolean> {
  const fields = parseStreamFields(entry.fields);
  let payload: unknown;
  try {
    payload = JSON.parse(fields.payload ?? '');
  } catch {
    payload = null;
  }
  if (!validAcquisitionJob(payload)) {
    const partial = (payload ?? {}) as Partial<YouTubeAcquisitionJobV1>;
    console.error(`Invalid acquisition contract in stream entry ${entry.id}`);
    // Tell the API when the job is identifiable, so it does not wait for a stall.
    if (
      typeof partial.acquisitionJobId === 'string' &&
      Number.isSafeInteger(partial.attempt)
    )
      await callback(partial.acquisitionJobId, {
        attempt: partial.attempt,
        status: 'FAILED',
        progress: 0,
        errorCode: 'INVALID_JOB',
        errorMessage: 'Acquisition job does not match youtube-acquisition v1',
      }).catch((error: unknown) =>
        console.error('Could not report invalid job:', error),
      );
    return true;
  }
  const job = payload;
  const jobAbort = new AbortController();
  const onShutdown = () => jobAbort.abort(shutdown.reason);
  shutdown.addEventListener('abort', onShutdown, { once: true });
  let progress = 5;
  let heartbeat: NodeJS.Timeout | undefined;

  try {
    await callback(job.acquisitionJobId, {
      attempt: job.attempt,
      status: 'RUNNING',
      progress,
      videoId: job.videoId,
    });
    heartbeat = setInterval(() => {
      progress = Math.min(90, progress + 5);
      callback(job.acquisitionJobId, {
        attempt: job.attempt,
        status: 'RUNNING',
        progress,
        videoId: job.videoId,
      }).catch((error: unknown) => {
        if (
          error instanceof CallbackOutcomeError &&
          error.outcome.kind === 'obsolete'
        )
          jobAbort.abort(error);
      });
    }, config.heartbeatMs);
    const output = await acquireAudio(job, jobAbort.signal);
    clearInterval(heartbeat);
    try {
      await callback(job.acquisitionJobId, {
        attempt: job.attempt,
        status: 'SUCCEEDED',
        progress: 100,
        output: { ...output, mimeType: 'audio/flac' },
      });
    } catch (error) {
      if (
        error instanceof CallbackOutcomeError &&
        error.outcome.kind === 'rejected'
      )
        throw new JobFailure('INVALID_OUTPUT', error.outcome.message);
      throw error;
    }
    console.info(
      `Acquisition ${job.acquisitionJobId} attempt ${job.attempt} completed`,
    );
    return true;
  } catch (error) {
    clearInterval(heartbeat);
    if (shutdown.aborted) {
      console.warn(
        `Acquisition ${job.acquisitionJobId} interrupted by shutdown; left pending`,
      );
      return false;
    }
    const outcome =
      error instanceof CallbackOutcomeError
        ? error.outcome
        : jobAbort.signal.reason instanceof CallbackOutcomeError
          ? jobAbort.signal.reason.outcome
          : null;
    if (outcome?.kind === 'obsolete') {
      console.warn(
        `Acquisition ${job.acquisitionJobId} is obsolete (${outcome.errorCode}); acknowledged`,
      );
      return true;
    }
    if (outcome?.kind === 'invalid') {
      console.error(
        `API rejected callback for ${job.acquisitionJobId}: ${outcome.message}`,
      );
      return true;
    }
    if (outcome?.kind === 'retry') {
      console.error(
        `Acquisition ${job.acquisitionJobId} left pending: ${outcome.message}`,
      );
      return false;
    }
    const failure =
      error instanceof JobFailure
        ? error
        : new JobFailure(
            'YOUTUBE_DOWNLOAD_FAILED',
            error instanceof Error ? error.message : String(error),
          );
    console.error(
      `Acquisition ${job.acquisitionJobId} failed: ${failure.code} ${failure.message}`,
    );
    try {
      await callback(job.acquisitionJobId, {
        attempt: job.attempt,
        status: 'FAILED',
        progress,
        errorCode: failure.code,
        errorMessage: failure.message.slice(0, 2000) || failure.code,
      });
      return true;
    } catch (callbackError) {
      if (
        callbackError instanceof CallbackOutcomeError &&
        callbackError.outcome.kind !== 'retry'
      )
        return true;
      console.error(
        `FAILED callback for ${job.acquisitionJobId} did not reach the API; left pending`,
      );
      return false;
    }
  } finally {
    shutdown.removeEventListener('abort', onShutdown);
  }
}

export function isMissingGroup(error: unknown): boolean {
  return error instanceof Error && error.message.includes('NOGROUP');
}

async function ensureGroup(redis: Redis): Promise<void> {
  try {
    await redis.xgroup('CREATE', STREAM, GROUP, '0-0', 'MKSTREAM');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('BUSYGROUP'))
      throw error;
  }
}

type XReadReply = Array<[string, Array<[string, string[]]>]> | null;

function entriesOf(
  reply: Array<[string, string[]] | null> | undefined,
): StreamEntry[] {
  // Deleted (trimmed) entries come back as null field lists.
  return (reply ?? [])
    .filter(
      (item): item is [string, string[]] =>
        Array.isArray(item) && Array.isArray(item[1]),
    )
    .map(([id, fields]) => ({ id, fields }));
}

async function nextEntry(
  redis: Redis,
  consumer: string,
  retryPending: boolean,
) {
  if (retryPending) {
    const own = (await redis.call(
      'XREADGROUP',
      'GROUP',
      GROUP,
      consumer,
      'COUNT',
      '1',
      'STREAMS',
      STREAM,
      '0',
    )) as XReadReply;
    const entries = entriesOf(own?.[0]?.[1]);
    if (entries.length) return entries[0];
  }
  const claimed = (await redis.call(
    'XAUTOCLAIM',
    STREAM,
    GROUP,
    consumer,
    String(CLAIM_IDLE_MS),
    '0-0',
    'COUNT',
    '1',
  )) as [string, Array<[string, string[]] | null>];
  const reclaimed = entriesOf(claimed?.[1]);
  if (reclaimed.length) {
    console.warn(`Reclaimed stale acquisition entry ${reclaimed[0].id}`);
    return reclaimed[0];
  }
  const fresh = (await redis.call(
    'XREADGROUP',
    'GROUP',
    GROUP,
    consumer,
    'COUNT',
    '1',
    'BLOCK',
    '5000',
    'STREAMS',
    STREAM,
    '>',
  )) as XReadReply;
  return entriesOf(fresh?.[0]?.[1])[0] ?? null;
}

/** Removes `.partial-*` files left behind by a crash, older than an hour. */
async function sweepPartials(directory: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(directory, name);
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) await sweepPartials(path);
    else if (
      name.includes('.partial-') &&
      Date.now() - info.mtimeMs > 3_600_000
    )
      await rm(path, { force: true });
  }
}

async function main(): Promise<void> {
  if (config.token.length < 32 || PLACEHOLDER_SECRETS.has(config.token))
    throw new Error(
      'WORKER_CALLBACK_TOKEN must be a random secret of at least 32 characters',
    );
  const redis = new Redis({
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    username: process.env.REDIS_USERNAME || undefined,
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: 2,
    connectTimeout: 5_000,
  });
  const consumer =
    process.env.YOUTUBE_ACQUISITION_CONSUMER ?? `acquirer-${hostname()}`;
  const shutdown = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => shutdown.abort(new Error(signal)));

  await sweepPartials(join(config.storageRoot, 'original', 'youtube'));
  await ensureGroup(redis);
  console.info(
    `YouTube acquisition worker listening on ${STREAM} as ${consumer}`,
  );
  let backoffMs = 0;
  while (!shutdown.signal.aborted) {
    try {
      if (backoffMs)
        await new Promise((resolveDelay) =>
          setTimeout(resolveDelay, backoffMs),
        );
      // After a failed delivery, wait before retrying our own pending entries.
      const entry = await nextEntry(redis, consumer, backoffMs === 0);
      if (!entry) {
        backoffMs = 0;
        continue;
      }
      if (await handleEntry(entry, shutdown.signal)) {
        await redis.xack(STREAM, GROUP, entry.id);
        backoffMs = 0;
      } else if (!shutdown.signal.aborted) {
        backoffMs = Math.min(60_000, Math.max(2_000, backoffMs * 2));
      }
    } catch (error) {
      // Redis lost its data (emptied or replaced) while we ran: recreate the
      // group; the API re-sends the lost jobs.
      if (isMissingGroup(error)) {
        console.warn('Acquisition consumer group is missing; recreating it');
        try {
          await ensureGroup(redis);
          backoffMs = 0;
          continue;
        } catch (recreateError) {
          error = recreateError;
        }
      }
      console.error('YouTube acquisition worker loop failed:', error);
      backoffMs = Math.min(60_000, Math.max(2_000, backoffMs * 2));
    }
  }
  await redis.quit();
}

if (process.argv[1]?.endsWith('youtube-acquisition.worker.js')) await main();
