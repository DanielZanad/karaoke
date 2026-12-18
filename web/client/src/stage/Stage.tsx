import { ListMusic, Maximize2, MicVocal, Play, RotateCcw, SkipForward } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ApiClient, PartySnapshot, QueueItem } from '../api';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import { formatOffset } from '../lyrics';
import type { OpenParty } from '../party/PartyContext';
import { clock, remaining } from '../shell/format';
import { Timing } from '../song/LyricsPanel';
import { VersionsPanel } from '../song/VersionsPanel';
import { Artwork, Button, IconButton, PlayButton, Slider } from '../ui';
import { useDismiss } from '../ui/useDismiss';
import { useLyricsChoices, useLyricsOffset } from '../useLyricsChoices';
import { openStage } from './openStage';
import { Singer } from './Singer';
import { StageLyrics } from './StageLyrics';

/** Timing and versions of the current song's lyrics, without leaving the party. */
function LyricsPopover({ api, party, item, player, onClose }: { api: ApiClient; party: OpenParty; item: QueueItem; player: AudioPlayer; onClose: () => void }) {
  const { lyrics, setLyrics, setLyricsError, setPlaybackError } = party;
  const songId = item.song.id;
  const choices = useLyricsChoices(api, songId, true, (next) => {
    setLyrics(next);
    setLyricsError(null);
  });
  const changeOffset = useLyricsOffset(api, songId, setLyrics, setPlaybackError);
  return (
    <div className="k-pop k-lyrics-pop">
      {lyrics?.status === 'SYNCED' && <Timing player={player} lines={lyrics.lines} offsetMs={lyrics.offsetMs ?? 0} onChange={changeOffset} />}
      <VersionsPanel choices={choices} placeholder={[item.song.title, item.song.artist].filter(Boolean).join(' ')} onClose={onClose} />
    </div>
  );
}

function StageSong({ api, party, item, player, open, onOpenChange }: { api: ApiClient; party: OpenParty; item: QueueItem; player: AudioPlayer; open: boolean; onOpenChange: (open: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useId();
  useDismiss(root, open, () => onOpenChange(false));
  const { lyrics } = party;
  const shift = lyrics?.status === 'SYNCED' ? (lyrics.offsetMs ? `lyrics ${formatOffset(lyrics.offsetMs)}` : 'lyrics synced') : null;
  return (
    <div className="k-stage__song-wrap" ref={root}>
      <button type="button" className="k-stage__song" aria-expanded={open} aria-controls={panel} title="Lyrics timing and versions" onClick={() => onOpenChange(!open)}>
        <Artwork src={item.song.thumbnailUrl} seed={item.song.id} size={48} radius={6} />
        <span className="k-stage__song-text">
          <span className="k-stage__song-title">{item.song.title}</span>
          <span className="k-stage__song-meta">{[item.song.artist, shift].filter(Boolean).join(' · ')}</span>
        </span>
        <ListMusic size={16} aria-hidden />
      </button>
      <div id={panel}>
        {open && <LyricsPopover key={item.song.id} api={api} party={party} item={item} player={player} onClose={() => onOpenChange(false)} />}
      </div>
    </div>
  );
}

function Controls({ party, player, playable }: { party: OpenParty; player: AudioPlayer; playable: boolean }) {
  const navigate = useNavigate();
  const { playing, position, duration, src, error } = usePlayerState(player);
  const ready = playable && !!src;
  const problem = party.playbackError ?? error;
  return (
    <>
      {problem && <p className="k-host__error" role="alert">{problem}</p>}
      <div className="k-stage__controls">
        <PlayButton size="small" className="k-stage__play" playing={playing} disabled={!ready} onClick={() => player.toggle()} />
        <Button icon={SkipForward} onClick={() => void party.skip()}>Skip</Button>
        <div className="k-stage__progress">
          <span className="k-stage__time">{clock(position)}</span>
          <Slider
            label="Song position"
            max={duration || 1}
            step={0.1}
            value={Math.min(position, duration || 0)}
            valueText={`${clock(position)} of ${clock(duration)}`}
            disabled={!ready}
            onValueChange={(seconds) => player.seek(seconds)}
          />
          <span className="k-stage__time">{remaining(position, duration)}</span>
        </div>
        <IconButton icon={RotateCcw} label="Restart the song" disabled={!ready} onClick={() => player.seek(0)} />
        <IconButton icon={Maximize2} label="Show the stage in full screen" onClick={() => openStage(navigate, party.partyId)} />
      </div>
    </>
  );
}

/** The current singer, song and lyrics, with the playback controls. */
export function Stage({ api, party, snapshot }: { api: ApiClient; party: OpenParty; snapshot: PartySnapshot }) {
  const navigate = useNavigate();
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const { current, player } = party;
  const nextReady = snapshot.queue.some((item) => item.status === 'QUEUED' && item.song.playable);

  if (!current || !player)
    return (
      <section className="k-stage" aria-label="Stage">
        <div className="k-stage__empty">
          <MicVocal size={36} aria-hidden />
          <p className="k-stage__empty-title">The stage is free</p>
          <p>{nextReady ? 'Start the first song of the queue when everyone is ready.' : 'Add a song to the queue, or let the guests pick one on their phones.'}</p>
          {party.playbackError && <p className="k-host__error" role="alert">{party.playbackError}</p>}
          <div className="k-stage__empty-actions">
            <Button tone="primary" icon={Play} disabled={!nextReady} onClick={() => void party.playFromQueue()}>Start the next song</Button>
            <Button icon={Maximize2} onClick={() => openStage(navigate, party.partyId)}>Full screen</Button>
          </div>
        </div>
      </section>
    );
  return (
    <section className="k-stage" aria-label="Stage" data-playing={snapshot.playback.status === 'PLAYING' || undefined}>
      <div className="k-stage__beams" aria-hidden />
      <div className="k-stage__top">
        <Singer party={party} snapshot={snapshot} item={current} avatar={56} meter />
        <StageSong api={api} party={party} item={current} player={player} open={lyricsOpen} onOpenChange={setLyricsOpen} />
      </div>
      {current.song.playable ? (
        <StageLyrics
          player={player}
          lyrics={party.lyrics}
          error={party.lyricsError}
          choose={<Button tone="primary" icon={ListMusic} onClick={() => setLyricsOpen(true)}>Choose lyrics</Button>}
        />
      ) : (
        <div className="k-stage-lyrics k-stage-lyrics--none">
          <p>{current.song.processing ? 'This song is still being prepared…' : 'This song has no instrumental.'}</p>
        </div>
      )}
      <Controls party={party} player={player} playable={current.song.playable} />
    </section>
  );
}
