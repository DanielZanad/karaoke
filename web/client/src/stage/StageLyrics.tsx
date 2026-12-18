import { Play } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import type { Lyrics } from '../api';
import type { AudioPlayer } from '../audio/player';
import { applyOffset } from '../lyrics';
import { useActiveLine } from '../song/LyricsPanel';
import { stageLines } from './stage';

function Synced({ player, lyrics, later }: { player: AudioPlayer; lyrics: Lyrics; later: boolean }) {
  const lines = useMemo(() => applyOffset(lyrics.lines, lyrics.offsetMs ?? 0), [lyrics]);
  const shown = stageLines(lines, useActiveLine(player, lines));
  return (
    <div className="k-stage-lyrics" aria-label="Lyrics" role="region">
      <p className="k-stage-lyrics__previous">{shown.previous}</p>
      {shown.current !== null && (
        <p className="k-stage-lyrics__current" data-long={shown.current.length > 34 || undefined} aria-current="true">
          <Play className="k-stage-lyrics__pointer" aria-hidden />
          {/* The whole line is marked: line timings are too rough for a word-by-word sweep. */}
          <span>{shown.current}</span>
        </p>
      )}
      <p className="k-stage-lyrics__next">{shown.next}</p>
      {later && <p className="k-stage-lyrics__later">{shown.later}</p>}
    </div>
  );
}

/** The lines around the one being sung, large enough to read from across the room. */
export function StageLyrics({
  player,
  lyrics,
  error,
  later = false,
  choose,
}: {
  player: AudioPlayer;
  lyrics: Lyrics | null;
  error: string | null;
  /** Also shows the line after the next one. */
  later?: boolean;
  /** A way to pick lyrics, shown when there are none. */
  choose?: ReactNode;
}) {
  if (lyrics?.status === 'SYNCED' && lyrics.lines.length > 0) return <Synced player={player} lyrics={lyrics} later={later} />;
  if (lyrics?.status === 'UNSYNCED')
    return (
      <div className="k-stage-lyrics k-stage-lyrics--plain" tabIndex={0} role="region" aria-label="Lyrics without times">
        <p>{lyrics.plainLyrics}</p>
      </div>
    );
  return (
    <div className="k-stage-lyrics k-stage-lyrics--none">
      {error ? (
        <p role="alert">The lyrics could not be loaded: {error}</p>
      ) : !lyrics ? (
        <p>Looking for lyrics…</p>
      ) : (
        <>
          <p>No lyrics for this song yet.</p>
          {choose}
        </>
      )}
    </div>
  );
}
