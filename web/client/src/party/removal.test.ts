import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Removal, UNDO_MS } from './removal';

const a = { id: 'a' };
const b = { id: 'b' };

describe('Removal', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup(send = vi.fn((_item: { id: string }): Promise<unknown> => Promise.resolve())) {
    const onError = vi.fn();
    return { send, onError, removal: new Removal(send, vi.fn(), onError) };
  }

  it('hides the song at once and asks the server after the delay', async () => {
    const { removal, send } = setup();
    await removal.remove(a);
    expect([removal.hides('a'), removal.undoable, send.mock.calls.length]).toEqual([true, a, 0]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(send).toHaveBeenCalledExactlyOnceWith(a);
    // The shown queue may be a moment behind the server.
    expect([removal.hides('a'), removal.isGone('a'), removal.undoable]).toEqual([true, true, null]);
  });

  it('never asks the server after Undo', async () => {
    const { removal, send } = setup();
    await removal.remove(a);
    removal.undo();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect([removal.hides('a'), send.mock.calls.length]).toEqual([false, 0]);
  });

  it('sends the first removal when another song is removed', async () => {
    const { removal, send } = setup();
    await removal.remove(a);
    await removal.remove(b);
    expect(send).toHaveBeenCalledExactlyOnceWith(a);
    expect([removal.hides('a'), removal.undoable]).toEqual([true, b]);
  });

  it('sends once however often it is flushed, and waits for the answer', async () => {
    let answer = () => {};
    const { removal, send } = setup(vi.fn(() => new Promise<void>((resolve) => (answer = resolve))));
    await removal.remove(a);
    const done = vi.fn();
    void removal.flush();
    void removal.flush().then(done);
    removal.undo();
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect([send.mock.calls.length, done.mock.calls.length, removal.hides('a')]).toEqual([1, 0, true]);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
  });

  it('brings the song back when the server refuses', async () => {
    const { removal, onError } = setup(vi.fn(() => Promise.reject(new Error('offline'))));
    await removal.remove(a);
    await removal.flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(removal.hides('a')).toBe(false);
  });
});
