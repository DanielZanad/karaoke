import { ChevronsLeft, ChevronsRight, Flag, ListMusic, Maximize2, Minimize2, PencilLine, Play, RotateCcw } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import type { Lyrics } from '../api';
import type { AudioPlayer } from '../audio/player';
import { activeLineIndex, applyOffset, offsetForFirstLine, type LyricsLine } from '../lyrics';
import { Button } from '../ui';
import { clampOffset, cueTime, lyricsKicker, NUDGE_MS, offsetHint, offsetReadout } from './song';

/** The line being sung; re-renders when the line changes, not on every frame. */
export function useActiveLine(player: AudioPlayer, lines: readonly LyricsLine[]): number {
  const read = useCallback(() => activeLineIndex(lines, player.getState().position * 1000), [player, lines]);
  return useSyncExternalStore(player.subscribe, read);
}

const Line = memo(function Line({
  line,
  state,
  tabbable,
  onSeek,
}: {
  line: LyricsLine;
  state: 'past' | 'current' | 'next' | 'later';
  tabbable: boolean;
  onSeek: (ms: number) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="k-line"
        data-state={state}
        aria-current={state === 'current' ? 'true' : undefined}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onSeek(line.timestampMs)}
      >
        <span className="k-line__cue">{cueTime(line.timestampMs)}</span>
        {state === 'current' && <Play className="k-line__pointer" size={21} aria-hidden />}
        {/* The whole line is marked, not a sweep through it: line timings are
            approximate, so a word-by-word fill would mislead. */}
        <span className="k-line__text">{line.text || '♪'}</span>
      </button>
    </li>
  );
});

function SyncedLines({ player, lines }: { player: AudioPlayer; lines: LyricsLine[] }) {
  const active = useActiveLine(player, lines);
  const list = useRef<HTMLOListElement>(null);
  const shown = useRef(false);

  // Scrolls only this list: scrollIntoView would move the page as well.
  const centre = useCallback((jump: boolean) => {
    const line = list.current?.children[active] as HTMLElement | undefined;
    const box = list.current?.parentElement;
    if (!line || !box) {
      if (active < 0) box?.scrollTo({ top: 0 });
      return;
    }
    const still = jump || !shown.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    shown.current = true;
    box.scrollTo({ top: line.offsetTop - (box.clientHeight - line.offsetHeight) / 2, behavior: still ? 'auto' : 'smooth' });
  }, [active]);
  useEffect(() => centre(false), [centre, lines]);
  // The line keeps its place when the window or full screen changes the box.
  const latest = useRef(centre);
  latest.current = centre;
  useEffect(() => {
    const box = list.current?.parentElement;
    if (!box) return;
    let size = '';
    const observer = new ResizeObserver(() => {
      const next = `${box.clientWidth}x${box.clientHeight}`;
      if (size && next !== size) latest.current(true);
      size = next;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const seek = useCallback((ms: number) => player.seek(ms / 1000), [player]);
  // One tab stop for the whole song; the arrow keys walk through its lines.
  const walk = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    const target = buttons[buttons.indexOf(event.target as HTMLButtonElement) + step];
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return (
    <div className="k-lyrics__lines">
      <ol ref={list} onKeyDown={walk} aria-label="Lyrics: choose a line to play from it">
        {lines.map((line, index) => (
          <Line
            key={line.position}
            line={line}
            state={index === active ? 'current' : index < active ? 'past' : index === active + 1 ? 'next' : 'later'}
            tabbable={index === Math.max(0, active)}
            onSeek={seek}
          />
        ))}
      </ol>
    </div>
  );
}

/** Shift the lyrics against the music. */
export function Timing({ player, lines, offsetMs, onChange }: { player: AudioPlayer; lines: readonly LyricsLine[]; offsetMs: number; onChange: (offsetMs: number) => void }) {
  const shift = (next: number) => onChange(clampOffset(next));
  const startsNow = () => {
    const next = offsetForFirstLine(lines, player.currentTime() * 1000);
    if (next !== null) shift(next);
  };
  return (
    <div className="k-timing" role="group" aria-label="Lyrics timing">
      <div className="k-timing__strip">
        <div className="k-timing__offset">
          <span className="k-micro">Offset</span>
          <output aria-live="polite">{offsetReadout(offsetMs)}</output>
        </div>
        <Button icon={ChevronsLeft} title="Show lines earlier" onClick={() => shift(offsetMs - NUDGE_MS)}>Earlier 0.5 s</Button>
        <Button icon={ChevronsRight} title="Show lines later" onClick={() => shift(offsetMs + NUDGE_MS)}>Later 0.5 s</Button>
        <Button tone="primary" icon={Flag} title="Press while playing, right when the singing starts" onClick={startsNow}>Singing starts now</Button>
        <Button tone="ghost" icon={RotateCcw} disabled={offsetMs === 0} onClick={() => shift(0)}>Reset</Button>
      </div>
      <p className="k-timing__hint">{offsetHint(offsetMs)}</p>
    </div>
  );
}

export function LyricsPanel({
  player,
  lyrics,
  error,
  versionsOpen,
  full,
  onToggleFull,
  onToggleVersions,
  onEdit,
  onOffsetChange,
}: {
  player: AudioPlayer;
  lyrics: Lyrics | null;
  error: string | null;
  versionsOpen: boolean;
  /** Full screen: only what is needed to sing, with larger lines. */
  full: boolean;
  onToggleFull: () => void;
  onToggleVersions: () => void;
  onEdit: () => void;
  onOffsetChange: (offsetMs: number) => void;
}) {
  const offsetMs = lyrics?.offsetMs ?? 0;
  const raw = useMemo(() => (lyrics?.status === 'SYNCED' ? lyrics.lines : []), [lyrics]);
  const lines = useMemo(() => applyOffset(raw, offsetMs), [raw, offsetMs]);
  return (
    <section className="k-lyrics" aria-label="Lyrics">
      <div className="k-lyrics__head">
        <p className="k-micro k-lyrics__kicker">{lyricsKicker(lyrics)}</p>
        {!full && lyrics && lyrics.status !== 'NOT_FOUND' && (
          <Button tone="ghost" icon={PencilLine} className="k-lyrics__button" onClick={onEdit}>Edit timing</Button>
        )}
        {!full && (
          <Button icon={ListMusic} className="k-lyrics__button" pressed={versionsOpen} aria-controls={versionsOpen ? 'k-versions' : undefined} onClick={onToggleVersions}>
            Lyrics versions
          </Button>
        )}
        <Button icon={full ? Minimize2 : Maximize2} className="k-lyrics__button" title={full ? 'Exit full screen (Esc or F)' : 'Larger lyrics in full screen (F)'} onClick={onToggleFull}>
          {full ? 'Exit full screen' : 'Full screen'}
        </Button>
      </div>
      {lines.length > 0 ? (
        <SyncedLines player={player} lines={lines} />
      ) : lyrics?.status === 'UNSYNCED' ? (
        <div className="k-lyrics__lines" tabIndex={0} role="region" aria-label="Lyrics without times">
          <p className="k-lyrics__plain">{lyrics.plainLyrics}</p>
        </div>
      ) : (
        <div className="k-lyrics__empty">
          {error ? (
            <p role="alert">The lyrics could not be loaded: {error}</p>
          ) : !lyrics ? (
            <p>Looking for lyrics…</p>
          ) : (
            <>
              <p>No lyrics found for this song. Search with other words, or transcribe what is sung in it.</p>
              {!versionsOpen && !full && <Button tone="primary" icon={ListMusic} onClick={onToggleVersions}>Choose lyrics</Button>}
            </>
          )}
        </div>
      )}
      {!full && raw.length > 0 && <Timing player={player} lines={raw} offsetMs={offsetMs} onChange={onOffsetChange} />}
    </section>
  );
}
