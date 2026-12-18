import { FastForward, Rewind, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import { clock } from '../shell/format';
import { IconButton, PlayButton, Slider } from '../ui';
import { sliderPercent } from '../ui/logic';
import { lcdElapsed, lcdRemaining } from './song';
import { MicTest } from './MicTest';
import type { SongDeck } from './useSongDeck';
import { VuMeter } from './VuMeter';
import { loadWaveform, waveformPath } from './waveform';

const BARS = 110;
/** Waveforms of the songs opened in this tab: coming back needs no second download. */
const waveforms = new Map<string, number[]>();

function useWaveform(songId: string, url: string | null): number[] | null {
  const [levels, setLevels] = useState<number[] | null>(() => waveforms.get(songId) ?? null);
  useEffect(() => {
    if (!url || waveforms.has(songId)) return;
    const abort = new AbortController();
    loadWaveform(url, BARS, abort.signal).then(
      (next) => {
        if (!next) return;
        waveforms.set(songId, next);
        setLevels(next);
      },
      // Without a waveform the flat bars still show and move the position.
      () => undefined,
    );
    return () => abort.abort();
  }, [songId, url]);
  return levels;
}

/** Position display and the waveform, which is also the seek control. */
function Lcd({ player, songId, url, guide }: { player: AudioPlayer; songId: string; url: string | null; guide: number }) {
  const { position, duration } = usePlayerState(player);
  const levels = useWaveform(songId, url);
  const path = useMemo(() => waveformPath(levels ?? Array<number>(BARS).fill(0)), [levels]);
  const played = sliderPercent(position, 0, duration || 1);
  return (
    <div className="k-lcd">
      <div className="k-lcd__row">
        <span className="k-lcd__elapsed">{lcdElapsed(position)}</span>
        <span className="k-micro k-lcd__label">Instrumental · Vox {Math.round(guide * 100)}%</span>
        <span className="k-lcd__remaining">{lcdRemaining(position, duration)}</span>
      </div>
      <div className="k-wave">
        <svg viewBox={`0 0 ${BARS} 1`} preserveAspectRatio="none" aria-hidden>
          <path d={path} />
        </svg>
        <svg viewBox={`0 0 ${BARS} 1`} preserveAspectRatio="none" aria-hidden className="k-wave__played" style={{ clipPath: `inset(0 ${100 - played}% 0 0)` }}>
          <path d={path} />
        </svg>
        <span className="k-wave__head" style={{ left: `${played}%` }} aria-hidden />
        <input
          type="range"
          className="k-wave__seek"
          aria-label="Song position"
          aria-valuetext={`${clock(position)} of ${clock(duration)}`}
          min={0}
          max={duration || 1}
          step={0.1}
          value={Math.min(position, duration || 0)}
          disabled={!duration}
          onChange={(event) => player.seek(Number(event.target.value))}
        />
      </div>
    </div>
  );
}

function PlaybackError({ player }: { player: AudioPlayer }) {
  const { error } = usePlayerState(player);
  return error ? <p className="k-deck__error" role="alert">{error}</p> : null;
}

function Transport({ deck, ready }: { deck: SongDeck; ready: boolean }) {
  const { playing } = usePlayerState(deck.player);
  const skip = (seconds: number) => deck.player.seek(deck.player.currentTime() + seconds);
  return (
    <div className="k-deck__transport">
      <IconButton tone="secondary" icon={RotateCcw} label="Restart the song" disabled={!ready} onClick={() => deck.player.seek(0)} />
      <IconButton tone="secondary" icon={Rewind} label="Back 5 seconds" disabled={!ready} onClick={() => skip(-5)} />
      <PlayButton className="k-deck__play" playing={playing} disabled={!ready} onClick={deck.toggle} />
      <IconButton tone="secondary" icon={FastForward} label="Forward 5 seconds" disabled={!ready} onClick={() => skip(5)} />
    </div>
  );
}

function Fader({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const percent = `${Math.round(value * 100)}%`;
  return (
    <div className="k-deck__fader">
      <span className="k-micro" aria-hidden>{label}</span>
      <span className="k-deck__percent" aria-hidden>{percent}</span>
      <Slider label={label} value={value} valueText={percent} onValueChange={onChange} />
    </div>
  );
}

/** The player's controls: meters, position, transport, faders and the microphone test. */
export function Deck({ deck, songId, url, partyMicOn }: { deck: SongDeck; songId: string; url: string | null; partyMicOn: boolean }) {
  const { level } = deck;
  const [left, right] = useMemo(() => [() => level(0), () => level(1)], [level]);
  const ready = url !== null;
  return (
    <section className="k-deck" aria-label="Player">
      <div className="k-deck__meters">
        <VuMeter channel="L" read={left} />
        <VuMeter channel="R" read={right} />
      </div>
      <div className="k-deck__center">
        <Lcd player={deck.player} songId={songId} url={url} guide={deck.guide} />
        <Transport deck={deck} ready={ready} />
      </div>
      <div className="k-deck__mix">
        <Fader label="Guide vocal" value={deck.guide} onChange={deck.setGuide} />
        <Fader label="Master" value={deck.master} onChange={deck.setMaster} />
        <MicTest mic={deck.mic} partyMicOn={partyMicOn} />
        <PlaybackError player={deck.player} />
        {deck.guideError && <p className="k-deck__error" role="alert">{deck.guideError}</p>}
      </div>
    </section>
  );
}
