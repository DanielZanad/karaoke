import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  classifyAcquisitionExit,
  classifyCallbackResponse,
} from './worker-protocol.js';
import { validAcquisitionJob } from './youtube-acquisition.worker.js';

describe('worker callback protocol', () => {
  it('classifies API responses by errorCode', () => {
    expect(classifyCallbackResponse(200, {})).toEqual({ kind: 'ok' });
    for (const errorCode of [
      'STALE_ATTEMPT',
      'TERMINAL_STATE',
      'UNKNOWN_JOB',
      'JOB_MISMATCH',
    ])
      expect(
        classifyCallbackResponse(errorCode === 'UNKNOWN_JOB' ? 404 : 409, {
          errorCode,
        }),
      ).toEqual({ kind: 'obsolete', errorCode });
    expect(
      classifyCallbackResponse(409, {
        errorCode: 'INVALID_OUTPUT',
        message: 'x',
      }).kind,
    ).toBe('rejected');
    expect(
      classifyCallbackResponse(400, { errorCode: 'INVALID_WORKER_STATUS' })
        .kind,
    ).toBe('invalid');
    expect(
      classifyCallbackResponse(401, { errorCode: 'WORKER_UNAUTHORIZED' }).kind,
    ).toBe('retry');
    expect(classifyCallbackResponse(503, null).kind).toBe('retry');
    // A 409 without a known code (e.g. a proxy) must not drop the message.
    expect(classifyCallbackResponse(409, 'conflict').kind).toBe('retry');
  });

  it('distinguishes unavailable videos, download errors and conversion errors', () => {
    const base = { downloaderStderr: '', ffmpegStderr: '' };
    expect(
      classifyAcquisitionExit({
        ...base,
        downloadCode: 1,
        ffmpegCode: 0,
        downloaderStderr: 'ERROR: Private video',
      }).code,
    ).toBe('VIDEO_UNAVAILABLE');
    expect(
      classifyAcquisitionExit({
        ...base,
        downloadCode: 1,
        ffmpegCode: 0,
        downloaderStderr: 'HTTP Error 503',
      }).code,
    ).toBe('YOUTUBE_DOWNLOAD_FAILED');
    expect(
      classifyAcquisitionExit({ ...base, downloadCode: 0, ffmpegCode: 1 }).code,
    ).toBe('AUDIO_CONVERSION_FAILED');
  });

  it('accepts the contract fixture and rejects mismatched storage keys', () => {
    const fixture = JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../../../packages/contracts/fixtures/valid/youtube-acquisition.v1.job.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>;
    expect(validAcquisitionJob(fixture)).toBe(true);
    expect(validAcquisitionJob({ ...fixture, attempt: 2 })).toBe(false);
    expect(validAcquisitionJob({ ...fixture, videoId: 'short' })).toBe(false);
  });
});
