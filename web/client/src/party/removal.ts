/**
 * Removing a song from the queue with time to undo: the song disappears at
 * once, and the server hears about it a few seconds later. One removal waits
 * at a time; another one sends the first.
 */
export const UNDO_MS = 6_000;

interface Pending<T> {
  item: T;
  /** The delay is over and the server was asked: too late to undo. */
  sent: Promise<void> | null;
}

export class Removal<T extends { id: string }> {
  private pending: Pending<T> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Removed on the server; the queue shown here may still list them for a moment. */
  private readonly gone = new Set<string>();

  constructor(
    private readonly send: (item: T) => Promise<unknown>,
    private readonly onChange: () => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** Songs to leave out of the queue. */
  hides(id: string): boolean {
    return this.pending?.item.id === id || this.gone.has(id);
  }

  isGone(id: string): boolean {
    return this.gone.has(id);
  }

  /** The song Undo brings back. */
  get undoable(): T | null {
    return this.pending && !this.pending.sent ? this.pending.item : null;
  }

  async remove(item: T): Promise<void> {
    await this.flush();
    this.pending = { item, sent: null };
    this.timer = setTimeout(() => void this.flush(), UNDO_MS);
    this.onChange();
  }

  undo(): void {
    if (!this.undoable) return;
    clearTimeout(this.timer);
    this.pending = null;
    this.onChange();
  }

  /** Sends the waiting removal now: before the queue advances, or when the page closes. */
  async flush(): Promise<void> {
    const { pending } = this;
    if (!pending) return;
    clearTimeout(this.timer);
    if (!pending.sent) {
      pending.sent = this.send(pending.item)
        .then(() => void this.gone.add(pending.item.id), this.onError)
        .finally(() => {
          if (this.pending === pending) this.pending = null;
          this.onChange();
        });
      this.onChange();
    }
    await pending.sent;
  }
}
