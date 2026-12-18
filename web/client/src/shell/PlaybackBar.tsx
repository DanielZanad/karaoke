import { RotateCcw, SkipForward } from 'lucide-react';
import { Link } from 'react-router';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import type { OpenParty } from '../party/PartyContext';
import { Artwork, IconButton, PlayButton, Slider } from '../ui';
import { clock, remaining } from './format';

function Transport({ player, playable, onSkip }: { player: AudioPlayer; playable: boolean; onSkip: () => void }) {
  const { playing, position, duration, src } = usePlayerState(player);
  const ready = playable && !!src;
  return (
    <div className="k-playbar__transport">
      <div className="k-playbar__buttons">
        <IconButton icon={RotateCcw} label="Restart the song" disabled={!ready} onClick={() => player.seek(0)} />
        <PlayButton
          size="small"
          className="k-playbar__play"
          playing={playing}
          disabled={!ready}
          label={playing ? 'Pause' : 'Play'}
          onClick={() => player.toggle()}
        />
        <IconButton icon={SkipForward} label="Skip to the next song" onClick={onSkip} />
      </div>
      <div className="k-playbar__progress">
        <span className="k-playbar__time">{clock(position)}</span>
        <Slider
          label="Song position"
          min={0}
          max={duration || 1}
          step={0.1}
          value={Math.min(position, duration || 0)}
          valueText={`${clock(position)} of ${clock(duration)}`}
          disabled={!ready}
          onValueChange={(seconds) => player.seek(seconds)}
        />
        <span className="k-playbar__time">{remaining(position, duration)}</span>
      </div>
    </div>
  );
}

/**
 * The open party's current song, on every page: the music keeps playing
 * while the host browses, and play, pause, restart, seek and skip stay at hand.
 */
export function PlaybackBar({ party }: { party: OpenParty }) {
  const { current, player, snapshot } = party;
  if (!current || !player || !snapshot) return null;
  const names = new Map(snapshot.participants.map((p) => [p.id, p.displayName]));
  const singers = (current.singerIds.length ? current.singerIds : [current.requestedById])
    .map((id) => names.get(id))
    .filter(Boolean)
    .join(' & ');
  const meta = [current.song.artist, singers && `sung by ${singers}`].filter(Boolean).join(' · ');
  return (
    <section className="k-playbar" aria-label="Now playing">
      <Link to={`/party/${party.partyId}`} className="k-playbar__now">
        <Artwork src={current.song.thumbnailUrl} seed={current.song.id} size={52} radius={6} alt="" />
        <span className="k-playbar__info">
          <span className="k-playbar__label">{current.song.playable ? 'Now playing' : 'Preparing'}</span>
          <span className="k-playbar__title">{current.song.title}</span>
          {meta && <span className="k-playbar__meta">{meta}</span>}
        </span>
      </Link>
      <Transport player={player} playable={current.song.playable} onSkip={() => void party.skip()} />
      <div className="k-playbar__end" aria-hidden />
    </section>
  );
}
