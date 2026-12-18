import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ApiClient, PartySnapshot, QueueItem } from '../api';
import { fullOrder, waitingIds, withLocalChanges } from '../stage/stage';
import { Removal } from './removal';

/** After this the server's order is shown again, whatever it is. */
const ORDER_SETTLE_MS = 1_500;

export interface HostQueue {
  /** Puts the waiting songs in this order. */
  reorder: (ids: string[]) => void;
  /** Takes a song out; `undo` brings it back for a few seconds. */
  remove: (item: QueueItem) => void;
  undo: () => void;
  /** The song `undo` brings back. */
  undoable: QueueItem | null;
  /** Sends a removal that still waits, so the queue advances without that song. */
  settle: () => Promise<void>;
  error: string | null;
  clearError: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/**
 * The host's changes to the queue. They show at once, in the snapshot this
 * returns, and reach the server in the background.
 */
export function useHostQueue(
  partyApi: ApiClient,
  partyId: string | null,
  server: PartySnapshot | null,
): { snapshot: PartySnapshot | null; queue: HostQueue } {
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [changes, rerender] = useReducer((value: number) => value + 1, 0);
  const latest = useRef(server);
  latest.current = server;

  const removal = useMemo(
    () =>
      new Removal<QueueItem>(
        (item) => partyApi.removeFromQueue(partyId ?? '', item.id),
        rerender,
        (caught) => setError(`The song could not be removed: ${errorText(caught)}`),
      ),
    [partyApi, partyId],
  );
  // Closing the page, or the party, doesn't cancel a removal.
  useEffect(() => {
    const flush = () => void removal.flush();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [removal]);
  useEffect(() => {
    setOrder(null);
    setError(null);
  }, [partyId]);

  const sending = useRef<{ chain: Promise<void>; waiting: number; timer?: number }>({ chain: Promise.resolve(), waiting: 0 });
  useEffect(() => () => window.clearTimeout(sending.current.timer), []);
  const reorder = useCallback(
    (ids: string[]) => {
      const state = sending.current;
      setOrder(ids);
      setError(null);
      window.clearTimeout(state.timer);
      state.waiting += 1;
      state.chain = state.chain.then(async () => {
        try {
          // Only the last of several quick moves matters.
          if (state.waiting > 1) return;
          const known = waitingIds(latest.current?.queue ?? []).filter((id) => !removal.isGone(id));
          await partyApi.reorderQueue(partyId ?? '', fullOrder(ids.filter((id) => known.includes(id)), known));
          // A newer order is on its way: it decides what is shown.
          if (state.waiting === 1) state.timer = window.setTimeout(() => setOrder(null), ORDER_SETTLE_MS);
        } catch (caught) {
          if (state.waiting === 1) setOrder(null);
          setError(errorText(caught));
        } finally {
          state.waiting -= 1;
        }
      });
    },
    [partyApi, partyId, removal],
  );

  const snapshot = useMemo(
    () => server && { ...server, queue: withLocalChanges(server.queue, order, (id) => removal.hides(id)) },
    // `changes` stands for what the removal hides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [server, order, removal, changes],
  );
  const { undoable } = removal;
  const queue = useMemo<HostQueue>(
    () => ({
      reorder,
      remove: (item) => {
        setError(null);
        void removal.remove(item);
      },
      undo: () => removal.undo(),
      undoable,
      settle: () => removal.flush(),
      error,
      clearError: () => setError(null),
    }),
    [reorder, removal, undoable, error],
  );
  return { snapshot, queue };
}
