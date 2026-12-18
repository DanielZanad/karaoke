import { MicVocal, Volume2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { PartySnapshot } from '../api';
import type { AudioPlayer } from '../audio/player';
import { usePlayerState } from '../audio/usePlayer';
import { upNext } from '../library/library';
import { useParty, type OpenParty } from '../party/PartyContext';
import { clock, remaining } from '../shell/format';
import { Avatar, Button } from '../ui';
import { usePageTitle } from '../ui/usePageTitle';
import { isFullscreenKey, sliderPercent } from '../ui/logic';
import { TvJoinCard } from './JoinCard';
import { leaveStageFullscreen } from './openStage';
import { mixesHere, Singer, useMixer } from './Singer';
import { firstNames, singersOf } from './stage';
import { StageLyrics } from './StageLyrics';
import './Stage.css';

const IDLE_MS = 2_500;

/** True once the mouse has rested for a moment: the pointer shouldn't sit on the lyrics. */
function useIdlePointer(): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer = 0;
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    wake();
    window.addEventListener('pointermove', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
    };
  }, []);
  return idle;
}

function Progress({ player }: { player: AudioPlayer }) {
  const { position, duration } = usePlayerState(player);
  return (
    <div className="k-tv__progress">
      <span>{clock(position)}</span>
      <span className="k-tv__track" role="progressbar" aria-label="Song position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sliderPercent(position, 0, duration || 1))}>
        <span style={{ width: `${sliderPercent(position, 0, duration || 1)}%` }} />
      </span>
      <span>{remaining(position, duration)}</span>
    </div>
  );
}

function UpNext({ snapshot }: { snapshot: PartySnapshot }) {
  const [next, then] = upNext(snapshot.queue);
  if (!next) return <p className="k-tv__next"><span className="k-micro">Up next</span><span className="k-tv__then">The queue is empty. Add a song!</span></p>;
  const singers = singersOf(next, snapshot.participants);
  return (
    <p className="k-tv__next">
      <span className="k-micro">Up next</span>
      <Avatar name={singers[0]?.displayName ?? 'Someone'} size={32} decorative />
      <span className="k-tv__next-song">{firstNames(singers)} · {next.song.title}</span>
      {then && <span className="k-tv__then">then {firstNames(singersOf(then, snapshot.participants))} · {then.song.title}</span>}
    </p>
  );
}

function Screen({ party, snapshot, full, onExit }: { party: OpenParty; snapshot: PartySnapshot; full: boolean; onExit: () => void }) {
  const { current, player, startMixer } = party;
  useMixer(party.mixer);
  const idle = useIdlePointer();
  const [audioError, setAudioError] = useState<string | null>(null);
  const problem = party.playbackError ?? audioError;
  return (
    <main className="k-page k-tv" data-idle={idle || undefined} data-playing={snapshot.playback.status === 'PLAYING' || undefined}>
      <div className="k-tv__top">
        {current ? (
          <Singer party={party} snapshot={snapshot} item={current} avatar={88}>
            <span className="k-tv__song">{[current.song.title, current.song.artist].filter(Boolean).join(' · ')}</span>
          </Singer>
        ) : (
          <div className="k-singer"><div className="k-singer__text"><p className="k-singer__name">{snapshot.party.name}</p></div></div>
        )}
        <TvJoinCard party={snapshot.party} />
      </div>
      {current && player ? (
        <StageLyrics player={player} lyrics={party.lyrics} error={party.lyricsError} later />
      ) : (
        <div className="k-stage-lyrics k-stage-lyrics--none"><MicVocal size={64} aria-hidden /><p>Who sings first? Join with the code and pick a song.</p></div>
      )}
      <div className="k-tv__bottom">
        {problem && <p className="k-host__error" role="alert">{problem}</p>}
        {current && player && <Progress player={player} />}
        <div className="k-tv__row">
          <UpNext snapshot={snapshot} />
          {!mixesHere(party) && !party.replaced && (
            <Button tone="primary" icon={Volume2} onClick={() => startMixer().catch((caught: unknown) => setAudioError(caught instanceof Error ? caught.message : 'The audio could not be started'))}>
              Start party audio
            </Button>
          )}
          <button type="button" className="k-micro k-tv__exit" onClick={onExit}>
            {full ? 'Space to pause · Esc to exit full screen' : 'F for full screen · Esc to go back'}
          </button>
        </div>
      </div>
    </main>
  );
}

/** The party for the screen everyone watches: singer, lyrics, the join code, and who is next. */
export function TvStage({ partyId }: { partyId: string }) {
  const { open, openParty } = useParty();
  const navigate = useNavigate();
  useEffect(() => openParty(partyId), [openParty, partyId]);
  const party = open?.partyId === partyId ? open : null;
  usePageTitle(party?.snapshot && `${party.snapshot.party.name}, stage`);
  const [full, setFull] = useState(() => document.fullscreenElement !== null);
  const wasFull = useRef(full);

  const exit = useCallback(() => {
    leaveStageFullscreen();
    navigate(`/party/${partyId}`);
  }, [navigate, partyId]);
  useEffect(() => {
    const onChange = () => {
      const now = document.fullscreenElement !== null;
      setFull(now);
      // The browser handles Esc itself in full screen: leaving it leaves the stage.
      if (!now && wasFull.current) navigate(`/party/${partyId}`);
      wasFull.current = now;
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [navigate, partyId]);

  const latest = useRef(party);
  latest.current = party;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') exit();
      else if (isFullscreenKey(event)) {
        if (document.fullscreenElement) exit();
        else void document.documentElement.requestFullscreen?.().catch(() => undefined);
      } else if (event.key === ' ' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        if (event.repeat) return;
        if (latest.current?.current) latest.current.player?.toggle();
        else void latest.current?.playFromQueue();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exit]);

  if (party?.snapshot && party.socket && !party.error) return <Screen party={party} snapshot={party.snapshot} full={full} onExit={exit} />;
  return (
    <main className="k-page k-tv">
      <div className="k-stage-lyrics k-stage-lyrics--none">
        <p role={party?.error ? 'alert' : undefined}>{party?.error ?? 'Connecting to the party…'}</p>
        {party?.error && <Button onClick={() => { leaveStageFullscreen(); navigate('/parties'); }}>Back to the parties</Button>}
      </div>
    </main>
  );
}
