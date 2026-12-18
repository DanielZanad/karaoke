import { describe, expect, it } from 'vitest';
import { lastSeen, workerNotice, workerWarning, type WorkersHealth } from './workers';

const up = { online: true, lastSeenMs: 2_000 as number | null, waiting: 0, inProgress: 0 };
const down = { online: false, lastSeenMs: 240_000 as number | null, waiting: 1, inProgress: 0 };
const health = (audio: typeof up, youtube: typeof up): WorkersHealth => ({ audio, youtube });

describe('workerWarning', () => {
  it('says nothing when the needed workers are up or nothing waits', () => {
    expect(workerWarning(health(up, up), ['QUEUED', 'DOWNLOADING'])).toBeNull();
    expect(workerWarning(health(down, down), ['READY', 'FAILED'])).toBeNull();
    expect(workerWarning(null, ['QUEUED'])).toBeNull();
  });

  it('names the worker each waiting song needs', () => {
    expect(workerWarning(health(down, up), ['RUNNING'])).toMatch(/^The audio worker is not running/);
    expect(workerWarning(health(up, down), ['DOWNLOADING'])).toMatch(/^The YouTube downloader is not running/);
    expect(workerWarning(health(down, down), ['DOWNLOADING', 'QUEUED'])).toMatch(
      /^The YouTube downloader and the audio worker are not running/,
    );
  });
});

describe('workerNotice', () => {
  it('shows only while a song waits for a stopped worker', () => {
    expect(workerNotice(null, ['QUEUED'])).toBeNull();
    expect(workerNotice(health(down, down), ['READY'])).toBeNull();
    expect(workerNotice(health(down, up), ['DOWNLOADING'])).toBeNull();
  });

  it('names the worker and when it was last seen', () => {
    expect(workerNotice(health(down, up), ['QUEUED'])).toMatchObject({
      title: 'The audio worker is offline',
      lastSeen: 'last seen 4 min ago',
    });
    expect(workerNotice(health(up, down), ['DOWNLOADING'])?.title).toBe('The YouTube downloader is offline');
    expect(workerNotice(health(down, down), ['DOWNLOADING', 'RUNNING'])).toMatchObject({
      title: 'The audio worker and the YouTube downloader are offline',
      lastSeen: null,
    });
  });

  it('words how long ago', () => {
    expect(lastSeen(null)).toBeNull();
    expect(lastSeen(10_000)).toBe('last seen 1 min ago');
    expect(lastSeen(3 * 3_600_000)).toBe('last seen 3 h ago');
    expect(lastSeen(72 * 3_600_000)).toBe('last seen 3 days ago');
  });
});
