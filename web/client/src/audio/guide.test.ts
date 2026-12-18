import { describe, expect, it, vi } from 'vitest';
import { GuideTrack } from './guide';
import type { AudioLike, AudioPlayer, PlayerState } from './player';

class FakeElement extends EventTarget {
  paused = true;
  ended = false;
  currentTime = 0;
  src = '';
  play = vi.fn(async () => {
    this.paused = false;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  load = vi.fn();
  removeAttribute = vi.fn(() => {
    this.src = '';
  });
}

function setup() {
  let listener = () => undefined as void;
  const state = { playing: false } as PlayerState;
  let position = 0;
  let now = 0;
  const main = {
    subscribe: (next: () => void) => {
      listener = next;
      return () => {
        listener = () => undefined;
      };
    },
    getState: () => state,
    currentTime: () => position,
  } as unknown as AudioPlayer;
  const element = new FakeElement();
  const guide = new GuideTrack(main, element as unknown as AudioLike, () => now);
  /** Moves the main player and lets the guide react. */
  const main_ = async (next: { playing?: boolean; at?: number; after?: number }) => {
    if (next.playing !== undefined) state.playing = next.playing;
    if (next.at !== undefined) position = next.at;
    now += next.after ?? 16;
    listener();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { element, guide, main: main_ };
}

describe('GuideTrack', () => {
  it('stays silent until it is wanted, then joins at the song’s position', async () => {
    const { element, guide, main } = setup();
    guide.load('/vocals.wav');
    await main({ playing: true, at: 30 });
    expect(element.play).not.toHaveBeenCalled();
    guide.setEnabled(true);
    expect(element.currentTime).toBe(30);
    expect(element.play).toHaveBeenCalledTimes(1);
  });

  it('pauses with the song and when turned off', async () => {
    const { element, guide, main } = setup();
    guide.load('/vocals.wav');
    guide.setEnabled(true);
    await main({ playing: true, at: 1 });
    expect(element.paused).toBe(false);
    await main({ playing: false });
    expect(element.paused).toBe(true);
    await main({ playing: true, at: 2 });
    guide.setEnabled(false);
    expect(element.paused).toBe(true);
  });

  it('follows a seek and corrects drift, but not again while that settles', async () => {
    const { element, guide, main } = setup();
    guide.load('/vocals.wav');
    guide.setEnabled(true);
    await main({ playing: true, at: 10 });
    element.currentTime = 12;
    await main({ at: 12.05, after: 2000 });
    expect(element.currentTime).toBe(12); // 50 ms is not audible as an echo
    await main({ at: 60 });
    expect(element.currentTime).toBe(60);
    await main({ at: 60.5 });
    expect(element.currentTime).toBe(60);
    await main({ at: 61.5, after: 1100 });
    expect(element.currentTime).toBe(61.5);
  });

  it('does not restart vocals that ended just before the song does', async () => {
    const { element, guide, main } = setup();
    guide.load('/vocals.wav');
    guide.setEnabled(true);
    await main({ playing: true, at: 199 });
    element.currentTime = 199.9;
    element.paused = true;
    element.ended = true;
    await main({ at: 199.95 });
    expect(element.play).toHaveBeenCalledTimes(1);
    await main({ at: 20 });
    expect(element.play).toHaveBeenCalledTimes(2);
  });

  it('reports vocals that cannot be played, and lets go when destroyed', async () => {
    const { element, guide, main } = setup();
    const onError = vi.fn();
    guide.onError = onError;
    guide.load('/vocals.wav');
    element.dispatchEvent(new Event('error'));
    expect(onError).toHaveBeenCalledTimes(1);
    guide.destroy();
    guide.setEnabled(true);
    await main({ playing: true });
    expect(element.play).not.toHaveBeenCalled();
    expect(element.src).toBe('');
  });
});
