import { describe, expect, it, vi } from 'vitest';
import { AudioPlayer, type AudioLike } from './player';

/** Just enough of an <audio> element: events, play/pause and a clock. */
class FakeAudio extends EventTarget {
  paused = true;
  ended = false;
  duration = Number.NaN;
  currentTime = 0;
  src = '';
  crossOrigin: string | null = null;
  preload: HTMLAudioElement['preload'] = '';
  playError: Error | null = null;
  play = vi.fn(async () => {
    if (this.playError) throw this.playError;
    this.paused = false;
    this.fire('play');
  });
  pause = vi.fn(() => {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  });
  // Like the browser's load algorithm: stops without a `pause` event.
  load = vi.fn(() => {
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
  });
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = '';
  });
  fire(name: string) {
    this.dispatchEvent(new Event(name));
  }
  ready(duration: number) {
    this.duration = duration;
    this.fire('loadedmetadata');
  }
}

function setup() {
  const audio = new FakeAudio();
  const frames: Array<() => void> = [];
  const player = new AudioPlayer(audio as unknown as AudioLike, {
    request: (callback) => frames.push(callback),
    cancel: () => undefined,
  });
  const events = { onPlay: vi.fn(), onPause: vi.fn(), onSeek: vi.fn(), onEnded: vi.fn() };
  player.events = events;
  return { audio, player, events, frames };
}

describe('AudioPlayer', () => {
  it('starts where the party is and plays when asked to', async () => {
    const { audio, player, events } = setup();
    player.load('/a.flac', { startAtMs: 12_500, autoPlay: true });
    expect(audio.src).toBe('/a.flac');
    expect(audio.crossOrigin).toBe('anonymous');
    audio.ready(200);
    await Promise.resolve();
    expect(audio.currentTime).toBe(12.5);
    expect(player.getState()).toMatchObject({ playing: true, duration: 200, position: 12.5 });
    expect(events.onPlay).toHaveBeenCalledWith(12_500);
  });

  it('reports pause, seek and end, but not the pause at the end', () => {
    const { audio, player, events } = setup();
    player.load('/a.flac');
    audio.ready(100);
    player.toggle();
    audio.currentTime = 30;
    player.toggle();
    expect(events.onPause).toHaveBeenCalledWith(30_000);

    player.seek(500);
    expect(audio.currentTime).toBe(100);
    player.seek(-3);
    expect(player.getState().position).toBe(0);
    expect(events.onSeek).toHaveBeenLastCalledWith(0);

    player.play();
    audio.ended = true;
    audio.paused = true;
    audio.fire('pause');
    audio.fire('ended');
    expect(events.onPause).toHaveBeenCalledTimes(1);
    expect(events.onEnded).toHaveBeenCalledOnce();
    expect(player.getState().playing).toBe(false);
  });

  it('follows the clock every frame while playing', () => {
    const { audio, player, frames } = setup();
    player.load('/a.flac');
    audio.ready(100);
    const seen = vi.fn();
    player.subscribe(seen);
    player.play();
    audio.currentTime = 1.25;
    frames.shift()?.();
    expect(player.getState().position).toBe(1.25);
    expect(seen).toHaveBeenCalled();
    // An unchanged state notifies nobody.
    seen.mockClear();
    frames.shift()?.();
    expect(seen).not.toHaveBeenCalled();
  });

  it('does not call an interrupted start a failure', async () => {
    const { audio, player } = setup();
    player.load('/a.flac');
    audio.playError = Object.assign(new Error('interrupted by a new load request'), { name: 'AbortError' });
    player.play();
    await Promise.resolve();
    await Promise.resolve();
    expect(player.getState().error).toBeNull();
  });

  it('shows why playback failed, and forgets it on the next song', async () => {
    const { audio, player } = setup();
    player.load('/a.flac');
    audio.playError = new Error('NotAllowedError: play() needs a click');
    player.play();
    await Promise.resolve();
    await Promise.resolve();
    expect(player.getState().error).toMatch(/needs a click/);
    audio.fire('error');
    expect(player.getState().error).toBe('The instrumental could not be loaded.');
    player.load('/b.flac');
    expect(player.getState()).toMatchObject({ error: null, src: '/b.flac', position: 0 });
  });

  it('does nothing without a song, and stops for good when destroyed', () => {
    const { audio, player, events } = setup();
    player.play();
    player.seek(10);
    expect(audio.play).not.toHaveBeenCalled();
    expect(events.onSeek).not.toHaveBeenCalled();

    player.load('/a.flac');
    player.play();
    player.destroy();
    expect(audio.removeAttribute).toHaveBeenCalledWith('src');
    expect(events.onPause).not.toHaveBeenCalled();
    audio.fire('play');
    expect(player.getState().playing).toBe(false);
  });
});
