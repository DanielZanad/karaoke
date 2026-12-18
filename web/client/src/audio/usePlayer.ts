import { useEffect, useState, useSyncExternalStore } from 'react';
import { AudioPlayer, type PlayerState } from './player';

/** Re-renders with the player's state (every frame while it plays). */
export function usePlayerState(player: AudioPlayer): PlayerState {
  return useSyncExternalStore(player.subscribe, player.getState);
}

/** A player owned by one component, playing `src`; stopped on unmount. */
export function useOwnedPlayer(src: string | null): AudioPlayer {
  const [player] = useState(() => new AudioPlayer());
  useEffect(() => {
    player.load(src);
  }, [player, src]);
  useEffect(() => () => player.load(null), [player]);
  return player;
}
