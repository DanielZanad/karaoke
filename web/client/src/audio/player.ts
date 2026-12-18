/**
 * One `<audio>` element with an observable state, so playback can outlive the
 * component that shows it: the open party's instrumental keeps playing while
 * the host moves between pages, and the Playback Bar and the stage both read
 * and control the same player.
 */

export interface PlayerState {
  playing: boolean;
  /** Seconds. */
  position: number;
  duration: number;
  error: string | null;
  src: string | null;
}

export interface PlayerEvents {
  onPlay?: (positionMs: number) => void;
  onPause?: (positionMs: number) => void;
  onSeek?: (positionMs: number) => void;
  onEnded?: () => void;
}

export interface LoadOptions {
  /** Where to start once the audio is ready. */
  startAtMs?: number;
  /** Start playing as soon as the audio can play. */
  autoPlay?: boolean;
}

/** The parts of HTMLAudioElement the player uses (a fake in tests). */
export type AudioLike = Pick<
  HTMLAudioElement,
  'addEventListener' | 'removeEventListener' | 'play' | 'pause' | 'load' | 'removeAttribute' | 'paused' | 'ended' | 'duration'
> & { currentTime: number; src: string; crossOrigin: string | null; preload: HTMLAudioElement['preload'] };

interface Frames {
  request: (callback: () => void) => number;
  cancel: (handle: number) => void;
}

const EMPTY: PlayerState = { playing: false, position: 0, duration: 0, error: null, src: null };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Playback failed';
}

export class AudioPlayer {
  readonly element: AudioLike;
  /** Reports what the listener did, e.g. to the party's playback API. */
  events: PlayerEvents = {};
  private state: PlayerState = EMPTY;
  private readonly listeners = new Set<() => void>();
  private pending: LoadOptions = {};
  private frame = 0;
  private readonly detach: () => void;

  constructor(
    element?: AudioLike,
    private readonly frames: Frames = {
      request: (callback) => requestAnimationFrame(callback),
      cancel: (handle) => cancelAnimationFrame(handle),
    },
  ) {
    this.element = element ?? new Audio();
    // Web Audio outputs silence for cross-origin media without CORS.
    this.element.crossOrigin = 'anonymous';
    this.element.preload = 'auto';
    const el = this.element;
    const handlers: Record<string, () => void> = {
      play: () => {
        this.set({ playing: true });
        this.tick();
        this.events.onPlay?.(this.ms());
      },
      pause: () => {
        this.stopTicking();
        this.set({ playing: false, position: el.currentTime });
        if (!el.ended) this.events.onPause?.(this.ms());
      },
      ended: () => {
        this.stopTicking();
        this.set({ playing: false, position: el.currentTime });
        this.events.onEnded?.();
      },
      loadedmetadata: () => {
        this.set({ duration: el.duration });
        const { startAtMs, autoPlay } = this.pending;
        this.pending = {};
        if (startAtMs) {
          el.currentTime = startAtMs / 1000;
          this.set({ position: el.currentTime });
        }
        if (autoPlay) this.play();
      },
      timeupdate: () => {
        if (!this.state.playing) this.set({ position: el.currentTime });
      },
      error: () => {
        if (this.state.src) this.set({ playing: false, error: 'The instrumental could not be loaded.' });
      },
    };
    for (const [name, handler] of Object.entries(handlers)) el.addEventListener(name, handler);
    this.detach = () => {
      for (const [name, handler] of Object.entries(handlers)) el.removeEventListener(name, handler);
    };
  }

  /** Switches to another file (or none). The state starts over. */
  load(src: string | null, options: LoadOptions = {}): void {
    this.stopTicking();
    this.pending = options;
    this.state = { ...EMPTY, src };
    // Loading stops the old file without a `pause` event, so a switch is
    // never reported as the listener pausing.
    if (src) this.element.src = src;
    else this.element.removeAttribute('src');
    this.element.load();
    this.emit();
  }

  play(): void {
    if (!this.state.src) return;
    this.element.play().catch((caught: unknown) => {
      // Pausing or switching files before the sound starts is no failure.
      if (caught instanceof Error && caught.name === 'AbortError') return;
      this.set({ error: errorText(caught) });
    });
  }

  pause(): void {
    this.element.pause();
  }

  toggle(): void {
    if (this.element.paused) this.play();
    else this.pause();
  }

  /** Jumps to `seconds`, kept inside the song, and reports it. */
  seek(seconds: number): void {
    if (!this.state.src) return;
    const duration = this.state.duration || this.element.duration || seconds;
    this.element.currentTime = Math.min(Math.max(0, seconds), duration);
    this.set({ position: this.element.currentTime });
    this.events.onSeek?.(this.ms());
  }

  /** The exact clock, between two state updates. */
  currentTime(): number {
    return this.element.currentTime;
  }

  getState = (): PlayerState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  destroy(): void {
    this.events = {};
    this.load(null);
    this.detach();
    this.listeners.clear();
  }

  private ms(): number {
    return Math.round(this.element.currentTime * 1000);
  }

  // Read the clock every frame while playing, for smooth lyric timing.
  private tick(): void {
    this.frames.cancel(this.frame);
    const step = () => {
      if (!this.state.playing) return;
      this.set({ position: this.element.currentTime });
      this.frame = this.frames.request(step);
    };
    this.frame = this.frames.request(step);
  }

  private stopTicking(): void {
    this.frames.cancel(this.frame);
  }

  private set(patch: Partial<PlayerState>): void {
    const next = { ...this.state, ...patch };
    if ((Object.keys(patch) as Array<keyof PlayerState>).every((key) => next[key] === this.state[key])) return;
    this.state = next;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
