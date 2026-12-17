import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { buildAudioJob } from './app/songs/audio-job.js';
import {
  parseAcquisitionStatus,
  parseProcessingStatus,
} from './infra/http/worker-status.parsers.js';
import { parseTranscript } from './app/songs/transcript.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;
const root = resolve(import.meta.dirname, '../../../packages/contracts');
const ajv = addFormats(
  new Ajv2020({ allErrors: true, strict: true, strictRequired: false }),
);

function schema(name: string) {
  return ajv.compile(
    JSON.parse(readFileSync(join(root, `${name}.schema.json`), 'utf8')),
  );
}

const validators = {
  'audio-processing.v1': schema('audio-processing.v1'),
  'audio-processing-status.v1': schema('audio-processing-status.v1'),
  'youtube-acquisition.v1': schema('youtube-acquisition.v1'),
  'youtube-acquisition-status.v1': schema('youtube-acquisition-status.v1'),
  'transcript.v1': schema('transcript.v1'),
} as const;

const parsers: Partial<
  Record<keyof typeof validators, (body: unknown) => unknown>
> = {
  'audio-processing-status.v1': parseProcessingStatus,
  'youtube-acquisition-status.v1': parseAcquisitionStatus,
  'transcript.v1': (body) => {
    if (!parseTranscript(body)) throw new Error('invalid transcript');
  },
};

function fixtures(kind: 'valid' | 'invalid') {
  return readdirSync(join(root, 'fixtures', kind)).map((file) => {
    const contract = file
      .split('.')
      .slice(0, 2)
      .join('.') as keyof typeof validators;
    return {
      file,
      contract,
      body: JSON.parse(
        readFileSync(join(root, 'fixtures', kind, file), 'utf8'),
      ) as unknown,
    };
  });
}

describe('worker contracts', () => {
  it.each(fixtures('valid'))(
    '$file matches its schema and the API parser',
    ({ contract, body }) => {
      const validate = validators[contract];
      expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
      if (parsers[contract])
        expect(() => parsers[contract]!(body)).not.toThrow();
    },
  );

  it.each(fixtures('invalid'))(
    '$file is rejected by its schema and the API parser',
    ({ contract, body }) => {
      expect(validators[contract](body)).toBe(false);
      if (parsers[contract]) expect(() => parsers[contract]!(body)).toThrow();
    },
  );

  it('builds audio jobs that match audio-processing.v1', () => {
    const songId = '22222222-2222-4222-8222-222222222222';
    const jobId = '11111111-1111-4111-8111-111111111111';
    const job = buildAudioJob({
      song: { id: songId } as never,
      job: {
        id: jobId,
        songId,
        attempt: 2,
        maxAttempts: 3,
        createdAt: new Date(),
      } as never,
      inputAsset: {
        storageKey: 'original/aa/x.wav',
        checksum: 'a'.repeat(64),
        mimeType: 'audio/wav',
      } as never,
    });
    const validate = validators['audio-processing.v1'];
    expect(validate(job), JSON.stringify(validate.errors)).toBe(true);
  });

  it('builds transcription jobs that match audio-processing.v1', () => {
    const songId = '22222222-2222-4222-8222-222222222222';
    const jobId = '33333333-3333-4333-8333-333333333333';
    const job = buildAudioJob({
      song: { id: songId } as never,
      job: {
        id: jobId,
        songId,
        kind: 'TRANSCRIPTION',
        attempt: 1,
        maxAttempts: 2,
        createdAt: new Date(),
      } as never,
      inputAsset: {
        storageKey: `processed/${songId}/x/attempt-1/vocals.wav`,
        checksum: 'b'.repeat(64),
        mimeType: 'audio/wav',
      } as never,
    });
    expect(job.mode).toBe('transcribe-vocals');
    expect(job.outputs).toEqual([
      {
        role: 'transcript',
        storageKey: `processed/${songId}/${jobId}/attempt-1/transcript.json`,
        format: 'json',
      },
    ]);
    const validate = validators['audio-processing.v1'];
    expect(validate(job), JSON.stringify(validate.errors)).toBe(true);
  });
});
