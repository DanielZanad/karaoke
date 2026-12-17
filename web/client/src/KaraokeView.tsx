import { useEffect, useMemo, useRef, useState } from 'react';
import type { Lyrics } from './api';
import { activeLineIndex, applyOffset, formatOffset, formatTime, offsetForFirstLine } from './lyrics';

export interface KaraokeViewProps {
  audioUrl: string;
  lyrics: Lyrics | null;
  lyricsError: string | null;
  /** Receives the <audio> element, e.g. to route it through the party mixer. */
  onAudioElement?: (element: HTMLAudioElement) => void;
  onPlay?: (positionMs: number) => void;
  onPause?: (positionMs: number) => void;
  onSeek?: (positionMs: number) => void;
  onEnded?: () => void;
  /** Start playing as soon as the audio can play (party playback already running). */
  autoPlay?: boolean;
  startAtMs?: number;
  /** When set, shows controls to shift the lyrics timing for this song. */
  onOffsetChange?: (offsetMs: number) => void;
}

const NUDGE_MS = 500;
const MAX_OFFSET_MS = 120_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Instrumental player with synchronized, click-to-seek lyrics. */
export function KaraokeView(props: KaraokeViewProps) {
  const { audioUrl, lyrics, lyricsError, onAudioElement, autoPlay, startAtMs } = props;
  const audio = useRef<HTMLAudioElement>(null);
  const activeRef = useRef<HTMLLIElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);
  const offsetMs = lyrics?.offsetMs ?? 0;
  const rawLines = useMemo(() => (lyrics?.status === 'SYNCED' ? lyrics.lines : []), [lyrics]);
  const lines = useMemo(() => applyOffset(rawLines, offsetMs), [rawLines, offsetMs]);
  const setOffset = (next: number) =>
    props.onOffsetChange?.(Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(next))));

  useEffect(() => {
    if (audio.current) onAudioElement?.(audio.current);
  }, [onAudioElement]);

  // Read the clock every frame while playing for smooth line timing.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      if (audio.current) setPosition(audio.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const active = activeLineIndex(lines, position * 1000);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);

  const toggle = () => {
    const element = audio.current;
    if (!element) return;
    if (element.paused) element.play().catch((caught: unknown) => setAudioError(errorText(caught)));
    else element.pause();
  };
  const seek = (seconds: number) => {
    const element = audio.current;
    if (!element) return;
    element.currentTime = Math.min(Math.max(0, seconds), duration || seconds);
    setPosition(element.currentTime);
    callbacks.current.onSeek?.(Math.round(element.currentTime * 1000));
  };

  return (
    <div className="karaoke">
      <audio
        ref={audio}
        src={audioUrl}
        // Web Audio outputs silence for cross-origin media without CORS.
        crossOrigin="anonymous"
        preload="auto"
        onPlay={(event) => {
          setPlaying(true);
          callbacks.current.onPlay?.(Math.round(event.currentTarget.currentTime * 1000));
        }}
        onPause={(event) => {
          setPlaying(false);
          if (!event.currentTarget.ended)
            callbacks.current.onPause?.(Math.round(event.currentTarget.currentTime * 1000));
        }}
        onEnded={() => {
          setPlaying(false);
          callbacks.current.onEnded?.();
        }}
        onLoadedMetadata={(event) => {
          setDuration(event.currentTarget.duration);
          if (startAtMs) event.currentTarget.currentTime = startAtMs / 1000;
          if (autoPlay)
            event.currentTarget.play().catch((caught: unknown) => setAudioError(errorText(caught)));
        }}
        onTimeUpdate={(event) => !playing && setPosition(event.currentTarget.currentTime)}
        onError={() => setAudioError('The instrumental could not be loaded.')}
      />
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
              const next = offsetForFirstLine(rawLines, (audio.current?.currentTime ?? position) * 1000);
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
