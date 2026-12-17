import {
  ALLOWED_CHANNEL,
  makeSongs,
} from '../../app/songs/song.test-support.js';
import { songDto } from './songs.controller.js';

const VIDEO = 'abcdefghijk';

describe('songDto playback state', () => {
  it('reports DOWNLOADING while a YouTube acquisition runs and FAILED when it fails', async () => {
    const env = makeSongs();
    env.videos.video = {
      provider: 'youtube',
      providerId: VIDEO,
      providerAccountId: ALLOWED_CHANNEL,
      title: 'Owned song',
      artist: 'Owner',
      durationMs: 180_000,
      thumbnailUrl: null,
      sourceUrl: `https://www.youtube.com/watch?v=${VIDEO}`,
    };
    const { song, job } = await env.acquisitions.acquire(null, VIDEO, true);
    const queued = songDto(await env.songs.getSong(song.id));
    expect(queued.playback).toBe('DOWNLOADING');
    expect(queued.acquisition).toMatchObject({ id: job.id, status: 'QUEUED' });

    await env.acquisitions.handleWorkerStatus(job.id, {
      status: 'FAILED',
      attempt: 1,
      errorCode: 'VIDEO_UNAVAILABLE',
      errorMessage: 'gone',
    });
    const failed = songDto(await env.songs.getSong(song.id));
    expect(failed.playback).toBe('FAILED');
    expect(failed.acquisition).toMatchObject({
      status: 'FAILED',
      errorCode: 'VIDEO_UNAVAILABLE',
    });
  });

  it('keeps upload songs on their processing job state', async () => {
    const env = makeSongs();
    const { song } = await env.upload();
    const dto = songDto(await env.songs.getSong(song.id));
    expect(dto.playback).toBe('QUEUED');
    expect(dto.acquisition).toBeNull();
  });
});
