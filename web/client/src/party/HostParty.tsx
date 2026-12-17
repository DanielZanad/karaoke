import QRCode from 'qrcode';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import { ApiClient, ApiError, type Lyrics, type Participant, type PartySnapshot, type QueueItem } from '../api';
import { KaraokeView } from '../KaraokeView';
import { LyricsPicker, useLyricsOffset } from '../LyricsPicker';
import { SongSearch } from '../SongSearch';
import { PartyMixer } from '../rtc/party-mixer';
import { useJoinLink } from './joinUrl';
import { LevelMeter } from './LevelMeter';
import { usePartySocket } from './usePartySocket';
import type { MicSnapshot, MicState } from './socket';

const hostTokenKey = (partyId: string) => `karaoke.host.${partyId}`;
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
 * code / QR, and the queue.
 */
export function HostPartyPage({
  userApi,
  partyId,
  onUnauthorized,
}: {
  userApi: ApiClient;
  partyId: string;
  onUnauthorized: () => void;
}) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(hostTokenKey(partyId)));
  const [error, setError] = useState<string | null>(null);
  const renewed = useRef(false);

  const renew = useCallback(async () => {
    try {
      const session = await userApi.hostSession(partyId);
      localStorage.setItem(hostTokenKey(partyId), session.participantToken);
      setToken(session.participantToken);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onUnauthorized();
      else setError(errorText(caught));
    }
  }, [userApi, partyId, onUnauthorized]);

  useEffect(() => {
    if (!token) void renew();
  }, [token, renew]);

  const connection = usePartySocket(token);
  const partyApi = useMemo(() => new ApiClient(token), [token]);

  // A stale or rotated host token: get a fresh host session once.
  useEffect(() => {
    if (!connection.fatal) return;
    if (connection.fatal === 'PARTY_CLOSED') return setError('This party is closed.');
    if (renewed.current) return setError(`Could not join the party (${connection.fatal}).`);
    renewed.current = true;
    localStorage.removeItem(hostTokenKey(partyId));
    setToken(null);
  }, [connection.fatal, partyId]);

  if (error) return <main className="panel"><p className="error" role="alert">{error}</p></main>;
  if (!token || !connection.snapshot || !connection.socket)
    return <main className="panel"><p className="muted">Connecting to the party…</p></main>;
  return (
    <HostRoom
      userApi={userApi}
      partyApi={partyApi}
      snapshot={connection.snapshot}
      mics={connection.mics}
      socket={connection.socket}
      connected={connection.connected}
    />
  );
}

function HostRoom({
  userApi,
  partyApi,
  snapshot,
  mics,
  socket,
  connected,
}: {
  userApi: ApiClient;
  partyApi: ApiClient;
  snapshot: PartySnapshot;
  mics: MicSnapshot;
  socket: NonNullable<ReturnType<typeof usePartySocket>['socket']>;
  connected: boolean;
}) {
  const partyId = snapshot.party.id;
  const [mixer, setMixer] = useState<PartyMixer | null>(null);
  const [replaced, setReplaced] = useState(false);
  const iceConfig = useMemo(() => {
    let cached: Promise<RTCConfiguration> | null = null;
    return () => (cached ??= partyApi.rtcConfig(partyId).catch(() => ({ iceServers: [] })));
  }, [partyApi, partyId]);

  useEffect(() => {
    const onReplaced = () => {
      mixer?.standDown();
      setReplaced(true);
    };
    socket.on('mic:mixer-replaced', onReplaced);
    return () => {
      socket.off('mic:mixer-replaced', onReplaced);
    };
  }, [socket, mixer]);

  useEffect(() => () => void mixer?.close(), [mixer]);

  const startMixer = async () => {
    const next = mixer ?? new PartyMixer(socket, iceConfig);
    await next.start();
    setReplaced(false);
    setMixer(next);
  };

  return (
    <main className="party">
      <section className="stage">
        <div className="room-head">
          <div>
            <h1>{snapshot.party.name}</h1>
            <p className="muted">
              Room code <strong className="code">{snapshot.party.roomCode}</strong>
              {!connected && <span className="badge warn">reconnecting…</span>}
            </p>
          </div>
        </div>
        <HostStage userApi={userApi} partyApi={partyApi} snapshot={snapshot} mixer={mixer} />
        <QueuePanel userApi={userApi} partyApi={partyApi} snapshot={snapshot} />
      </section>
      <aside className="side">
        <JoinCard configuredUrl={snapshot.party.joinUrl} roomCode={snapshot.party.roomCode} />
        <MixerPanel
          mixer={mixer}
          replaced={replaced}
          onStart={startMixer}
          participants={snapshot.participants}
          mics={mics}
        />
      </aside>
    </main>
  );
}

function HostStage({
  userApi,
  partyApi,
  snapshot,
  mixer,
}: {
  /** The host's account: choosing lyrics and their timing needs it. */
  userApi: ApiClient;
  partyApi: ApiClient;
  snapshot: PartySnapshot;
  mixer: PartyMixer | null;
}) {
  const partyId = snapshot.party.id;
  const current = snapshot.queue.find((item) => item.id === snapshot.playback.queueItemId) ?? null;
  const songId = current?.song.playable ? current.song.id : null;
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changeOffset = useLyricsOffset(userApi, songId ?? '', setLyrics, setError);

  useEffect(() => {
    setAudioUrl(null);
    setLyrics(null);
    setLyricsError(null);
    if (!songId) return;
    let cancelled = false;
    partyApi.assetUrl(songId, 'instrumental').then(
      (url) => !cancelled && setAudioUrl(url),
      (caught: unknown) => !cancelled && setError(errorText(caught)),
    );
    partyApi.lyrics(songId).then(
      (next) => !cancelled && setLyrics(next),
      (caught: unknown) => !cancelled && setLyricsError(errorText(caught)),
    );
    return () => {
      cancelled = true;
    };
  }, [partyApi, songId]);

  const report = useCallback(
    (action: 'play' | 'pause' | 'seek' | 'complete', body: object) =>
      partyApi.playback(partyId, action, body).catch((caught: unknown) => setError(errorText(caught))),
    [partyApi, partyId],
  );
  const attach = useMemo(() => (mixer ? (element: HTMLAudioElement) => mixer.attachInstrumental(element) : undefined), [mixer]);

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
      {error && <p className="error" role="alert">{error}</p>}
      {!current.song.playable && (
        <p className="muted">{current.song.processing ? 'This song is still being processed…' : 'This song has no instrumental yet.'}</p>
      )}
      {audioUrl && (
        <KaraokeView
          key={current.id}
          audioUrl={audioUrl}
          lyrics={lyrics}
          lyricsError={lyricsError}
          onAudioElement={attach}
          autoPlay={snapshot.playback.status === 'PLAYING'}
          startAtMs={snapshot.playback.positionMs}
          onPlay={() => void report('play', { queueItemId: current.id })}
          onPause={(positionMs) => void report('pause', { positionMs })}
          onSeek={(positionMs) => void report('seek', { positionMs })}
          onEnded={() => void report('complete', { queueItemId: current.id })}
          onOffsetChange={songId ? changeOffset : undefined}
        />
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
    <section className="queue">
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
