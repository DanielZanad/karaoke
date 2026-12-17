import { ValidationError } from '../../app/shared/application.errors.js';
import type { AcquisitionWorkerStatus } from '../../app/songs/acquisition.use-cases.js';
import type { WorkerStatus } from '../../app/songs/processing.use-cases.js';

/**
 * Strict parsers for the v1 worker status callbacks described by
 * packages/contracts/*-status.v1.schema.json. Unknown fields are rejected so
 * contract drift is caught at the boundary.
 */
type Body = Record<string, unknown>;

function fail(message: string): never {
  throw new ValidationError(message, 'INVALID_WORKER_STATUS');
}

function isObject(value: unknown): value is Body {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Body, allowed: string[], label: string): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) fail(`${label} has unsupported field "${key}"`);
}

function common(body: unknown): {
  body: Body;
  attempt: number;
  progress: number;
} {
  if (!isObject(body) || body.contractVersion !== 1)
    fail('Unsupported worker status contract');
  if (!Number.isSafeInteger(body.attempt) || (body.attempt as number) < 1)
    fail('attempt must be a positive integer');
  if (
    !Number.isInteger(body.progress) ||
    (body.progress as number) < 0 ||
    (body.progress as number) > 100
  )
    fail('progress must be an integer between 0 and 100');
  return {
    body,
    attempt: body.attempt as number,
    progress: body.progress as number,
  };
}

function failure(body: Body): { errorCode: string; errorMessage: string } {
  if (
    typeof body.errorCode !== 'string' ||
    !/^[A-Z0-9_]{1,100}$/.test(body.errorCode) ||
    typeof body.errorMessage !== 'string' ||
    !body.errorMessage ||
    body.errorMessage.length > 2000
  )
    fail('Failed status must include an error code and message');
  return { errorCode: body.errorCode, errorMessage: body.errorMessage };
}

const CHECKSUM = /^[a-f0-9]{64}$/;

export function parseProcessingStatus(raw: unknown): WorkerStatus {
  const { body, attempt, progress } = common(raw);
  onlyKeys(
    body,
    [
      'contractVersion',
      'attempt',
      'status',
      'progress',
      'errorCode',
      'errorMessage',
      'outputs',
    ],
    'status',
  );
  switch (body.status) {
    case 'RUNNING':
      return { status: 'RUNNING', attempt, progress };
    case 'FAILED':
      return { status: 'FAILED', attempt, ...failure(body) };
    case 'SUCCEEDED': {
      if (!Array.isArray(body.outputs))
        fail('Successful status must include outputs');
      const outputs = body.outputs.map((output: unknown) => {
        if (!isObject(output)) fail('Worker output metadata is invalid');
        onlyKeys(
          output,
          ['role', 'storageKey', 'mimeType', 'sizeBytes', 'checksum'],
          'output',
        );
        if (
          (output.role !== 'INSTRUMENTAL' &&
            output.role !== 'VOCALS' &&
            output.role !== 'TRANSCRIPT') ||
          typeof output.storageKey !== 'string' ||
          !output.storageKey ||
          output.mimeType !==
            (output.role === 'TRANSCRIPT' ? 'application/json' : 'audio/wav') ||
          !Number.isSafeInteger(output.sizeBytes) ||
          (output.sizeBytes as number) < 1 ||
          typeof output.checksum !== 'string' ||
          !CHECKSUM.test(output.checksum)
        )
          fail('Worker output metadata is invalid');
        return {
          role: output.role as 'INSTRUMENTAL' | 'VOCALS' | 'TRANSCRIPT',
          storageKey: output.storageKey,
          mimeType: output.mimeType as string,
          sizeBytes: output.sizeBytes as number,
          checksum: output.checksum,
        };
      });
      return { status: 'SUCCEEDED', attempt, outputs };
    }
    default:
      fail('Unsupported worker status');
  }
}

export function parseAcquisitionStatus(raw: unknown): AcquisitionWorkerStatus {
  const { body, attempt, progress } = common(raw);
  onlyKeys(
    body,
    [
      'contractVersion',
      'attempt',
      'status',
      'progress',
      'videoId',
      'errorCode',
      'errorMessage',
      'output',
    ],
    'status',
  );
  switch (body.status) {
    case 'RUNNING':
      if (body.videoId !== undefined && typeof body.videoId !== 'string')
        fail('videoId must be a string');
      return {
        status: 'RUNNING',
        attempt,
        progress,
        ...(body.videoId === undefined
          ? {}
          : { videoId: body.videoId as string }),
      };
    case 'FAILED':
      return { status: 'FAILED', attempt, ...failure(body) };
    case 'SUCCEEDED': {
      const output = body.output;
      if (!isObject(output))
        fail('Successful status must include output metadata');
      onlyKeys(
        output,
        ['storageKey', 'mimeType', 'sizeBytes', 'checksum'],
        'output',
      );
      if (
        typeof output.storageKey !== 'string' ||
        output.mimeType !== 'audio/flac' ||
        !Number.isSafeInteger(output.sizeBytes) ||
        (output.sizeBytes as number) < 1 ||
        typeof output.checksum !== 'string' ||
        !CHECKSUM.test(output.checksum)
      )
        fail('Acquired audio output metadata is invalid');
      return {
        status: 'SUCCEEDED',
        attempt,
        output: {
          storageKey: output.storageKey,
          mimeType: 'audio/flac',
          sizeBytes: output.sizeBytes as number,
          checksum: output.checksum,
        },
      };
    }
    default:
      fail('Unsupported acquisition status');
  }
}
