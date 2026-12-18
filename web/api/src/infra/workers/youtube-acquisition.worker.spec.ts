import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyCookies, isMissingGroup } from './youtube-acquisition.worker.js';

describe('copyCookies', () => {
  it('gives yt-dlp a private copy, and nothing when there is no file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'cookies-test-'));
    const source = join(folder, 'cookies.txt');
    try {
      expect(await copyCookies('')).toBeNull();
      expect(await copyCookies(source)).toBeNull();
      await writeFile(source, '# Netscape HTTP Cookie File\n');
      const copy = await copyCookies(source);
      expect(copy).not.toBeNull();
      expect(copy).not.toBe(source);
      expect(await readFile(copy!, 'utf8')).toBe(
        '# Netscape HTTP Cookie File\n',
      );
      expect((await stat(copy!)).mode & 0o777).toBe(0o600);
      await rm(copy!);
    } finally {
      await rm(folder, { recursive: true });
    }
  });
});

describe('isMissingGroup', () => {
  it('recognizes the error Redis gives after it lost the consumer group', () => {
    expect(
      isMissingGroup(
        new Error(
          "NOGROUP No such key 'karaoke:youtube:acquisitions:v1' or consumer group 'karaoke-youtube-acquirers'",
        ),
      ),
    ).toBe(true);
    expect(isMissingGroup(new Error('Connection is closed.'))).toBe(false);
    expect(isMissingGroup('NOGROUP')).toBe(false);
  });
});
