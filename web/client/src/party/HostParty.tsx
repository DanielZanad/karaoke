import QRCode from 'qrcode';
import { useEffect, useMemo, useReducer, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router';
import type { ApiClient, Participant, PartySnapshot, QueueItem } from '../api';
import { KaraokeView } from '../KaraokeView';
import { LyricsPicker } from '../LyricsPicker';
import { useLyricsOffset } from '../useLyricsChoices';
import { SongSearch } from '../SongSearch';
import type { PartyMixer } from '../rtc/party-mixer';
import { useJoinLink } from './joinUrl';
import { LevelMeter } from './LevelMeter';
import { useParty, type OpenParty } from './PartyContext';
import type { MicSnapshot, MicState } from './socket';

const RECENT_SONGS_KEY = 'karaoke.recentSongs';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

function useForceUpdate(): () => void {
  return useReducer((count: number) => count + 1, 0)[1];
}

/**
 * Host view of a party, meant for the PC connected to the speakers: the
 * stage (instrumental + lyrics), the live mixer for guest phones, the room
 * code / QR, and the queue. The connection, mixer and music live in the
 * party context, so they keep running on other pages.
 */
export function HostPartyPage({ userApi, partyId }: { userApi: ApiClient; partyId: string }) {
  const { open, openParty } = useParty();
  useEffect(() => openParty(partyId), [openParty, partyId]);

  const party = open?.partyId === partyId ? open : null;
  // Jump to the queue from the sidebar's Queue entry.
  const hash = useLocation().hash;
  const ready = !!party?.snapshot;
  useEffect(() => {
    if (ready && hash === '#queue') document.getElementById('queue')?.scrollIntoView({ block: 'start' });
  }, [ready, hash]);

  if (party?.error) return <main className="panel"><p className="error" role="alert">{party.error}</p></main>;
  if (!party?.snapshot || !party.socket)
    return <main className="panel"><p className="muted">Connecting to the party…</p></main>;
  return <HostRoom userApi={userApi} party={party} snapshot={party.snapshot} />;
}

function HostRoom({ userApi, party, snapshot }: { userApi: ApiClient; party: OpenParty; snapshot: PartySnapshot }) {
  return (
    <main className="party">
      <section className="stage">
        <div className="room-head">
          <div>
            <h1>{snapshot.party.name}</h1>
            <p className="muted">
              Room code <strong className="code">{snapshot.party.roomCode}</strong>
              {!party.connected && <span className="badge warn">reconnecting…</span>}
            </p>
          </div>
        </div>
        <HostStage userApi={userApi} party={party} />
        <QueuePanel userApi={userApi} partyApi={party.partyApi} snapshot={snapshot} />
      </section>
      <aside className="side">
        <JoinCard configuredUrl={snapshot.party.joinUrl} roomCode={snapshot.party.roomCode} />
        <MixerPanel
          mixer={party.mixer}
          replaced={party.replaced}
          onStart={party.startMixer}
          participants={snapshot.participants}
          mics={party.mics}
        />
      </aside>
    </main>
  );
}

function HostStage({
  userApi,
  party,
}: {
  /** The host's account: choosing lyrics and their timing needs it. */
  userApi: ApiClient;
  party: OpenParty;
}) {
  const { current, player, lyrics, lyricsError, setLyrics, setLyricsError, playbackError, setPlaybackError } = party;
  const songId = current?.song.playable ? current.song.id : null;
  const changeOffset = useLyricsOffset(userApi, songId ?? '', setLyrics, setPlaybackError);

  if (!current)
    return (
      <div className="state">
        <p>Nothing is playing. Add songs to the queue and press Play.</p>
      </div>
    );
  return (
    <div className="now-playing">
      <h2>
        {current.song.title}
        {current.song.artist && <span className="muted"> — {current.song.artist}</span>}
      </h2>
      {playbackError && <p className="error" role="alert">{playbackError}</p>}
      {!current.song.playable && (
        <p className="muted">{current.song.processing ? 'This song is still being processed…' : 'This song has no instrumental yet.'}</p>
      )}
      {songId && player && (
        <KaraokeView player={player} lyrics={lyrics} lyricsError={lyricsError} onOffsetChange={changeOffset} />
      )}
      {songId && (
        <LyricsPicker
          key={songId}
          api={userApi}
          songId={songId}
          onSelected={(next) => {
            setLyrics(next);
            setLyricsError(null);
          }}
        />
      )}
    </div>
  );
}

function QueuePanel({
  userApi,
  partyApi,
  snapshot,
}: {
  userApi: ApiClient;
  partyApi: ApiClient;
  snapshot: PartySnapshot;
}) {
  const partyId = snapshot.party.id;
  const [error, setError] = useState<string | null>(null);
  const recent = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT_SONGS_KEY) ?? '[]') as Array<{ id: string; title: string }>;
    } catch {
      return [];
    }
  }, []);
  const names = new Map(snapshot.participants.map((participant) => [participant.id, participant.displayName]));
  const upcoming = snapshot.queue.filter((item) => item.status === 'QUEUED' || item.status === 'PLAYING');

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(errorText(caught));
    }
  };
  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const songId = String(new FormData(form).get('songId')).trim();
    if (songId) void run(() => partyApi.addToQueue(partyId, songId)).then(() => form.reset());
  };

  return (
    <section className="queue" id="queue">
      <h2>Queue</h2>
      {upcoming.length === 0 && <p className="muted">The queue is empty.</p>}
      <ol>
        {upcoming.map((item: QueueItem) => (
          <li key={item.id} className={item.status === 'PLAYING' ? 'current' : undefined}>
            <span>
              {item.song.title}
              <span className="muted small"> · {names.get(item.requestedById) ?? 'someone'}</span>
              {!item.song.playable && <span className="badge">{item.song.processing ? 'processing' : 'no audio'}</span>}
            </span>
            {item.status === 'QUEUED' && item.song.playable && (
              <button onClick={() => void run(() => partyApi.playback(partyId, 'play', { queueItemId: item.id }))}>Play</button>
            )}
          </li>
        ))}
      </ol>
      <div className="row">
        {snapshot.playback.queueItemId && (
          <button onClick={() => void run(() => partyApi.playback(partyId, 'skip'))}>Skip song</button>
        )}
      </div>
      <h3>Add a song</h3>
      <p className="muted small">
        Search and pick a song: it joins the queue right away and becomes playable once its vocals are removed.
      </p>
      <SongSearch
        api={userApi}
        pickLabel="Add to queue"
        onPick={(song) => run(() => partyApi.addToQueue(partyId, song.id))}
      />
      <form onSubmit={add} className="row">
        <select name="songId" aria-label="Song to add" defaultValue="">
          <option value="" disabled>
            Or add a song you opened before…
          </option>
          {recent.map((song) => (
            <option key={song.id} value={song.id}>
              {song.title}
            </option>
          ))}
        </select>
        <button type="submit">Add</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function JoinCard({ configuredUrl, roomCode }: { configuredUrl?: string | null; roomCode: string }) {
  const link = useJoinLink(roomCode, configuredUrl);
  const joinUrl = link?.url ?? '';
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!joinUrl) return;
    QRCode.toDataURL(joinUrl, { margin: 1, width: 220 }).then(setQr, () => setQr(null));
  }, [joinUrl]);
  return (
    <section className="card join">
      <h2>Join with your phone</h2>
      {qr && <img src={qr} alt={`QR code for ${joinUrl}`} width={220} height={220} />}
      <p className="code big">{roomCode}</p>
      <p className="small muted break">{joinUrl}</p>
      {link?.warning && <p className="small warn-text">{link.warning}</p>}
    </section>
  );
}

const CONNECTION_LABEL: Record<string, string> = {
  IDLE: 'off',
  CONNECTING: 'connecting',
  CONNECTED: 'live',
  FAILED: 'failed',
};

function MixerPanel({
  mixer,
  replaced,
  onStart,
  participants,
  mics,
}: {
  mixer: PartyMixer | null;
  replaced: boolean;
  onStart: () => Promise<void>;
  participants: Participant[];
  mics: MicSnapshot;
}) {
  const forceUpdate = useForceUpdate();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => mixer?.subscribe(forceUpdate), [mixer, forceUpdate]);

  const start = () => onStart().catch((caught: unknown) => setError(errorText(caught)));
  const guests = participants.filter((participant) => participant.role === 'GUEST' && participant.status !== 'LEFT');
  const micOf = (id: string): MicState | undefined => mics.mics.find((mic) => mic.participantId === id);
  const peers = new Map(mixer?.peerStates().map((peer) => [peer.participantId, peer]) ?? []);
  const active = !!mixer?.isActive && !replaced;

  return (
    <section className="card mixer">
      <h2>Microphones</h2>
      {!active && (
        <div className="stack">
          <p className="muted small">
            {replaced
              ? 'Another tab is now the party mixer. Guests are connected to it.'
              : 'Start the mixer on the computer connected to the speakers. Guest microphones are mixed here with the music.'}
          </p>
          <button className="play" onClick={start}>
            {replaced ? 'Use this tab as the mixer' : 'Start party audio'}
          </button>
        </div>
      )}
      {active && mixer && (
        <>
          <div className="faders">
            <Fader label="Music" initial={1} onChange={(value) => mixer.setInstrumentalVolume(value)} />
            <Fader label="Voices" initial={1} onChange={(value) => mixer.setVoiceVolume(value)} />
            <Fader label="Master" initial={1} onChange={(value) => mixer.setMasterVolume(value)} />
          </div>
          <div className="mic-row">
            <span className="name">Host mic</span>
            {mixer.hostMicEnabled ? (
              <>
                <LevelMeter level={() => mixer.hostMicLevel()} label="Host microphone level" />
                <Fader label="Volume" initial={0.8} compact onChange={(value) => mixer.setHostMicVolume(value)} />
                <button onClick={() => mixer.disableHostMic()}>Off</button>
              </>
            ) : (
              <button onClick={() => mixer.enableHostMic().catch((caught: unknown) => setError(errorText(caught)))}>
                Use this computer's mic
              </button>
            )}
          </div>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="mics">
        {guests.length === 0 && <li className="muted small">No guests yet. Share the room code or QR.</li>}
        {guests.map((guest) => {
          const mic = micOf(guest.id);
          const peer = peers.get(guest.id);
          const live = peer?.connection === 'connected' && peer.receiving;
          return (
            <li key={guest.id} className="mic-row">
              <span className="name">
                {guest.displayName}
                {guest.status === 'DISCONNECTED' && <span className="badge warn">offline</span>}
              </span>
              {!mic?.enabled ? (
                <span className="muted small">mic off</span>
              ) : (
                <>
                  <span className={`badge ${live ? 'ok' : mic.connection === 'FAILED' ? 'warn' : ''}`}>
                    {live ? 'live' : CONNECTION_LABEL[mic.connection]}
                  </span>
                  {mic.muted && <span className="badge">self-muted</span>}
                  {active && mixer && (
                    <>
                      <LevelMeter level={() => mixer.level(guest.id)} label={`${guest.displayName} level`} />
                      <Fader
                        label="Volume"
                        compact
                        initial={mixer.volume(guest.id)}
                        onChange={(value) => mixer.setGuestVolume(guest.id, value)}
                      />
                      <button
                        className={mixer.isHostMuted(guest.id) ? 'danger' : undefined}
                        onClick={() => mixer.setGuestMuted(guest.id, !mixer.isHostMuted(guest.id))}
                      >
                        {mixer.isHostMuted(guest.id) ? 'Unmute' : 'Mute'}
                      </button>
                    </>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Fader({
  label,
  initial,
  onChange,
  compact,
}: {
  label: string;
  initial: number;
  onChange: (value: number) => void;
  compact?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <label className={compact ? 'fader compact' : 'fader'}>
      {!compact && <span>{label}</span>}
      <input
        type="range"
        min={0}
        max={1.5}
        step={0.01}
        value={value}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          setValue(next);
          onChange(next);
        }}
      />
    </label>
  );
}
