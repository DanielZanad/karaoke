import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { LocalFileStorage } from './local-file-storage.js';

describe('LocalFileStorage listing and folder cleanup', () => {
  let root: string;
  let storage: LocalFileStorage;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'karaoke-storage-'));
    storage = new LocalFileStorage(new ConfigService({ STORAGE_ROOT: root }));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('lists files under a prefix with forward-slash keys', async () => {
    await storage.write(
      'processed/song/job/attempt-1/vocals.wav',
      Buffer.from('ab'),
    );
    await storage.write('original/aa/x.wav', Buffer.from('abc'));
    const listed = await storage.list('processed/');
    expect(listed).toEqual([
      {
        key: 'processed/song/job/attempt-1/vocals.wav',
        sizeBytes: 2,
        modifiedAt: expect.any(Date),
      },
    ]);
    await expect(storage.list('missing/')).resolves.toEqual([]);
    await expect(storage.list('../')).rejects.toThrow('Invalid storage key');
  });

  it('removes only empty folders older than the cutoff', async () => {
    const old = new Date('2026-01-01T00:00:00Z');
    const emptyOld = join(root, 'processed/a/job/attempt-1');
    const emptyNew = join(root, 'processed/b/job/attempt-1');
    mkdirSync(emptyOld, { recursive: true });
    mkdirSync(emptyNew, { recursive: true });
    await storage.write(
      'processed/c/job/attempt-1/vocals.wav',
      Buffer.from('x'),
    );
    for (const folder of [
      emptyOld,
      join(root, 'processed/a/job'),
      join(root, 'processed/a'),
      join(root, 'processed/c/job/attempt-1'),
    ])
      utimesSync(folder, old, old);

    await storage.removeEmptyFolders(
      'processed/',
      new Date('2026-06-01T00:00:00Z'),
    );

    expect(existsSync(join(root, 'processed/a'))).toBe(false);
    expect(existsSync(emptyNew)).toBe(true);
    expect(existsSync(join(root, 'processed/c/job/attempt-1/vocals.wav'))).toBe(
      true,
    );
  });
});
