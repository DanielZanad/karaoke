import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api';
import { AudioPlayer } from '../audio/player';

export type AudioRole = 'original' | 'instrumental' | 'vocals';
export const AUDIO_LABEL: Record<AudioRole, string> = {
  original: 'Full song',
  instrumental: 'Instrumental',
  vocals: 'Vocals',
};
export const RATES = [0.5, 0.75, 1] as const;

export interface EditorAudio {
  player: AudioPlayer;
  role: AudioRole;
  setRole: (role: AudioRole) => void;
  /** Files this song turned out not to have. */
  missing: ReadonlySet<AudioRole>;
  rate: number;
  setRate: (rate: number) => void;
}

/**
 * The audio to time lines against. Timing is easiest by the voice, so it starts
 * with the original song and falls back to the instrumental. Switching files
 * keeps the position, the speed, and whether it plays.
 */
export function useEditorAudio(api: ApiClient, songId: string, onError: (error: unknown) => void): EditorAudio {
  const [player] = useState(() => new AudioPlayer());
  const [role, setRole] = useState<AudioRole>('original');
  const [missing, setMissing] = useState<ReadonlySet<AudioRole>>(new Set());
  const [rate, setRate] = useState(1);
  const resume = useRef({ startAtMs: 0, autoPlay: false });
  const loaded = useRef<AudioRole>(role);

  const fail = useCallback(
    (failed: AudioRole, error: unknown) => {
      if (failed === 'instrumental') return onError(error);
      setMissing((known) => new Set(known).add(failed));
      setRole('instrumental');
    },
    [onError],
  );

  useEffect(() => {
    let cancelled = false;
    api.assetUrl(songId, role).then(
      (url) => {
        if (cancelled) return;
        const { duration, position, playing } = player.getState();
        // A file that never loaded has no position worth keeping.
        if (duration > 0) resume.current = { startAtMs: position * 1000, autoPlay: playing };
        loaded.current = role;
        player.load(url, resume.current);
      },
      (caught: unknown) => !cancelled && fail(role, caught),
    );
    return () => {
      cancelled = true;
    };
  }, [api, songId, role, player, fail]);

  useEffect(
    () =>
      player.subscribe(() => {
        if (player.getState().error && (player.element as HTMLAudioElement).error)
          fail(loaded.current, new Error('The audio could not be loaded.'));
      }),
    [player, fail],
  );
  useEffect(() => {
    const element = player.element as HTMLAudioElement;
    // Loading another file goes back to the default rate.
    element.defaultPlaybackRate = rate;
    element.playbackRate = rate;
  }, [player, rate]);
  useEffect(() => () => player.load(null), [player]);

  return { player, role, setRole, missing, rate, setRate };
}
