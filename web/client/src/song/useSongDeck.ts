import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api';
import { GuideTrack } from '../audio/guide';
import type { AudioPlayer } from '../audio/player';
import { useOwnedPlayer } from '../audio/usePlayer';
import { vuLevel } from './vu';

/**
 * The song page's sound: instrumental and guide vocal → faders → VU meters →
 * speakers. Browsers only start audio after a click, so it is built on the
 * first play.
 */
class DeckMixer {
  private readonly context = new AudioContext();
  private readonly guide = this.context.createGain();
  private readonly master = this.context.createGain();
  private readonly meters: AnalyserNode[];
  private readonly samples = new Float32Array(2048);

  constructor(instrumental: HTMLAudioElement, vocals: HTMLAudioElement, levels: { guide: number; master: number }) {
    const { context, guide, master } = this;
    guide.gain.value = levels.guide;
    master.gain.value = levels.master;
    context.createMediaElementSource(instrumental).connect(master);
    context.createMediaElementSource(vocals).connect(guide).connect(master);
    // Mono files would otherwise leave the right meter at rest.
    master.channelCount = 2;
    master.channelCountMode = 'explicit';
    master.connect(context.destination);
    const splitter = context.createChannelSplitter(2);
    master.connect(splitter);
    this.meters = [0, 1].map((channel) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      splitter.connect(analyser, channel);
      return analyser;
    });
  }

  resume(): void {
    void this.context.resume();
  }

  setGuide(value: number): void {
    this.guide.gain.setTargetAtTime(value, this.context.currentTime, 0.02);
  }

  setMaster(value: number): void {
    this.master.gain.setTargetAtTime(value, this.context.currentTime, 0.02);
  }

  level(channel: number): number {
    this.meters[channel].getFloatTimeDomainData(this.samples);
    return vuLevel(this.samples);
  }

  close(): void {
    void this.context.close().catch(() => undefined);
  }
}

export interface SongDeck {
  player: AudioPlayer;
  /** Guide vocal and master volume, from 0 to 1. */
  guide: number;
  master: number;
  setGuide: (value: number) => void;
  setMaster: (value: number) => void;
  guideError: string | null;
  /** Play or pause; builds the mixer first. */
  toggle: () => void;
  /** The level of the left (0) or right (1) channel in VU. */
  level: (channel: number) => number;
}

/** A player for one song with its guide vocal, faders and meters; stopped on unmount. */
export function useSongDeck(api: ApiClient, songId: string, audioUrl: string | null): SongDeck {
  const player = useOwnedPlayer(audioUrl);
  const [vocals] = useState(() => new Audio());
  const track = useRef<GuideTrack | null>(null);
  const mixer = useRef<DeckMixer | null>(null);
  const [guide, setGuideLevel] = useState(0);
  const [master, setMasterLevel] = useState(1);
  const [guideError, setGuideError] = useState<string | null>(null);
  const levels = useRef({ guide, master });

  const start = useCallback(() => {
    mixer.current ??= new DeckMixer(player.element as HTMLAudioElement, vocals, levels.current);
    mixer.current.resume();
  }, [player, vocals]);

  useEffect(() => {
    // Also covers playback started from the keyboard's media keys.
    player.events = { onPlay: start };
    const guideTrack = new GuideTrack(player, vocals);
    guideTrack.onError = () => setGuideError('The vocals could not be loaded.');
    track.current = guideTrack;
    return () => {
      player.events = {};
      guideTrack.destroy();
      track.current = null;
    };
  }, [player, vocals, start]);
  // The elements stay bound to their audio context, which ends with the page.
  useEffect(() => () => mixer.current?.close(), []);

  const setGuide = useCallback(
    (value: number) => {
      levels.current.guide = value;
      setGuideLevel(value);
      mixer.current?.setGuide(value);
      const current = track.current;
      current?.setEnabled(value > 0);
      if (!current || current.loaded || value === 0) return;
      // The vocals are as large as the instrumental: only fetched when wanted.
      setGuideError(null);
      api.assetUrl(songId, 'vocals').then(
        (url) => {
          if (track.current === current && !current.loaded) current.load(url);
        },
        () => setGuideError('The vocals could not be loaded.'),
      );
    },
    [api, songId],
  );
  const setMaster = useCallback((value: number) => {
    levels.current.master = value;
    setMasterLevel(value);
    mixer.current?.setMaster(value);
  }, []);
  const toggle = useCallback(() => {
    start();
    player.toggle();
  }, [start, player]);
  const level = useCallback((channel: number) => mixer.current?.level(channel) ?? -Infinity, []);

  return { player, guide, master, setGuide, setMaster, guideError, toggle, level };
}
