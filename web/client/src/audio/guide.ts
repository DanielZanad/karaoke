/**
 * The guide vocal: the song's separated vocals, played under the instrumental
 * to help the singer. It is a second audio element that follows the main
 * player: same start, stop and position, corrected when the two drift apart.
 */
import type { AudioLike, AudioPlayer } from './player';

/** Further apart than this is heard as an echo. */
const MAX_DRIFT_SECONDS = 0.08;
/** A seek takes a moment, so the next check waits. */
const SETTLE_MS = 1_000;

export class GuideTrack {
  /** Called when the vocals can't be played. */
  onError: (() => void) | null = null;
  private src: string | null = null;
  private enabled = false;
  private starting = false;
  private alignedAt = -Infinity;
  private readonly detach: () => void;

  constructor(
    private readonly main: AudioPlayer,
    private readonly element: AudioLike,
    private readonly now: () => number = () => performance.now(),
  ) {
    element.crossOrigin = 'anonymous';
    element.preload = 'auto';
    const unsubscribe = main.subscribe(this.follow);
    const failed = () => {
      if (this.src) this.onError?.();
    };
    element.addEventListener('error', failed);
    this.detach = () => {
      unsubscribe();
      element.removeEventListener('error', failed);
    };
  }

  get loaded(): boolean {
    return this.src !== null;
  }

  load(src: string): void {
    this.src = src;
    this.element.src = src;
    this.element.load();
    this.follow();
  }

  /** Off pauses the vocals, so a song without a guide costs nothing. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.follow();
  }

  destroy(): void {
    this.detach();
    this.onError = null;
    this.src = null;
    this.element.pause();
    this.element.removeAttribute('src');
    this.element.load();
  }

  private follow = (): void => {
    if (!this.src) return;
    const { element, main } = this;
    if (!this.enabled || !main.getState().playing) {
      if (!element.paused) element.pause();
      return;
    }
    if (element.paused) {
      // The vocals may be a little shorter than the instrumental.
      if (this.starting || element.ended) {
        if (!element.ended || Math.abs(main.currentTime() - element.currentTime) < 1) return;
      }
      this.starting = true;
      this.align();
      element
        .play()
        .catch(() => undefined)
        .finally(() => {
          this.starting = false;
        });
      return;
    }
    if (Math.abs(element.currentTime - main.currentTime()) > MAX_DRIFT_SECONDS && this.now() - this.alignedAt > SETTLE_MS)
      this.align();
  };

  private align(): void {
    this.alignedAt = this.now();
    this.element.currentTime = this.main.currentTime();
  }
}
