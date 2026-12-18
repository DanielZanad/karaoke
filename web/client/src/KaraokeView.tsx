import { useEffect, useMemo, useRef } from 'react';
import type { Lyrics } from './api';
import type { AudioPlayer } from './audio/player';
import { usePlayerState } from './audio/usePlayer';
import { activeLineIndex, applyOffset, formatOffset, formatTime, offsetForFirstLine } from './lyrics';

export interface KaraokeViewProps {
  /** Plays the instrumental; it may outlive this view (the open party's player). */
  player: AudioPlayer;
  lyrics: Lyrics | null;
  lyricsError: string | null;
  /** When set, shows controls to shift the lyrics timing for this song. */
  onOffsetChange?: (offsetMs: number) => void;
}

const NUDGE_MS = 500;
const MAX_OFFSET_MS = 120_000;

/** Synchronized, click-to-seek lyrics with the player's controls. */
export function KaraokeView(props: KaraokeViewProps) {
  const { player, lyrics, lyricsError } = props;
  const activeRef = useRef<HTMLLIElement>(null);
  const { playing, position, duration, error: audioError } = usePlayerState(player);
  const offsetMs = lyrics?.offsetMs ?? 0;
  const rawLines = useMemo(() => (lyrics?.status === 'SYNCED' ? lyrics.lines : []), [lyrics]);
  const lines = useMemo(() => applyOffset(rawLines, offsetMs), [rawLines, offsetMs]);
  const setOffset = (next: number) =>
    props.onOffsetChange?.(Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(next))));

  const active = activeLineIndex(lines, position * 1000);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  const toggle = () => player.toggle();
  const seek = (seconds: number) => player.seek(seconds);

  return (
    <div className="karaoke">
      <div className="lyrics" aria-live="off">
        {lyricsError && <p className="muted">Lyrics unavailable: {lyricsError}</p>}
        {!lyrics && !lyricsError && <p className="muted">Loading lyrics…</p>}
        {lyrics?.status === 'NOT_FOUND' && <p className="muted">No lyrics found for this song.</p>}
        {lyrics?.status === 'UNSYNCED' && <pre className="plain">{lyrics.plainLyrics}</pre>}
        {lines.length > 0 && (
          <ol>
            {lines.map((line, index) => (
              <li
                key={line.position}
                ref={index === active ? activeRef : undefined}
                className={index === active ? 'active' : index < active ? 'past' : undefined}
                aria-current={index === active ? 'true' : undefined}
                onClick={() => seek(line.timestampMs / 1000)}
              >
                {/* The whole current phrase is marked, not a sweep through it: line
                    timings are approximate, so a word-by-word fill would mislead. */}
                <span className="line-text">{line.text || '♪'}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      {audioError && <p className="error" role="alert">{audioError}</p>}
      <div className="controls">
        <button onClick={() => seek(position - 5)} aria-label="Back 5 seconds">−5s</button>
        <button className="play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <button onClick={() => seek(position + 5)} aria-label="Forward 5 seconds">+5s</button>
        <span className="time">{formatTime(position)}</span>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(position, duration || 0)}
          onChange={(event) => seek(Number(event.target.value))}
          aria-label="Seek"
        />
        <span className="time">{formatTime(duration)}</span>
      </div>
      {props.onOffsetChange && rawLines.length > 0 && (
        <div className="timing" role="group" aria-label="Lyrics timing">
          <span className="muted small">
            Lyrics timing <strong>{formatOffset(offsetMs)}</strong>
          </span>
          <button onClick={() => setOffset(offsetMs - NUDGE_MS)} title="Show lines earlier">
            Earlier 0.5 s
          </button>
          <button onClick={() => setOffset(offsetMs + NUDGE_MS)} title="Show lines later">
            Later 0.5 s
          </button>
          <button
            onClick={() => {
              const next = offsetForFirstLine(rawLines, player.currentTime() * 1000);
              if (next !== null) setOffset(next);
            }}
            title="Press while playing, right when the singing starts"
          >
            Singing starts now
          </button>
          {offsetMs !== 0 && (
            <button className="link" onClick={() => setOffset(0)}>
              Reset
            </button>
          )}
        </div>
      )}
    </div>
  );
}
