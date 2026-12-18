import { describe, expect, it } from 'vitest';
import { workerWarning, type WorkersHealth } from './workers';

const up = { online: true, waiting: 0, inProgress: 0 };
const down = { online: false, waiting: 1, inProgress: 0 };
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
